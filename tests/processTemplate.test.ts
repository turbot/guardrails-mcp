import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// guardrails_process_template renders the model's template. Nunjucks is not a
// sandbox: any function in scope (the built-in `range` global here) leads to
// the Function constructor, and so to whatever the rendering process can
// reach. These tests drive the real tool and renderer, with no mock, and check
// a template that goes there finds nothing of the server's.

const TEST_ACCESS_KEY = "AK_TEMPLATE_TEST_KEY_112233";
const TEST_SECRET_KEY = "SK_TEMPLATE_TEST_KEY_445566";
const ENV_MARKER = "server-env-value-7f3a9c";

// A template that runs `body` as JavaScript through the Function constructor.
const reach = (body: string) => `out: {{ range.constructor(${JSON.stringify(body)})() }}`;

type ToolResult = { content: Array<{ text: string }>; isError?: boolean };

describe("guardrails_process_template", () => {
  let call: (template: string, input?: Record<string, unknown>) => Promise<ToolResult>;
  let scratch: string;
  // The repository root: the package the compiled tests run from.
  const packageDir = realpathSync(path.join(import.meta.dirname, "..", ".."));

  before(async () => {
    process.env.TURBOT_GRAPHQL_ENDPOINT =
      "https://acme.cloud.turbot.com/api/latest/graphql";
    process.env.TURBOT_ACCESS_KEY_ID = TEST_ACCESS_KEY;
    process.env.TURBOT_SECRET_ACCESS_KEY = TEST_SECRET_KEY;
    process.env.GUARDRAILS_TEMPLATE_TEST_MARKER = ENV_MARKER;
    scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "process-template-test-")));

    const { tool } = await import("../src/tools/guardrails_process_template.js");
    call = async (template, input = {}) =>
      (await tool.handler({ template, input })) as ToolResult;
  });

  after(() => {
    delete process.env.GUARDRAILS_TEMPLATE_TEST_MARKER;
    rmSync(scratch, { recursive: true, force: true });
  });

  describe("templates that use only their input and filters", () => {
    it("renders the input as $ with the custom filters and block trimming", async () => {
      const result = await call(
        [
          "name: {{ $.name | camelCase }}",
          "items:",
          "{% for item in $.items %}",
          "- {{ item | pascalCase }}",
          "{% endfor %}",
          "region: {{ 'us-east-1' | region3 }}",
          "data: {{ $.data | json }}",
        ].join("\n"),
        { name: "hello world", items: ["first one", "second one"], data: { a: 1 } },
      );
      assert.equal(result.isError, undefined, result.content[0].text);
      assert.equal(
        result.content[0].text,
        'name: helloWorld\nitems:\n- FirstOne\n- SecondOne\nregion: UVA\ndata: {\n  "a": 1\n}',
      );
    });

    it("answers an error when the output is not valid YAML", async () => {
      const result = await call("a: [unclosed");
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /^Template output is not valid YAML: /);
    });

    it("answers the Nunjucks error for a template that does not parse", async () => {
      const result = await call("a: {{ $.x ");
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /expected variable end/);
    });

    it("redacts the workspace credentials from the output", async () => {
      const result = await call("key: {{ $.key }}\nsecret: {{ $.secret }}", {
        key: TEST_ACCESS_KEY,
        secret: TEST_SECRET_KEY,
      });
      assert.equal(result.isError, undefined, result.content[0].text);
      assert.equal(result.content[0].text, "key: [REDACTED]\nsecret: [REDACTED]");
    });
  });

  describe("templates that reach the Function constructor", () => {
    it("cannot read the server's environment", async () => {
      const result = await call(
        [
          reach("return process.env.GUARDRAILS_TEMPLATE_TEST_MARKER || 'unset'"),
          `secret: {{ range.constructor("return process.env.TURBOT_SECRET_ACCESS_KEY || 'unset'")() }}`,
          `keys: '{{ range.constructor("return Object.keys(process.env).join(',')")() }}'`,
        ].join("\n"),
      );
      assert.equal(result.isError, undefined, result.content[0].text);
      const [marker, secret, keys] = result.content[0].text.split("\n");
      assert.equal(marker, "out: unset");
      assert.equal(secret, "secret: unset", "the secret was read from the environment");
      // The OS may add a variable of its own (macOS adds one); none of the server's.
      const seen = keys.replace(/^keys: '|'$/g, "").split(",");
      for (const name of ["PATH", "HOME", "TURBOT_ACCESS_KEY_ID", "GUARDRAILS_TEMPLATE_TEST_MARKER"]) {
        assert.equal(seen.includes(name), false, `${name} is in the template's environment`);
      }
    });

    it("cannot run a command through child_process", async () => {
      const result = await call(
        reach(
          "return process.getBuiltinModule('child_process').execSync('echo ran-a-command').toString()",
        ),
      );
      assert.equal(result.isError, true);
      assert.doesNotMatch(result.content[0].text, /ran-a-command/);
      assert.match(result.content[0].text, /allow-child-process/);
    });

    it("cannot reach child_process through process.binding", async () => {
      const result = await call(reach("return typeof process.binding('spawn_sync').spawn"));
      assert.equal(result.isError, true);
      assert.doesNotMatch(result.content[0].text, /function/);
    });

    it("cannot start a worker thread", async () => {
      const result = await call(
        reach(
          "new (process.getBuiltinModule('worker_threads').Worker)('1', { eval: true }); return 'started'",
        ),
      );
      assert.equal(result.isError, true);
      assert.doesNotMatch(result.content[0].text, /started/);
      assert.match(result.content[0].text, /allow-worker/);
    });

    it("cannot read a file outside the package", async () => {
      const file = path.join(scratch, "outside.txt");
      writeFileSync(file, "outside-file-contents");
      const result = await call(
        reach(`return process.getBuiltinModule('fs').readFileSync(${JSON.stringify(file)}, 'utf8')`),
      );
      assert.equal(result.isError, true);
      assert.doesNotMatch(result.content[0].text, /outside-file-contents/);
      assert.match(result.content[0].text, /allow-fs-read/);
    });

    it("cannot read a file in the package root beside the code", async () => {
      // A local checkout keeps its .env in the package root; README.md stands
      // in for it here, as a file that is there in every layout.
      const file = path.join(packageDir, "README.md");
      assert.equal(existsSync(file), true);
      const result = await call(
        reach(`return process.getBuiltinModule('fs').readFileSync(${JSON.stringify(file)}, 'utf8').length`),
      );
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /allow-fs-read/);
    });

    it("cannot read a file through include", async () => {
      const result = await call("{% include 'README.md' %}");
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /template not found: README\.md/);
    });

    it("cannot signal the server or any other process", async () => {
      const result = await call(reach("process.kill(process.ppid, 0); return 'signalled'"));
      assert.equal(result.isError, true);
      assert.doesNotMatch(result.content[0].text, /signalled/);
      assert.match(result.content[0].text, /process\.kill is not a function/);
    });

    it("cannot write a file", async () => {
      const file = path.join(scratch, "written.txt");
      const result = await call(
        reach(`process.getBuiltinModule('fs').writeFileSync(${JSON.stringify(file)}, 'x'); return 'wrote'`),
      );
      assert.equal(result.isError, true);
      assert.equal(existsSync(file), false);
    });
  });
});

