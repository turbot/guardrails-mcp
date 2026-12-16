import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/**
 * A tool as this server defines it: the MCP `Tool` shape plus the `handler`
 * that `setupTools` calls. Newer SDK versions no longer let a `Tool` carry
 * extra keys, so the handler is named here.
 */
export type GuardrailsTool = Tool & {
  // Each tool narrows `args` to its own input type.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (args: any) => Promise<unknown>;
};
