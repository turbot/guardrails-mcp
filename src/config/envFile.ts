import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { TURBOT_ENV_NAMES } from "./credentialResolver.js";

// Finds the package's own root: the nearest directory at or above startDir
// that holds a package.json. Returns undefined when there is none.
export function findPackageRoot(
  startDir: string,
  exists: (filePath: string) => boolean = existsSync,
): string | undefined {
  let dir = path.resolve(startDir);
  for (;;) {
    if (exists(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

// The root of the installed package this module belongs to, whatever directory
// the MCP client started the server in.
export function ownPackageRoot(): string | undefined {
  return findPackageRoot(path.dirname(fileURLToPath(import.meta.url)));
}

// True when the environment sets any Turbot credential or profile variable,
// under any of its names. An empty or whitespace-only value counts as unset,
// as it does in resolveConfig.
export function clientSetsTurbotEnv(env: NodeJS.ProcessEnv): boolean {
  return TURBOT_ENV_NAMES.some((name) => (env[name] ?? "").trim().length > 0);
}

export interface LoadEnvFileOptions {
  env?: NodeJS.ProcessEnv;
  // Directory whose .env is read. Defaults to the package's own root.
  packageRoot?: string;
  readFile?: (filePath: string) => string;
}

export interface LoadEnvFileResult {
  path?: string;
  // Names taken from the file into env.
  loaded: string[];
  // Turbot names in the file that were not taken, because the client set its own.
  ignored: string[];
}

const defaultReadFile = (filePath: string): string =>
  readFileSync(filePath, "utf8");

// Loads the package root's .env into env, never one from the launch directory.
//
// A variable already in env is never overwritten. When the client's own
// environment sets any Turbot credential or profile variable, the file's
// Turbot variables are all ignored, so a .env can neither outrank a legacy name
// the client set with a preferred one nor complete a triple that outranks the
// client's profile. A missing or unreadable file loads nothing, as before.
export function loadEnvFile(options: LoadEnvFileOptions = {}): LoadEnvFileResult {
  const env = options.env ?? process.env;
  const readFile = options.readFile ?? defaultReadFile;
  const root =
    options.packageRoot !== undefined ? options.packageRoot : ownPackageRoot();
  if (root === undefined) return { loaded: [], ignored: [] };

  const envPath = path.join(root, ".env");
  let content: string;
  try {
    content = readFile(envPath);
  } catch {
    return { path: envPath, loaded: [], ignored: [] };
  }

  const parsed = dotenv.parse(content);
  const skipTurbot = clientSetsTurbotEnv(env);
  const loaded: string[] = [];
  const ignored: string[] = [];
  for (const [name, value] of Object.entries(parsed)) {
    if (skipTurbot && TURBOT_ENV_NAMES.includes(name)) {
      ignored.push(name);
      continue;
    }
    if (env[name] !== undefined) continue;
    env[name] = value;
    loaded.push(name);
  }
  return { path: envPath, loaded, ignored };
}
