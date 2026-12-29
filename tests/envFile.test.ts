import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  clientSetsTurbotEnv,
  findPackageRoot,
  loadEnvFile,
  ownPackageRoot,
} from "../src/config/envFile.js";
import {
  resolveConfig,
  TURBOT_ENV_NAMES,
} from "../src/config/credentialResolver.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

// A package root of the test's own, holding a package.json and the given .env.
function packageRootWithEnv(envContent: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "guardrails-mcp-envfile-"));
  tempDirs.push(dir);
  writeFileSync(path.join(dir, "package.json"), "{}\n");
  writeFileSync(path.join(dir, ".env"), envContent);
  return dir;
}

const CREDENTIALS_YAML = `
client-profile:
  workspace: https://client.cloud.turbot.com
  accessKey: AK_CLIENT_PROFILE
  secretKey: SK_CLIENT_PROFILE
`;

describe("findPackageRoot", () => {
  it("returns the nearest directory at or above the start that holds package.json", () => {
    const exists = (p: string) => p === path.join("/a/b", "package.json");
    assert.equal(findPackageRoot("/a/b/c/d", exists), path.resolve("/a/b"));
    assert.equal(findPackageRoot("/a/b", exists), path.resolve("/a/b"));
  });

  it("returns undefined when no directory up to the root holds package.json", () => {
    assert.equal(findPackageRoot("/a/b/c", () => false), undefined);
  });
});

describe("ownPackageRoot", () => {
  it("is this package's root, not the directory the process started in", () => {
    const root = ownPackageRoot();
    assert.ok(root, "expected a package root");
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    assert.equal(pkg.name, "@turbot/guardrails-mcp");
  });

  it("is what loadEnvFile reads by default", () => {
    let readPath = "";
    loadEnvFile({
      env: {},
      readFile: (p) => {
        readPath = p;
        return "";
      },
    });
    assert.equal(readPath, path.join(ownPackageRoot()!, ".env"));
  });
});

describe("clientSetsTurbotEnv", () => {
  it("is true for each Turbot credential or profile name, preferred or legacy", () => {
    for (const name of TURBOT_ENV_NAMES) {
      assert.equal(clientSetsTurbotEnv({ [name]: "x" }), true, name);
    }
  });

  it("covers every alias the resolver reads, and the credentials path", () => {
    assert.deepEqual([...TURBOT_ENV_NAMES].sort(), [
      "TURBOT_ACCESS_KEY",
      "TURBOT_ACCESS_KEY_ID",
      "TURBOT_CLI_CREDENTIALS_PATH",
      "TURBOT_CLI_PROFILE",
      "TURBOT_GRAPHQL_ENDPOINT",
      "TURBOT_PROFILE",
      "TURBOT_SECRET_ACCESS_KEY",
      "TURBOT_SECRET_KEY",
      "TURBOT_WORKSPACE",
    ]);
  });

  it("is false when no Turbot name is set, or only to empty or whitespace", () => {
    assert.equal(clientSetsTurbotEnv({ PATH: "/usr/bin" }), false);
    assert.equal(
      clientSetsTurbotEnv({ TURBOT_PROFILE: "", TURBOT_WORKSPACE: "   " }),
      false,
    );
  });
});

describe("loadEnvFile", () => {
  it("loads the package root's .env when the client sets no Turbot variable (README local setup)", () => {
    const root = packageRootWithEnv(
      "TURBOT_PROFILE=dev-profile\nGUARDRAILS_MCP_LOG_LEVEL=debug\n",
    );
    const env: NodeJS.ProcessEnv = {};
    const result = loadEnvFile({ env, packageRoot: root });
    assert.equal(env.TURBOT_PROFILE, "dev-profile");
    assert.equal(env.GUARDRAILS_MCP_LOG_LEVEL, "debug");
    assert.equal(result.path, path.join(root, ".env"));
    assert.deepEqual(result.ignored, []);
  });

  it("takes no Turbot variable from .env when the client sets one, but still loads others", () => {
    const root = packageRootWithEnv(
      [
        "TURBOT_WORKSPACE=https://envfile.cloud.turbot.com",
        "TURBOT_ACCESS_KEY=AK_ENVFILE",
        "TURBOT_SECRET_KEY=SK_ENVFILE",
        "TURBOT_CLI_CREDENTIALS_PATH=/envfile/creds.yml",
        "GUARDRAILS_MCP_LOG_LEVEL=debug",
      ].join("\n"),
    );
    const env: NodeJS.ProcessEnv = { TURBOT_CLI_PROFILE: "client-profile" };
    const result = loadEnvFile({ env, packageRoot: root });
    for (const name of [
      "TURBOT_WORKSPACE",
      "TURBOT_ACCESS_KEY",
      "TURBOT_SECRET_KEY",
      "TURBOT_CLI_CREDENTIALS_PATH",
    ]) {
      assert.equal(env[name], undefined, name);
    }
    assert.equal(env.GUARDRAILS_MCP_LOG_LEVEL, "debug");
    assert.deepEqual(result.ignored.sort(), [
      "TURBOT_ACCESS_KEY",
      "TURBOT_CLI_CREDENTIALS_PATH",
      "TURBOT_SECRET_KEY",
      "TURBOT_WORKSPACE",
    ]);
  });

  it("never overwrites a variable the client already set", () => {
    const root = packageRootWithEnv("GUARDRAILS_MCP_LOG_LEVEL=debug\n");
    const env: NodeJS.ProcessEnv = { GUARDRAILS_MCP_LOG_LEVEL: "warn" };
    loadEnvFile({ env, packageRoot: root });
    assert.equal(env.GUARDRAILS_MCP_LOG_LEVEL, "warn");
  });

  it("loads nothing when the package root has no .env", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "guardrails-mcp-envfile-"));
    tempDirs.push(dir);
    const env: NodeJS.ProcessEnv = {};
    const result = loadEnvFile({ env, packageRoot: dir });
    assert.deepEqual(env, {});
    assert.deepEqual(result.loaded, []);
  });
});

