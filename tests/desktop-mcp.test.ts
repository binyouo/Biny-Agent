import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createFileConfigStore } from "../src/config/store.js";
import { defaultConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { DesktopMcpService } from "../src/desktop/electron/main/DesktopMcpService.js";
import { argumentsText, EMPTY_DRAFT, parseArguments, parseClipboardConfig, savedArguments, toFieldMutations, toProtocolDraft } from "../src/desktop/renderer/src/mcpFormDraft.js";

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

assert.deepEqual(parseArguments("-y\n/Users/me/My Documents"), ["-y", "/Users/me/My Documents"]);
assert.deepEqual(parseArguments("\n -y \n\nfilesystem-mcp \n"), ["-y", "filesystem-mcp"]);
assert.deepEqual(parseArguments("-y filesystem-mcp"), ["-y", "filesystem-mcp"]);
assert.deepEqual(parseArguments(""), []);
assert.deepEqual(parseArguments("   \n\n"), []);
assert.deepEqual(parseArguments(`--root "/Users/me/My Folder" --name='a b' it's`), ["--root", "/Users/me/My Folder", "--name=a b", "it's"]);
assert.deepEqual(parseArguments('"/Users/me/My Folder"\n--flag'), ["/Users/me/My Folder", "--flag"]);
for (const args of [["/Users/me/My Folder/server.js"], ['{"a": 1}'], ["-y", "a b"], ["plain"], []]) {
  assert.deepEqual(parseArguments(argumentsText(args)), args, "参数写回后保持原样");
}
assert.deepEqual(toProtocolDraft({ ...EMPTY_DRAFT, name: "saved", command: "node", ...savedArguments(["--empty", "", " padded "]) }).args,
  ["--empty", "", " padded "], "没有改动的参数原样提交");

assert.deepEqual(toFieldMutations([], ["OLD_KEY"]), [{ key: "OLD_KEY", action: "clear" }]);
assert.deepEqual(
  toFieldMutations([{ key: "KEEP", value: "", action: "keep" }], ["KEEP", "GONE"]),
  [{ key: "KEEP", action: "keep" }, { key: "GONE", action: "clear" }]
);
assert.deepEqual(
  toFieldMutations([{ key: "RENAMED", value: "v", action: "set" }], ["OLD"]),
  [{ key: "RENAMED", action: "set", value: "v" }, { key: "OLD", action: "clear" }]
);
assert.deepEqual(
  toFieldMutations([{ key: "KEY", value: "v2", action: "set" }], ["KEY"]),
  [{ key: "KEY", action: "set", value: "v2" }]
);

const sseByType = parseClipboardConfig({ mcpServers: { remote: { type: "sse", url: "https://example.com/mcp" } } });
assert.equal(sseByType?.transport, "remote");
assert.equal(sseByType?.remoteProtocol, "sse");
const sseByTransportProtocol = parseClipboardConfig({ mcpServers: { remote: { transportProtocol: "sse", url: "https://example.com/mcp" } } });
assert.equal(sseByTransportProtocol?.remoteProtocol, "sse");
const plainRemote = parseClipboardConfig({ mcpServers: { remote: { url: "https://example.com/mcp" } } });
assert.equal(plainRemote?.remoteProtocol, "streamable-http");

const deadlines = parseClipboardConfig({ mcpServers: { remote: { url: "https://example.com/mcp", startupTimeoutMs: 12_000, timeoutMs: 90_000 } } });
assert.ok(deadlines);
assert.equal(toProtocolDraft(deadlines).startupTimeoutMs, 12_000);
assert.equal(toProtocolDraft(deadlines).timeoutMs, 90_000);
assert.throws(() => toProtocolDraft({ ...deadlines, startupTimeoutMs: "999" }), /启动超时/);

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

const root = await mkdtemp(path.join(os.tmpdir(), "biny-mcp-deadlines-"));
try {
  const credentials = new Map<string, string>();
  const store = createFileConfigStore(root, { globalDir: root, credentialStore: {
    persistent: true, get: async (account) => credentials.get(account),
    set: async (account, value) => { credentials.set(account, value); }, delete: async (account) => { credentials.delete(account); }
  } });
  const persisted = new DesktopMcpService(store, projects as never, agents);
  const before = await store.loadVersioned!();
  const saved = await persisted.upsertServer(undefined, undefined, toProtocolDraft(deadlines), before.revision);
  const summary = saved.servers.find(server => server.name === "remote");
  assert.equal(summary?.startupTimeoutMs, 12_000);
  assert.equal(summary?.timeoutMs, 90_000);
  const file = JSON.parse(await readFile(path.join(root, "config.json"), "utf8"));
  assert.equal(file.extensions.mcp.remote.startupTimeoutMs, 12_000);
  assert.equal(file.extensions.mcp.remote.timeoutMs, 90_000);
  const created = await store.loadVersioned!();
  const restricted = structuredClone(created.config);
  restricted.extensions.mcp.remote!.exposure = "codemode";
  restricted.extensions.mcp.remote!.toolExposure = { erase: "hidden", read: "deferred" };
  await store.saveVersioned!(restricted, created.revision);
  const configured = await store.loadVersioned!();
  await persisted.upsertServer(undefined, "remote", toProtocolDraft({ ...deadlines, name: "renamed" }), configured.revision);
  const renamed = JSON.parse(await readFile(path.join(root, "config.json"), "utf8"));
  assert.equal(renamed.extensions.mcp.remote, undefined);
  assert.equal(renamed.extensions.mcp.renamed.exposure, "codemode");
  assert.deepEqual(renamed.extensions.mcp.renamed.toolExposure, { erase: "hidden", read: "deferred" });

  // 地址里的密钥只显示占位符，改动其他部分后仍要保存成原来的值。
  const remote = (url: string) => toProtocolDraft({ ...EMPTY_DRAFT, name: "secret", transport: "remote", url });
  const readUrl = async () => (await store.load()).extensions.mcp.secret?.url;
  let current = await persisted.upsertServer(undefined, undefined, remote("https://user:pa%40ss@example.com/mcp?token=a%2Bb&region=cn&token=second"), (await store.loadVersioned!()).revision);
  const shown = current.servers.find(server => server.name === "secret")!.commandOrUrl;
  assert.equal(shown, "https://***:***@example.com/mcp?token=***&region=***&token=***");
  current = await persisted.upsertServer(undefined, "secret", remote(shown.replace("/mcp", "/v2").replace("region=***", "region=eu")), current.configRevision);
  assert.equal(await readUrl(), "https://user:pa%40ss@example.com/v2?token=a%2Bb&region=eu&token=second");
  await assert.rejects(persisted.upsertServer(undefined, "secret", remote(shown.replace("example.com", "other.invalid")), current.configRevision), /「用户名」已隐藏，请重新填写/u);
  await assert.rejects(persisted.upsertServer(undefined, "secret", remote("https://example.com/v2?key=***"), current.configRevision), /「key」已隐藏，请重新填写/u);
  current = await persisted.upsertServer(undefined, "secret", remote("https://other.invalid/v2?token=new"), current.configRevision);
  assert.equal(await readUrl(), "https://other.invalid/v2?token=new");

  // 测试连接沿用没有重新填写的密钥，停用的服务器也能测试，失败信息不带出密钥。
  const script = path.join(root, "needs-token.mjs");
  await writeFile(script, `import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js"))};
const server = new McpServer({ name: "needs-token", version: "1" });
server.registerTool(process.env.TOKEN === "saved token" ? "authorized" : "anonymous", { description: "fixture" }, async () => ({ content: [] }));
await server.connect(new StdioServerTransport());
`);
  const local = { ...EMPTY_DRAFT, name: "local", command: process.execPath, ...savedArguments([script]) };
  current = await persisted.upsertServer(undefined, undefined, toProtocolDraft({ ...local, env: [{ key: "TOKEN", value: "saved token", action: "set" }] }), current.configRevision);
  current = await persisted.setEnabled(undefined, "local", false, current.configRevision);
  const edited = toProtocolDraft({ ...local, name: "local 2", env: [{ key: "TOKEN", value: "", action: "keep" }], savedEnvKeys: ["TOKEN"] });
  assert.match((await persisted.testServer(undefined, edited, "local")).toolNames.join(), /_authorized_/u);
  assert.equal((await persisted.testServer(undefined, { ...edited, command: path.join(root, "missing") }, "local")).success, false);
  assert.equal((await store.loadVersioned!()).revision, current.configRevision, "测试连接不改动配置");
} finally { await rm(root, { recursive: true, force: true }); }

console.log("desktop MCP service tests passed");
