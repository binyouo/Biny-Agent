import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { McpToolHost } from "../src/extensions/mcp.js";
import { ToolRegistry } from "../src/tools/registry.js";

const forbiddenBrowserHeaders = ["origin", "sec-fetch-mode", "sec-fetch-site", "sec-fetch-dest", "sec-fetch-user"];

function hasBrowserHeaders(headers: IncomingHttpHeaders): string[] {
  return forbiddenBrowserHeaders.filter((name) => headers[name] !== undefined);
}

async function startStrictLocalMcpServer() {
  const seenHeaders: IncomingHttpHeaders[] = [];
  let sseStream: ServerResponse | undefined;

  const jsonReply = (response: ServerResponse, id: number, result: unknown): void => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  };

  const sseReply = (id: number, result: unknown): void => {
    sseStream?.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`);
  };

  const handleMessage = (message: { id?: number; method: string; params?: { protocolVersion?: string } }): unknown => {
    if (message.method === "initialize") {
      return {
        protocolVersion: message.params?.protocolVersion ?? "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "strict-local-fixture", version: "1" }
      };
    }
    if (message.method === "tools/list") {
      return { tools: [{ name: "ping", inputSchema: { type: "object" } }] };
    }
    if (message.method === "tools/call") {
      return { content: [{ type: "text", text: "pong" }] };
    }
    return {};
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    seenHeaders.push({ ...request.headers });
    const rejected = hasBrowserHeaders(request.headers);
    if (rejected.length > 0) {
      request.resume();
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end(`Rejected browser request headers: ${rejected.join(", ")}`);
      return;
    }

    if (request.url === "/sse" && request.method === "GET") {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive"
      });
      sseStream = response;
      response.write("event: endpoint\ndata: /sse/messages\n\n");
      request.on("close", () => { if (sseStream === response) sseStream = undefined; });
      return;
    }

    if (request.method !== "POST") {
      response.writeHead(request.method === "DELETE" ? 204 : 405).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const message = JSON.parse(Buffer.concat(chunks).toString()) as {
      id?: number; method: string; params?: { protocolVersion?: string };
    };

    if (request.url === "/sse/messages") {
      response.writeHead(202).end();
      if (message.id !== undefined) sseReply(message.id, handleMessage(message));
      return;
    }

    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    jsonReply(response, message.id, handleMessage(message));
  };

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500).end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    seenHeaders,
    async close() {
      sseStream?.end();
      const closed = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    }
  };
}

for (const protocol of ["streamable-http", "sse"] as const) {
  test(`MCP ${protocol} omits browser Fetch Metadata headers while preserving custom headers`, { timeout: 10_000 }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), `biny-mcp-headers-${protocol}-`));
    const server = await startStrictLocalMcpServer();
    const host = new McpToolHost();
    try {
      const endpoint = protocol === "sse" ? `${server.baseUrl}/sse` : `${server.baseUrl}/mcp`;
      await host.connectConfiguredServers(root, configSchema.parse({
        ...defaultConfig,
        extensions: {
          ...defaultConfig.extensions,
          mcp: {
            local: {
              type: "http",
              url: endpoint,
              transportProtocol: protocol,
              headers: { "X-Client-Token": "synthetic-mcp-header-token" },
              startupTimeoutMs: 2_000
            }
          }
        }
      }), new ToolRegistry());

      const status = host.listServers()[0];
      assert.equal(status?.connected, true, status?.lastError);
      assert.deepEqual(status?.toolNames, ["mcp_local_ping"]);
      assert.equal(await host.callServerTool("local", "ping", {}), "pong");

      assert.ok(server.seenHeaders.length >= 3, "Expected initialize, tools/list, and tools/call requests");
      for (const headers of server.seenHeaders) {
        assert.deepEqual(hasBrowserHeaders(headers), [], `Unexpected browser metadata headers: ${JSON.stringify(headers)}`);
        assert.equal(headers["x-client-token"], "synthetic-mcp-header-token");
      }
    } finally {
      await host.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
