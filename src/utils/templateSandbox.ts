import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Renders a Nunjucks template outside the server process. Nunjucks is not a
// sandbox: any function value in scope leads to the Function constructor, and
// from there to process.env and the Node built-ins. So each render runs in a
// short-lived child Node process (templateSandboxChild.ts) that has:
// - Node's permission model on, with file reads limited to the compiled code
//   (dist/), the package.json beside it and the packages the renderer loads,
//   and no file writes, child processes, workers or native addons;
// - no process.kill (templateSandboxChild.ts removes it);
// - an empty environment, so no credential can be read from it;
// - a time limit, after which it is killed.
// The template and input go in on stdin; the output comes back on stdout.

const CHILD_ENTRY = realpathSync(
  fileURLToPath(new URL("./templateSandboxChild.js", import.meta.url)),
);

// The packages templateSandboxChild.ts and nunjucksFilters.ts import. Their
// own dependencies are found from each package.json.
const RENDERER_PACKAGES = ["nunjucks", "lodash", "js-yaml"];

export const DEFAULT_TIME_LIMIT_MS = 10_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const STDERR_TAIL_BYTES = 2048;

export type RenderResult = { ok: true; output: string } | { ok: false; error: string };

function packageRoot(fromDir: string): string {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "package.json"))) return dir;
    if (path.dirname(dir) === dir) {
      throw new Error(`No package.json above ${fromDir}`);
    }
  }
}

// Finds a dependency the way Node resolves a bare import: the nearest
// node_modules/<name> at or above fromDir.
function findPackageDir(name: string, fromDir: string): string | null {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    if (path.dirname(dir) === dir) return null;
  }
}

// The paths the child may read: the folder of compiled code it runs from
// (dist/ in the package), the package.json beside it (which says the code is
// ES modules), and each package the renderer loads, wherever it is installed
// (npx and project installs hoist dependencies above the package). Nothing
// else in the package root: a local checkout keeps its .env there.
export function rendererReadPaths(pkgDir: string, codeDir: string): string[] {
  const allowed = [codeDir, path.join(pkgDir, "package.json")];
  const queue: Array<[string, string]> = RENDERER_PACKAGES.map((name) => [name, pkgDir]);
  while (queue.length > 0) {
    const [name, fromDir] = queue.shift()!;
    const dir = findPackageDir(name, fromDir);
    if (!dir || allowed.includes(dir)) continue;
    allowed.push(dir);
    const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      queue.push([dep, dir]);
    }
  }
  return allowed;
}

// --permission is the stable name from Node 22.13 and 23.5; older 22.x and
// 23.x only know --experimental-permission.
function permissionFlag(): string {
  const [major, minor] = process.versions.node.split(".").map(Number);
  const stable = major > 23 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13);
  return stable ? "--permission" : "--experimental-permission";
}

let cached: { pkgDir: string; args: string[] } | undefined;

function childCommand(): { pkgDir: string; args: string[] } {
  if (!cached) {
    const pkgDir = realpathSync(packageRoot(path.dirname(CHILD_ENTRY)));
    // The top folder under the package that holds the child: dist/ when
    // published, dist-test/ under the tests.
    const codeDir = path.join(pkgDir, path.relative(pkgDir, CHILD_ENTRY).split(path.sep)[0]);
    cached = {
      pkgDir,
      args: [
        permissionFlag(),
        ...rendererReadPaths(pkgDir, codeDir).map((p) => `--allow-fs-read=${p}`),
        CHILD_ENTRY,
      ],
    };
  }
  return cached;
}

export function renderTemplateSandboxed(
  template: string,
  input: unknown,
  options: { timeLimitMs?: number } = {},
): Promise<RenderResult> {
  const timeLimitMs = options.timeLimitMs ?? DEFAULT_TIME_LIMIT_MS;

  return new Promise((resolve) => {
    let command: { pkgDir: string; args: string[] };
    try {
      command = childCommand();
    } catch (error) {
      resolve({ ok: false, error: `Template renderer could not start: ${(error as Error).message}` });
      return;
    }

    const child = spawn(process.execPath, command.args, {
      cwd: command.pkgDir,
      env: {},
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = "";
    let stopReason: string | null = null;
    let settled = false;

    const finish = (result: RenderResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const stop = (reason: string) => {
      if (stopReason) return;
      stopReason = reason;
      child.kill("SIGKILL");
    };

    const timer = setTimeout(
      () => stop(`Template rendering took longer than ${timeLimitMs} ms and was stopped`),
      timeLimitMs,
    );

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        stop(`Template output is larger than ${MAX_OUTPUT_BYTES} bytes`);
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });
    // The child can exit before it reads all its input; the exit is reported below.
    child.stdin.on("error", () => {});

    child.on("error", (error) => {
      finish({ ok: false, error: `Template renderer could not start: ${error.message}` });
    });

    child.on("close", (code, signal) => {
      if (stopReason) {
        finish({ ok: false, error: stopReason });
        return;
      }
      try {
        const reply = JSON.parse(Buffer.concat(stdout).toString("utf8"));
        if (typeof reply?.output === "string") {
          finish({ ok: true, output: reply.output });
          return;
        }
        if (typeof reply?.error === "string") {
          finish({ ok: false, error: reply.error });
          return;
        }
      } catch {
        // Fall through: no reply the child wrote itself.
      }
      const how = signal ? `signal ${signal}` : `exit code ${code}`;
      const detail = stderr.trim() ? `: ${stderr.trim()}` : "";
      finish({ ok: false, error: `Template renderer stopped with no result (${how})${detail}` });
    });

    child.stdin.end(JSON.stringify({ template, input }));
  });
}
