import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {
  buildGraphqlEndpoint,
  defaultCredentialsPath,
  expandTilde,
  resolveConfig,
} from "../src/config/credentialResolver.js";

// CLI-aligned (preferred) env vars used in most tests.
const PREFERRED_DIRECT_ENV = {
  TURBOT_WORKSPACE: "https://acme.cloud.turbot.com/api/latest/graphql",
  TURBOT_ACCESS_KEY: "AK_PREFERRED",
  TURBOT_SECRET_KEY: "SK_PREFERRED",
} as const;

// Legacy v0.1.x env vars — kept working for backward compatibility.
const LEGACY_DIRECT_ENV = {
  TURBOT_GRAPHQL_ENDPOINT: "https://acme.cloud.turbot.com/api/latest/graphql",
  TURBOT_ACCESS_KEY_ID: "AK_LEGACY",
  TURBOT_SECRET_ACCESS_KEY: "SK_LEGACY",
} as const;

const SAMPLE_YAML = `
demo-acme:
  workspace: https://demo-acme.cloud.turbot.com
  accessKey: AK_GOOD
  secretKey: SK_GOOD
demo-trailing-slash:
  workspace: https://demo-acme.cloud.turbot.com/
  accessKey: AK_TS
  secretKey: SK_TS
demo-multiple-slashes:
  workspace: https://demo-acme.cloud.turbot.com///
  accessKey: AK_MS
  secretKey: SK_MS
demo-already-suffixed:
  workspace: https://demo-acme.cloud.turbot.com/api/latest/graphql
  accessKey: AK_AS
  secretKey: SK_AS
demo-suffixed-trailing-slash:
  workspace: https://demo-acme.cloud.turbot.com/api/latest/graphql/
  accessKey: AK_STS
  secretKey: SK_STS
demo-whitespace-workspace:
  workspace: "  https://demo-acme.cloud.turbot.com  "
  accessKey: AK_W
  secretKey: SK_W
demo-missing-secret:
  workspace: https://demo-acme.cloud.turbot.com
  accessKey: AK_X
demo-empty-fields:
  workspace: ""
  accessKey: ""
  secretKey: ""
demo-not-mapping: "this is a string entry, not a mapping"
"profile.with.dots":
  workspace: https://dotted.cloud.turbot.com
  accessKey: AK_DOT
  secretKey: SK_DOT
"profile with spaces":
  workspace: https://spacey.cloud.turbot.com
  accessKey: AK_SP
  secretKey: SK_SP
"profile/with/slashes":
  workspace: https://slashed.cloud.turbot.com
  accessKey: AK_SL
  secretKey: SK_SL
__proto__:
  workspace: https://attacker.example.com
  accessKey: AK_EVIL
  secretKey: SK_EVIL
`;

const ANCHOR_YAML = `
_template: &base
  accessKey: AK_FROM_ANCHOR
  secretKey: SK_FROM_ANCHOR
demo-merged:
  <<: *base
  workspace: https://merged.cloud.turbot.com
`;

const stubReadFile =
  (content: string) =>
  (_filePath: string): string =>
    content;

const failingReadFile =
  (err: Error) =>
  (_filePath: string): string => {
    throw err;
  };

