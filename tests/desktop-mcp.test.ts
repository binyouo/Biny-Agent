import assert from "node:assert/strict";
import { defaultConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { DesktopMcpService } from "../src/desktop/electron/main/DesktopMcpService.js";

const configStore = {
  loadVersioned: async () => ({ config: structuredClone(defaultConfig), revision: "sha256:test" })
} as unknown as AgentConfigStore;

const projects = {
  requireProject: () => ({ id: "project", name: "Project", path: "/tmp/project" })
};

const agents = {
  assertNoRunningTasks: () => undefined,
  refreshMcpRuntimes: async () => undefined,
  mcpStatuses: async () => [],
  mcpReconnect: async () => { throw new Error("not used"); },
  mcpDetails: async () => { throw new Error("not used"); }
};

const service = new DesktopMcpService(
  configStore,
  projects as never,
  agents,
  async () => new Response(JSON.stringify({
    version: "1.0.0",
    servers: [
      {
        id: "filesystem",
        name: "Filesystem",
        description: "Local files",
        category: "files",
        author: "community",
        verified: true,
        featured: true,
        repository: "https://example.com/filesystem",
        tags: ["files", "local"],
        installations: [{
          name: "NPX",
          config: JSON.stringify({ command: "npx", args: ["-y", "filesystem-mcp"] }),
          parameters: [{ name: "Root", key: "ROOT", required: true, placeholder: "/tmp" }],
          transports: ["stdio"]
        }]
      },
      {
        id: "remote",
        name: "Remote service",
        description: "HTTP service",
        installations: [{
          name: "SSE",
          config: { url: "https://example.com/mcp" },
          transports: ["sse"]
        }]
      },
      {
        id: "invalid",
        name: "Invalid",
        installations: [{ name: "broken", config: "not-json" }]
      }
    ]
  }), { status: 200 })
);

const state = await service.refreshCatalog();
assert.equal(state.status, "ready");
assert.deepEqual(state.categories, ["files"]);
assert.equal(state.entries.length, 2);
assert.equal(state.entries[0]?.installations[0]?.transport, "stdio");
assert.equal(state.entries[0]?.installations[0]?.parameters[0]?.key, "ROOT");
assert.equal(state.entries[1]?.installations[0]?.transport, "remote");
assert.equal(state.entries[1]?.installations[0]?.remoteProtocol, "sse");

const connectingConfig = {
  ...defaultConfig,
  extensions: {
    ...defaultConfig.extensions,
    mcp: {
      delayed: {
        enabled: true,
        command: "delayed-mcp",
        args: [],
        cwd: ".",
        stderr: "ignore" as const
      }
    }
  }
};
const connectingService = new DesktopMcpService(
  { loadVersioned: async () => ({ config: structuredClone(connectingConfig), revision: "sha256:connecting" }) } as unknown as AgentConfigStore,
  projects as never,
  { ...agents, mcpStatuses: async () => [{ name: "delayed", command: "delayed-mcp", transport: "stdio" as const, enabled: true, connected: false, connecting: true, toolNames: [], promptNames: [], hasResources: false }] },
  async () => new Response(null, { status: 204 })
);
assert.equal((await connectingService.snapshot("project")).servers[0]?.state, "connecting");

const builtin = (await service.snapshot()).servers.find(server => server.name === "computer-use");
assert.ok(builtin, "global settings must expose the built-in MCP even before a workspace Runtime connects");
assert.equal(builtin.transport, "in-process");
assert.equal(builtin.builtin, true);
assert.equal(builtin.state, "not-started");

console.log("desktop MCP service tests passed");