describe("resolveConfig after loadEnvFile — the client's environment wins over .env", () => {
  it("a legacy triple in the real environment plus a preferred name only in .env resolves to the legacy values", () => {
    const root = packageRootWithEnv(
      [
        "TURBOT_WORKSPACE=https://envfile.cloud.turbot.com",
        "TURBOT_ACCESS_KEY=AK_ENVFILE",
        "TURBOT_SECRET_KEY=SK_ENVFILE",
      ].join("\n"),
    );
    const env: NodeJS.ProcessEnv = {
      TURBOT_GRAPHQL_ENDPOINT: "https://client.cloud.turbot.com",
      TURBOT_ACCESS_KEY_ID: "AK_CLIENT_LEGACY",
      TURBOT_SECRET_ACCESS_KEY: "SK_CLIENT_LEGACY",
    };
    loadEnvFile({ env, packageRoot: root });
    const resolved = resolveConfig({ env });
    assert.equal(resolved.authMethod, "direct-env");
    assert.deepEqual(resolved.config, {
      TURBOT_GRAPHQL_ENDPOINT: "https://client.cloud.turbot.com/api/latest/graphql",
      TURBOT_ACCESS_KEY_ID: "AK_CLIENT_LEGACY",
      TURBOT_SECRET_ACCESS_KEY: "SK_CLIENT_LEGACY",
    });
  });

  it("a single preferred name in .env does not outrank its legacy name in the real environment", () => {
    const root = packageRootWithEnv("TURBOT_ACCESS_KEY=AK_ENVFILE\n");
    const env: NodeJS.ProcessEnv = {
      TURBOT_GRAPHQL_ENDPOINT: "https://client.cloud.turbot.com",
      TURBOT_ACCESS_KEY_ID: "AK_CLIENT_LEGACY",
      TURBOT_SECRET_ACCESS_KEY: "SK_CLIENT_LEGACY",
    };
    loadEnvFile({ env, packageRoot: root });
    assert.equal(resolveConfig({ env }).config.TURBOT_ACCESS_KEY_ID, "AK_CLIENT_LEGACY");
  });

  it("a profile in the real environment is not overridden by a .env triple", () => {
    const root = packageRootWithEnv(
      [
        "TURBOT_WORKSPACE=https://envfile.cloud.turbot.com",
        "TURBOT_ACCESS_KEY=AK_ENVFILE",
        "TURBOT_SECRET_KEY=SK_ENVFILE",
      ].join("\n"),
    );
    const env: NodeJS.ProcessEnv = {
      TURBOT_PROFILE: "client-profile",
      TURBOT_CLI_CREDENTIALS_PATH: "/fake/creds.yml",
    };
    loadEnvFile({ env, packageRoot: root });
    const resolved = resolveConfig({ env, readFile: () => CREDENTIALS_YAML });
    assert.equal(resolved.authMethod, "cli-profile");
    assert.equal(resolved.profile, "client-profile");
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_CLIENT_PROFILE");
  });

  it("a .env profile is used when the client sets no Turbot variable", () => {
    const root = packageRootWithEnv(
      "TURBOT_PROFILE=client-profile\nTURBOT_CLI_CREDENTIALS_PATH=/fake/creds.yml\n",
    );
    const env: NodeJS.ProcessEnv = {};
    loadEnvFile({ env, packageRoot: root });
    const resolved = resolveConfig({ env, readFile: () => CREDENTIALS_YAML });
    assert.equal(resolved.authMethod, "cli-profile");
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_CLIENT_PROFILE");
  });
});