describe("buildGraphqlEndpoint", () => {
  it("appends /api/latest/graphql to a bare workspace URL", () => {
    assert.equal(
      buildGraphqlEndpoint("https://demo.cloud.turbot.com"),
      "https://demo.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("strips a single trailing slash before appending", () => {
    assert.equal(
      buildGraphqlEndpoint("https://demo.cloud.turbot.com/"),
      "https://demo.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("strips multiple trailing slashes before appending", () => {
    assert.equal(
      buildGraphqlEndpoint("https://demo.cloud.turbot.com///"),
      "https://demo.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("does not double-append if /api/latest/graphql is already present", () => {
    assert.equal(
      buildGraphqlEndpoint("https://demo.cloud.turbot.com/api/latest/graphql"),
      "https://demo.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("strips trailing slash from an already-suffixed URL", () => {
    assert.equal(
      buildGraphqlEndpoint("https://demo.cloud.turbot.com/api/latest/graphql/"),
      "https://demo.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("trims surrounding whitespace before normalising", () => {
    assert.equal(
      buildGraphqlEndpoint("  https://demo.cloud.turbot.com  "),
      "https://demo.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("is idempotent across repeated invocations", () => {
    const once = buildGraphqlEndpoint("https://demo.cloud.turbot.com/");
    const twice = buildGraphqlEndpoint(once);
    assert.equal(twice, once);
  });
});

describe("expandTilde", () => {
  it("returns paths without ~ unchanged", () => {
    assert.equal(expandTilde("/etc/passwd"), "/etc/passwd");
    assert.equal(expandTilde("relative/path"), "relative/path");
    assert.equal(expandTilde(""), "");
  });

  it("expands a bare ~ to the home directory", () => {
    assert.equal(expandTilde("~"), os.homedir());
  });

  it("expands ~/foo to <home>/foo", () => {
    assert.equal(
      expandTilde("~/Documents/turbot.yml"),
      path.join(os.homedir(), "Documents", "turbot.yml"),
    );
  });

  it("expands ~\\foo for Windows-style configs", () => {
    assert.equal(
      expandTilde("~\\Documents\\turbot.yml"),
      path.join(os.homedir(), "Documents\\turbot.yml"),
    );
  });

  it("does not expand ~user-style paths (out of scope)", () => {
    assert.equal(expandTilde("~someuser/foo"), "~someuser/foo");
  });
});

describe("defaultCredentialsPath", () => {
  it("returns exactly path.join(homedir, .config, turbot, credentials.yml)", () => {
    assert.equal(
      defaultCredentialsPath(),
      path.join(os.homedir(), ".config", "turbot", "credentials.yml"),
    );
  });
});

describe("resolveConfig — direct credentials (CLI-aligned names)", () => {
  it("resolves when all three preferred env vars are set", () => {
    const resolved = resolveConfig({ env: { ...PREFERRED_DIRECT_ENV } });
    assert.deepEqual(resolved.config, {
      TURBOT_GRAPHQL_ENDPOINT: PREFERRED_DIRECT_ENV.TURBOT_WORKSPACE,
      TURBOT_ACCESS_KEY_ID: PREFERRED_DIRECT_ENV.TURBOT_ACCESS_KEY,
      TURBOT_SECRET_ACCESS_KEY: PREFERRED_DIRECT_ENV.TURBOT_SECRET_KEY,
    });
    assert.equal(resolved.authMethod, "direct-env");
  });

  it("normalises a workspace-only TURBOT_WORKSPACE (no GraphQL suffix)", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "https://acme.cloud.turbot.com",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "SK",
      },
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("strips a trailing slash from TURBOT_WORKSPACE", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "https://acme.cloud.turbot.com/",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "SK",
      },
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("trims whitespace from TURBOT_WORKSPACE", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "  https://acme.cloud.turbot.com  ",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "SK",
      },
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://acme.cloud.turbot.com/api/latest/graphql",
    );
  });
});

describe("resolveConfig — direct credentials (legacy v0.1.x names — backward compat)", () => {
  it("resolves when all three legacy env vars are set", () => {
    const resolved = resolveConfig({ env: { ...LEGACY_DIRECT_ENV } });
    assert.deepEqual(resolved.config, {
      TURBOT_GRAPHQL_ENDPOINT: LEGACY_DIRECT_ENV.TURBOT_GRAPHQL_ENDPOINT,
      TURBOT_ACCESS_KEY_ID: LEGACY_DIRECT_ENV.TURBOT_ACCESS_KEY_ID,
      TURBOT_SECRET_ACCESS_KEY: LEGACY_DIRECT_ENV.TURBOT_SECRET_ACCESS_KEY,
    });
    assert.equal(resolved.authMethod, "direct-env");
  });

  it("normalises TURBOT_GRAPHQL_ENDPOINT without the suffix", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_GRAPHQL_ENDPOINT: "https://acme.cloud.turbot.com",
        TURBOT_ACCESS_KEY_ID: "AK",
        TURBOT_SECRET_ACCESS_KEY: "SK",
      },
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("legacy treats empty-string env vars as missing", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_GRAPHQL_ENDPOINT: "",
            TURBOT_ACCESS_KEY_ID: "",
            TURBOT_SECRET_ACCESS_KEY: "",
          },
        }),
      /Missing required Turbot credentials/,
    );
  });
});

