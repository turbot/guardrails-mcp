// Runs in the short-lived child process that templateSandbox.ts starts, never
// in the server. The child runs under Node's permission model with an empty
// environment, so a template that reaches the Function constructor finds no
// secrets in process.env, cannot start processes or workers, cannot write
// files and can only read the package's compiled code and its dependencies.
//
// Protocol: one JSON document { template, input } on stdin; one JSON document
// { output } or { error } on stdout.
import nunjucks from "nunjucks";
import { filters } from "./nunjucksFilters.js";

// No template loader: a template renders from its own text alone, so
// {% include %} and {% extends %} read no file.
const env = new nunjucks.Environment([], { autoescape: false, trimBlocks: true, lstripBlocks: true });
Object.entries(filters).forEach(([name, filter]) => {
  env.addFilter(name, filter);
});

// The permission model does not cover signals: without this a template could
// kill the server (process.ppid) or any other process of the same user.
for (const name of ["kill", "_kill"]) {
  delete (process as unknown as Record<string, unknown>)[name];
}

// Exits once the reply is flushed, so a timer the template left behind cannot
// keep the process alive until the time limit.
function reply(message: { output: string } | { error: string }): void {
  process.stdout.write(JSON.stringify(message), () => process.exit(0));
}

const chunks: Buffer[] = [];
process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
process.stdin.on("end", () => {
  try {
    const { template, input } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    reply({ output: env.renderString(template, { $: input }) });
  } catch (error) {
    reply({ error: error instanceof Error ? error.message : String(error) });
  }
});
