// Connects an in-memory MCP client to a server, as an MCP host would.
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type {
  McpRequestContext,
  McpServer,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

export async function connectClient(server: McpServer): Promise<Client> {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

/**
 * A stdio-style connection on protocol revision 2026-07-28: `serveStdio` over
 * an in-memory transport pair, with a client pinned to that revision
 * (add-mcp-events design.md D13).
 */
export async function connectModernClient(
  factory: (context: McpRequestContext) => McpServer,
): Promise<{ client: Client; close(): Promise<void> }> {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const handle = serveStdio(factory, { transport: serverTransport });
  const client = new Client(
    { name: "test-client", version: "0.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(clientTransport);
  return {
    client,
    async close() {
      await client.close();
      await handle.close();
    },
  };
}