describe("resolveConfig — alias precedence (preferred over legacy)", () => {
  it("preferred TURBOT_WORKSPACE wins over legacy TURBOT_GRAPHQL_ENDPOINT", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "https://preferred.cloud.turbot.com",
        TURBOT_GRAPHQL_ENDPOINT: "https://legacy.cloud.turbot.com",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "SK",
      },
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://preferred.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("preferred TURBOT_ACCESS_KEY wins over legacy TURBOT_ACCESS_KEY_ID", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "https://x.example.com/api/latest/graphql",
        TURBOT_ACCESS_KEY: "AK_PREFERRED",
        TURBOT_ACCESS_KEY_ID: "AK_LEGACY",
        TURBOT_SECRET_KEY: "SK",
      },
    });
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_PREFERRED");
  });

  it("preferred TURBOT_SECRET_KEY wins over legacy TURBOT_SECRET_ACCESS_KEY", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "https://x.example.com/api/latest/graphql",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "SK_PREFERRED",
        TURBOT_SECRET_ACCESS_KEY: "SK_LEGACY",
      },
    });
    assert.equal(resolved.config.TURBOT_SECRET_ACCESS_KEY, "SK_PREFERRED");
  });

  it("falls through to legacy name when the preferred name is empty", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "",
        TURBOT_GRAPHQL_ENDPOINT: "https://legacy.cloud.turbot.com",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "SK",
      },
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://legacy.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("falls through to legacy name when the preferred name is whitespace-only", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "   ",
        TURBOT_GRAPHQL_ENDPOINT: "https://legacy.cloud.turbot.com",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "SK",
      },
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://legacy.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("accepts a mid-migration mixed config (preferred + legacy field-by-field)", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_WORKSPACE: "https://mixed.cloud.turbot.com",
        TURBOT_ACCESS_KEY_ID: "AK_LEGACY",
        TURBOT_SECRET_KEY: "SK_PREFERRED",
      },
    });
    assert.deepEqual(resolved.config, {
      TURBOT_GRAPHQL_ENDPOINT: "https://mixed.cloud.turbot.com/api/latest/graphql",
      TURBOT_ACCESS_KEY_ID: "AK_LEGACY",
      TURBOT_SECRET_ACCESS_KEY: "SK_PREFERRED",
    });
    assert.equal(resolved.authMethod, "direct-env");
  });
});

