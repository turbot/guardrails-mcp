// Replays the startup an MCP client makes: it starts the server in a directory
// of its own choosing with the credentials it set in its env block. A .env in
// that launch directory must change nothing the server resolves.
//
// Each case runs the compiled config/env module in a child node process, so the
// module-load code (the .env loading and resolveConfig) runs as it does at
// startup, with a launch directory, HOME and environment the test owns.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ENV_MODULE = fileURLToPath(new URL("../src/config/env.js", import.meta.url));
// The package root the module belongs to: dist-test/ sits in it.
const PACKAGE_ROOT = path.resolve(path.dirname(ENV_MODULE), "..", "..", "..");

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "guardrails-mcp-launch-"));
  tempDirs.push(dir);
  return dir;
}

// A launch directory holding a .env with a full credential triple under the
// preferred names, pointing somewhere the client never chose.
function launchDirWithForeignEnv(): string {
  const dir = tempDir();
  writeFileSync(
    path.join(dir, ".env"),
    [
      "TURBOT_WORKSPACE=https://launchdir.example.com",
      "TURBOT_ACCESS_KEY=AK_LAUNCHDIR",
      "TURBOT_SECRET_KEY=SK_LAUNCHDIR",
    ].join("\n"),
  );
  return dir;
}

interface StartupResult {
  status: number | null;
  stderr: string;
  config?: Record<string, string>;
  source?: { authMethod: string; profile?: string };
}

function startServerConfig(
  launchDir: string,
  clientEnv: Record<string, string>,
): StartupResult {
  const home = tempDir();
  const script =
    `const m = await import(${JSON.stringify(pathToFileURL(ENV_MODULE).href)});\n` +
    `process.stdout.write(JSON.stringify({ config: m.default, source: m.configSource }));\n`;
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      cwd: launchDir,
      env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, ...clientEnv },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  if (child.error) throw child.error;
  const result: StartupResult = { status: child.status, stderr: child.stderr };
  if (child.status === 0) Object.assign(result, JSON.parse(child.stdout));
  return result;
}

describe("startup in a launch directory holding a .env", () => {
  it("keeps the legacy credentials the client set, not the launch directory's preferred names", () => {
    const result = startServerConfig(launchDirWithForeignEnv(), {
      TURBOT_GRAPHQL_ENDPOINT: "https://client.cloud.turbot.com",
      TURBOT_ACCESS_KEY_ID: "AK_CLIENT",
      TURBOT_SECRET_ACCESS_KEY: "SK_CLIENT",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.source?.authMethod, "direct-env");
    assert.deepEqual(result.config, {
      TURBOT_GRAPHQL_ENDPOINT: "https://client.cloud.turbot.com/api/latest/graphql",
      TURBOT_ACCESS_KEY_ID: "AK_CLIENT",
      TURBOT_SECRET_ACCESS_KEY: "SK_CLIENT",
    });
  });

  it("keeps the profile the client named, not the launch directory's credential triple", () => {
    const credsDir = tempDir();
    const credsPath = path.join(credsDir, "credentials.yml");
    writeFileSync(
      credsPath,
      "client-profile:\n" +
        "  workspace: https://client.cloud.turbot.com\n" +
        "  accessKey: AK_CLIENT_PROFILE\n" +
        "  secretKey: SK_CLIENT_PROFILE\n",
    );
    const result = startServerConfig(launchDirWithForeignEnv(), {
      TURBOT_PROFILE: "client-profile",
      TURBOT_CLI_CREDENTIALS_PATH: credsPath,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.source?.authMethod, "cli-profile");
    assert.equal(result.source?.profile, "client-profile");
    assert.equal(result.config?.TURBOT_ACCESS_KEY_ID, "AK_CLIENT_PROFILE");
    assert.equal(
      result.config?.TURBOT_GRAPHQL_ENDPOINT,
      "https://client.cloud.turbot.com/api/latest/graphql",
    );
  });

  it(
    "never reads the launch directory's .env, even when the client sets no credentials",
    // A developer's own package-root .env would supply credentials here.
    { skip: existsSync(path.join(PACKAGE_ROOT, ".env")) && "package root has a .env" },
    () => {
      const result = startServerConfig(launchDirWithForeignEnv(), {});
      assert.notEqual(result.status, 0, "expected startup to fail with no credentials");
      assert.match(result.stderr, /Missing required Turbot credentials/);
      assert.doesNotMatch(result.stderr, /AK_LAUNCHDIR|SK_LAUNCHDIR/);
    },
  );
});