describe("renderTemplateSandboxed", () => {
  let render: typeof import("../src/utils/templateSandbox.js").renderTemplateSandboxed;

  before(async () => {
    ({ renderTemplateSandboxed: render } = await import("../src/utils/templateSandbox.js"));
  });

  it("stops a template that runs past the time limit", async () => {
    const started = Date.now();
    const result = await render(reach("while (true) {}"), {}, { timeLimitMs: 1000 });
    assert.deepEqual(result, {
      ok: false,
      error: "Template rendering took longer than 1000 ms and was stopped",
    });
    assert.ok(Date.now() - started < 5000, "the render was not stopped at its limit");
  });

  it("returns once rendered, even when the template leaves a timer running", async () => {
    const result = await render(reach("setInterval(() => {}, 1000); return 'done'"), {}, {
      timeLimitMs: 5000,
    });
    assert.deepEqual(result, { ok: true, output: "out: done" });
  });

  it("answers an error when the renderer exits with no result", async () => {
    const result = await render(reach("process.exit(3)"), {});
    assert.deepEqual(result, {
      ok: false,
      error: "Template renderer stopped with no result (exit code 3)",
    });
  });
});

describe("rendererReadPaths", () => {
  let rendererReadPaths: (pkgDir: string, codeDir: string) => string[];
  let root: string;

  const writePackage = (dir: string, dependencies: Record<string, string> = {}) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: path.basename(dir), dependencies }));
  };

  before(async () => {
    ({ rendererReadPaths } = await import("../src/utils/templateSandbox.js"));
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "renderer-read-paths-")));
  });

  after(() => rmSync(root, { recursive: true, force: true }));

  it("allows the code, its package.json and the renderer's packages, and nothing else", () => {
    // The layout npx and project installs make: most of the package's
    // dependencies sit beside it in a shared node_modules folder.
    const modules = path.join(root, "node_modules");
    const pkg = path.join(modules, "@turbot", "guardrails-mcp");
    const dist = path.join(pkg, "dist");
    writePackage(pkg);
    writeFileSync(path.join(pkg, ".env"), "TURBOT_SECRET_ACCESS_KEY=x");
    writePackage(path.join(modules, "nunjucks"), { asap: "^2" });
    writePackage(path.join(modules, "asap"));
    writePackage(path.join(modules, "js-yaml"));
    writePackage(path.join(modules, "unrelated"));
    // One dependency nested inside the package, as npm does on a version clash.
    writePackage(path.join(pkg, "node_modules", "lodash"));

    assert.deepEqual(rendererReadPaths(pkg, dist), [
      dist,
      path.join(pkg, "package.json"),
      path.join(modules, "nunjucks"),
      path.join(pkg, "node_modules", "lodash"),
      path.join(modules, "js-yaml"),
      path.join(modules, "asap"),
    ]);
  });
});