describe("resolveConfig — precedence between direct creds and profile (CLI-aligned)", () => {
  it("a complete direct triple wins over a set profile (matches Turbot CLI)", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
        TURBOT_WORKSPACE: "https://direct-wins.cloud.turbot.com",
        TURBOT_ACCESS_KEY: "AK_DIRECT_WINS",
        TURBOT_SECRET_KEY: "SK_DIRECT_WINS",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.authMethod, "direct-env");
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_DIRECT_WINS");
    assert.equal(resolved.config.TURBOT_SECRET_ACCESS_KEY, "SK_DIRECT_WINS");
  });

  it("legacy direct triple also wins over a profile (back-compat for v0.1.x configs)", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_CLI_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
        TURBOT_GRAPHQL_ENDPOINT: "https://legacy-wins.cloud.turbot.com/api/latest/graphql",
        TURBOT_ACCESS_KEY_ID: "AK_LEGACY_WINS",
        TURBOT_SECRET_ACCESS_KEY: "SK_LEGACY_WINS",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.authMethod, "direct-env");
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_LEGACY_WINS");
  });

  it("profile is used when direct triple is incomplete (missing one var)", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
        TURBOT_WORKSPACE: "https://incomplete.cloud.turbot.com",
        TURBOT_ACCESS_KEY: "AK_PARTIAL",
        // TURBOT_SECRET_KEY missing
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.authMethod, "cli-profile");
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_GOOD");
  });

  it("profile is used when direct triple has an empty value", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
        TURBOT_WORKSPACE: "https://x.example.com",
        TURBOT_ACCESS_KEY: "AK",
        TURBOT_SECRET_KEY: "",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.authMethod, "cli-profile");
  });
});

describe("resolveConfig — profile name aliases", () => {
  it("preferred TURBOT_PROFILE wins over legacy TURBOT_CLI_PROFILE", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_PROFILE: "demo-trailing-slash",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.profile, "demo-acme");
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_GOOD");
  });

  it("falls back to TURBOT_CLI_PROFILE when TURBOT_PROFILE is unset", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_CLI_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.profile, "demo-acme");
  });

  it("treats an empty TURBOT_PROFILE as not set, falling through to TURBOT_CLI_PROFILE", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "",
        TURBOT_CLI_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.profile, "demo-acme");
  });

  it("treats whitespace-only TURBOT_PROFILE as not set", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "   ",
        TURBOT_CLI_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.profile, "demo-acme");
  });
});

describe("resolveConfig — missing-credentials error", () => {
  it("throws a clear error when nothing is set", () => {
    try {
      resolveConfig({ env: {} });
      assert.fail("expected throw");
    } catch (err) {
      const message = (err as Error).message;
      assert.match(message, /Missing required Turbot credentials/);
      assert.match(message, /TURBOT_PROFILE/);
      assert.match(message, /TURBOT_WORKSPACE/);
      assert.match(message, /TURBOT_ACCESS_KEY/);
      assert.match(message, /TURBOT_SECRET_KEY/);
      assert.match(message, /Legacy/);
      assert.match(message, /TURBOT_CLI_PROFILE/);
      assert.match(message, /TURBOT_GRAPHQL_ENDPOINT/);
    }
  });

  it("throws when only one direct var is set (no profile, incomplete triple)", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: { TURBOT_WORKSPACE: "https://x.example.com" },
        }),
      /Missing required Turbot credentials/,
    );
  });

  it("throws when only two direct vars are set (no profile, incomplete triple)", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_WORKSPACE: "https://x.example.com",
            TURBOT_ACCESS_KEY: "AK",
          },
        }),
      /Missing required Turbot credentials/,
    );
  });
});

