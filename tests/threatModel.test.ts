import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The tests compile to dist-test/tests/, so the repository root is two levels up.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const modelPath = join(repoRoot, "THREAT-MODEL.md");

function readModel(): string {
  assert.ok(existsSync(modelPath), "THREAT-MODEL.md is missing from the repository root");
  return readFileSync(modelPath, "utf8");
}

// Every `src/...` or `tests/...` path in backticks, with any trailing text dropped.
function namedPaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/`((?:src|tests)\/[^`\s,]+)`/g)) {
    found.add(match[1]);
  }
  return [...found];
}

describe("THREAT-MODEL.md", () => {
  it("names the assets and each trust boundary", () => {
    const model = readModel();
    assert.match(model, /^## Assets$/m);
    const headings = model.split("\n").filter((line) => line.startsWith("### "));
    for (const boundary of [
      "The MCP client and the model writing tool arguments",
      "The launch directory's `.env`",
      "The Turbot CLI credentials file",
      "The workspace's GraphQL responses",
      "The stderr log the client keeps",
    ]) {
      assert.ok(
        headings.some((heading) => heading.endsWith(`. ${boundary}`)),
        `no boundary section for: ${boundary}`,
      );
    }
  });

  it("names the control that holds each boundary", () => {
    const model = readModel();
    for (const control of [
      "validateReadOnlyGraphQLQuery",
      "credential redaction",
      "outside the server process",
      "package's own `.env`",
      "never the quoted source line",
    ]) {
      assert.ok(model.includes(control), `the model does not name the control: ${control}`);
    }
  });

  it("names only source files that exist, so a moved control cannot leave the model stale", () => {
    const paths = namedPaths(readModel());
    assert.ok(paths.length > 0, "the model names no source file");
    for (const path of paths) {
      assert.ok(existsSync(join(repoRoot, path)), `THREAT-MODEL.md names ${path}, which does not exist`);
    }
  });

  it("does not keep a control when its source file is gone", () => {
    const stale = namedPaths("Held by `src/config/removedByAChange.ts` and `src/utils/redact.ts`.")
      .filter((path) => !existsSync(join(repoRoot, path)));
    assert.deepEqual(stale, ["src/config/removedByAChange.ts"]);
  });
});
