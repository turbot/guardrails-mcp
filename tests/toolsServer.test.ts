import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

// Drives the real tool registration through the SDK's own client over an
// in-memory transport: no network, no credentials used, no server process.
// It guards the SDK upgrade, where the server's `Tool` typing and the
// request/response schemas changed.

describe("tools over the MCP SDK", () => {
  let client: Client;
  let server: McpServer;
  let toolNames: string[];

  before(async () => {
    process.env.TURBOT_GRAPHQL_ENDPOINT =
      "https://acme.cloud.turbot.com/api/latest/graphql";
    process.env.TURBOT_ACCESS_KEY_ID = "AK_TEST_PLACEHOLDER";
    process.env.TURBOT_SECRET_ACCESS_KEY = "SK_TEST_PLACEHOLDER";

    const { Client: SdkClient } = await import(
      "@modelcontextprotocol/sdk/client/index.js"
    );
    const { McpServer: SdkServer } = await import(
      "@modelcontextprotocol/sdk/server/mcp.js"
    );
    const { InMemoryTransport } = await import(
      "@modelcontextprotocol/sdk/inMemory.js"
    );
    const { setupTools, tools } = await import("../src/tools/index.js");
    toolNames = Object.keys(tools);

    server = new SdkServer(
      { name: "guardrails-test", version: "0.0.0" },
      { capabilities: { tools } as never },
    );
    setupTools(server.server);

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new SdkClient({ name: "test-client", version: "0.0.0" });
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  after(async () => {
    await client.close();
    await server.close();
  });

  it("lists every tool with its input schema and no handler", async () => {
    const { tools: listed } = await client.listTools();
    assert.deepEqual(listed.map((t) => t.name).sort(), [...toolNames].sort());
    assert.ok(listed.length > 0);
    for (const t of listed) {
      assert.equal(t.inputSchema.type, "object", t.name);
      assert.equal("handler" in t, false, t.name);
    }
  });

  it("answers a call whose arguments fail the tool's schema with an error", async () => {
    const result = await client.callTool({
      name: "guardrails_query",
      arguments: {},
    });
    assert.equal(result.isError, true);
    const text = (result.content as Array<{ text: string }>)[0].text;
    assert.match(text, /Missing required field: query/);
  });

  it("refuses a GraphQL mutation before any request is made", async () => {
    const result = await client.callTool({
      name: "guardrails_query",
      arguments: { query: "mutation { deleteResource(id: \"1\") { id } }" },
    });
    assert.equal(result.isError, true);
    const text = (result.content as Array<{ text: string }>)[0].text;
    assert.match(text, /Mutations are not allowed/);
  });

  it("answers an unknown tool with an error", async () => {
    const result = await client.callTool({
      name: "guardrails_no_such_tool",
      arguments: {},
    });
    assert.equal(result.isError, true);
    const text = (result.content as Array<{ text: string }>)[0].text;
    assert.match(text, /Unknown tool/);
  });
});