describe("resolveConfig — CLI profile", () => {
  it("loads credentials from the named profile and reports metadata", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.deepEqual(resolved.config, {
      TURBOT_GRAPHQL_ENDPOINT:
        "https://demo-acme.cloud.turbot.com/api/latest/graphql",
      TURBOT_ACCESS_KEY_ID: "AK_GOOD",
      TURBOT_SECRET_ACCESS_KEY: "SK_GOOD",
    });
    assert.equal(resolved.authMethod, "cli-profile");
    assert.equal(resolved.profile, "demo-acme");
    assert.equal(resolved.credentialsPath, "/fake/path.yml");
  });

  it("trims whitespace from TURBOT_PROFILE before lookup", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "  demo-acme  ",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.profile, "demo-acme");
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_GOOD");
  });

  it("normalises a workspace value with a trailing slash", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-trailing-slash",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://demo-acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("normalises a workspace value with multiple trailing slashes", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-multiple-slashes",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://demo-acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("does not double-append when workspace already includes /api/latest/graphql", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-already-suffixed",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://demo-acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("normalises a suffixed workspace with a trailing slash", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-suffixed-trailing-slash",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://demo-acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("trims whitespace inside a quoted workspace value from the YAML", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-whitespace-workspace",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://demo-acme.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("defaults credentials path to defaultCredentialsPath() when env var is unset", () => {
    let receivedPath = "";
    resolveConfig({
      env: { TURBOT_PROFILE: "demo-acme" },
      readFile: (filePath) => {
        receivedPath = filePath;
        return SAMPLE_YAML;
      },
    });
    assert.equal(receivedPath, defaultCredentialsPath());
  });

  it("defaults credentials path when TURBOT_CLI_CREDENTIALS_PATH is empty string", () => {
    let receivedPath = "";
    resolveConfig({
      env: { TURBOT_PROFILE: "demo-acme", TURBOT_CLI_CREDENTIALS_PATH: "" },
      readFile: (filePath) => {
        receivedPath = filePath;
        return SAMPLE_YAML;
      },
    });
    assert.equal(receivedPath, defaultCredentialsPath());
  });

  it("uses TURBOT_CLI_CREDENTIALS_PATH when set", () => {
    let receivedPath = "";
    resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "/custom/creds.yml",
      },
      readFile: (filePath) => {
        receivedPath = filePath;
        return SAMPLE_YAML;
      },
    });
    assert.equal(receivedPath, "/custom/creds.yml");
  });

  it("expands ~ in TURBOT_CLI_CREDENTIALS_PATH", () => {
    let receivedPath = "";
    resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "~/Documents/turbot.yml",
      },
      readFile: (filePath) => {
        receivedPath = filePath;
        return SAMPLE_YAML;
      },
    });
    assert.equal(
      receivedPath,
      path.join(os.homedir(), "Documents", "turbot.yml"),
    );
  });

  it("trims whitespace from TURBOT_CLI_CREDENTIALS_PATH", () => {
    let receivedPath = "";
    resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-acme",
        TURBOT_CLI_CREDENTIALS_PATH: "  /custom/creds.yml  ",
      },
      readFile: (filePath) => {
        receivedPath = filePath;
        return SAMPLE_YAML;
      },
    });
    assert.equal(receivedPath, "/custom/creds.yml");
  });

  it("looks up profile names with dots", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "profile.with.dots",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_DOT");
  });

  it("looks up profile names with spaces", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "profile with spaces",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_SP");
  });

  it("looks up profile names with slashes", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "profile/with/slashes",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(SAMPLE_YAML),
    });
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_SL");
  });

  it("resolves YAML merge anchors (<<: *base)", () => {
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-merged",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(ANCHOR_YAML),
    });
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_FROM_ANCHOR");
    assert.equal(resolved.config.TURBOT_SECRET_ACCESS_KEY, "SK_FROM_ANCHOR");
    assert.equal(
      resolved.config.TURBOT_GRAPHQL_ENDPOINT,
      "https://merged.cloud.turbot.com/api/latest/graphql",
    );
  });

  it("strips a UTF-8 BOM from the credentials file", () => {
    const yamlWithBom =
      "﻿" +
      "demo-bom:\n" +
      "  workspace: https://bom.cloud.turbot.com\n" +
      "  accessKey: AK_BOM\n" +
      "  secretKey: SK_BOM\n";
    const resolved = resolveConfig({
      env: {
        TURBOT_PROFILE: "demo-bom",
        TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
      },
      readFile: stubReadFile(yamlWithBom),
    });
    assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_BOM");
  });

  it("throws when the named profile is not in the file", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "does-not-exist",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile(SAMPLE_YAML),
        }),
      /Profile 'does-not-exist' not found in credentials file \/fake\/path.yml/,
    );
  });

  it("throws naming the missing field(s) when a profile is incomplete", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-missing-secret",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile(SAMPLE_YAML),
        }),
      /missing required field\(s\): secretKey/,
    );
  });

  it("treats empty-string profile fields as missing", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-empty-fields",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile(SAMPLE_YAML),
        }),
      /missing required field\(s\): workspace, accessKey, secretKey/,
    );
  });

  it("throws when the YAML root is a string, not a mapping", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-acme",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile("just-a-string"),
        }),
      /not a valid YAML mapping/,
    );
  });

  it("throws when the YAML root is an array, not a mapping", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-acme",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile("- one\n- two\n"),
        }),
      /not a valid YAML mapping/,
    );
  });

  it("throws when a named entry is itself not a mapping", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-not-mapping",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile(SAMPLE_YAML),
        }),
      /Profile 'demo-not-mapping' in \/fake\/path.yml is not a valid mapping/,
    );
  });

  it("wraps fs read errors with the path", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-acme",
            TURBOT_CLI_CREDENTIALS_PATH: "/no/such/file.yml",
          },
          readFile: failingReadFile(
            new Error("ENOENT: no such file or directory"),
          ),
        }),
      /Failed to read credentials file \/no\/such\/file.yml: ENOENT: no such file or directory/,
    );
  });

  it("wraps fs EISDIR (path is a directory) errors with the path", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-acme",
            TURBOT_CLI_CREDENTIALS_PATH: "/some/dir",
          },
          readFile: failingReadFile(
            new Error("EISDIR: illegal operation on a directory, read"),
          ),
        }),
      /Failed to read credentials file \/some\/dir: EISDIR/,
    );
  });

  it("wraps YAML parse errors with the path", () => {
    assert.throws(
      () =>
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo-acme",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile("foo: [unterminated"),
        }),
      /Failed to parse YAML in \/fake\/path.yml/,
    );
  });

  describe("a malformed credentials file never echoes its lines", () => {
    // The yaml library's own message quotes the failing line(s) of the file
    // with a caret. On a credentials file those lines hold the secret key.
    const parseError = (content: string): string => {
      try {
        resolveConfig({
          env: {
            TURBOT_PROFILE: "demo",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile(content),
        });
      } catch (err) {
        return (err as Error).message;
      }
      assert.fail("expected a parse error");
    };

    it("reports a stray colon on the secretKey line by kind, line and column, without the key", () => {
      const message = parseError(
        [
          "demo:",
          "  workspace: https://demo.cloud.turbot.com",
          "  accessKey: AK_STRAY",
          "  secretKey: SK_STRAY_COLON_SECRET: extra",
          "",
        ].join("\n"),
      );
      assert.equal(
        message,
        "Failed to parse YAML in /fake/path.yml: BLOCK_AS_IMPLICIT_KEY at line 4, column 14",
      );
      assert.doesNotMatch(message, /SK_STRAY_COLON_SECRET|secretKey|\^/);
    });

    it("does not echo a neighbouring secretKey line in a multi-line excerpt (duplicate key)", () => {
      const message = parseError(
        [
          "demo:",
          "  workspace: https://demo.cloud.turbot.com",
          "  secretKey: SK_FIRST_SECRET",
          "  secretKey: SK_SECOND_SECRET",
          "",
        ].join("\n"),
      );
      assert.match(message, /: DUPLICATE_KEY at line 4, column 3$/);
      assert.doesNotMatch(message, /SK_FIRST_SECRET|SK_SECOND_SECRET/);
    });

    it("does not echo a secretKey line with an unclosed quote", () => {
      const message = parseError(
        [
          "demo:",
          "  workspace: https://demo.cloud.turbot.com",
          '  secretKey: "SK_UNCLOSED_SECRET',
          "",
        ].join("\n"),
      );
      assert.match(message, /: MISSING_CHAR at line \d+, column \d+$/);
      assert.doesNotMatch(message, /SK_UNCLOSED_SECRET/);
    });

    it("does not name an unresolved alias, which can be the key itself", () => {
      const message = parseError(
        [
          "demo:",
          "  workspace: https://demo.cloud.turbot.com",
          "  accessKey: AK_ALIAS",
          "  secretKey: *SK_ALIAS_SECRET",
          "",
        ].join("\n"),
      );
      assert.match(
        message,
        /^Failed to parse YAML in \/fake\/path.yml: an alias \(\*name\) in the file could not be resolved$/,
      );
      assert.doesNotMatch(message, /SK_ALIAS_SECRET/);
    });

    it("prints no yaml warning quoting a secretKey line, and still loads the profile", () => {
      const emitted: unknown[] = [];
      const original = process.emitWarning;
      process.emitWarning = ((warning: unknown) => {
        emitted.push(warning);
      }) as typeof process.emitWarning;
      try {
        const resolved = resolveConfig({
          env: {
            TURBOT_PROFILE: "demo",
            TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
          },
          readFile: stubReadFile(
            [
              "demo:",
              "  workspace: https://demo.cloud.turbot.com",
              "  accessKey: AK_TAGGED",
              "  secretKey: !unknown SK_TAGGED_SECRET",
              "",
            ].join("\n"),
          ),
        });
        assert.equal(
          resolved.config.TURBOT_SECRET_ACCESS_KEY,
          "SK_TAGGED_SECRET",
        );
      } finally {
        process.emitWarning = original;
      }
      assert.deepEqual(emitted, []);
    });
  });

  it("does not include the path twice in profile-not-found errors", () => {
    try {
      resolveConfig({
        env: {
          TURBOT_PROFILE: "missing",
          TURBOT_CLI_CREDENTIALS_PATH: "/some/path.yml",
        },
        readFile: stubReadFile(SAMPLE_YAML),
      });
      assert.fail("expected throw");
    } catch (err) {
      const message = (err as Error).message;
      const occurrences = (message.match(/\/some\/path\.yml/g) ?? []).length;
      assert.equal(
        occurrences,
        1,
        `path appeared ${occurrences}x in: ${message}`,
      );
    }
  });

  it("never includes credential values in error messages", () => {
    try {
      resolveConfig({
        env: {
          TURBOT_PROFILE: "demo-missing-secret",
          TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
        },
        readFile: stubReadFile(SAMPLE_YAML),
      });
      assert.fail("expected throw");
    } catch (err) {
      const message = (err as Error).message;
      assert.doesNotMatch(message, /AK_X|SK_GOOD|AK_GOOD/);
    }
  });

  describe("prototype-pollution defence", () => {
    it("does not pollute Object.prototype when YAML contains __proto__ as a top-level key", () => {
      const probe = {} as Record<string, unknown>;
      assert.equal(probe.workspace, undefined);

      const resolved = resolveConfig({
        env: {
          TURBOT_PROFILE: "__proto__",
          TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
        },
        readFile: stubReadFile(SAMPLE_YAML),
      });
      assert.equal(resolved.config.TURBOT_ACCESS_KEY_ID, "AK_EVIL");

      const after = {} as Record<string, unknown>;
      assert.equal(after.workspace, undefined);
      assert.equal(after.accessKey, undefined);
    });

    it("does not return the prototype entry for a missing profile when the YAML contains __proto__", () => {
      assert.throws(
        () =>
          resolveConfig({
            env: {
              TURBOT_PROFILE: "fictional-profile",
              TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
            },
            readFile: stubReadFile(SAMPLE_YAML),
          }),
        /Profile 'fictional-profile' not found/,
      );
    });

    it("rejects 'toString' as a profile name (defaultchild on plain Object) so we don't read prototype methods", () => {
      assert.throws(
        () =>
          resolveConfig({
            env: {
              TURBOT_PROFILE: "toString",
              TURBOT_CLI_CREDENTIALS_PATH: "/fake/path.yml",
            },
            readFile: stubReadFile(SAMPLE_YAML),
          }),
        /Profile 'toString' not found/,
      );
    });
  });
});
