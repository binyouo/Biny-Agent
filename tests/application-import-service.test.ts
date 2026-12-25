import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile, truncate, readdir, utimes } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { promisify } from "node:util";
import { Command } from "commander";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { projectSessionsDir } from "../src/config/paths.js";
import { ApplicationImportService } from "../src/imports/service.js";
import { readSessionEvents } from "../src/session/events.js";
import { refreshSessionIndex } from "../src/session/catalog.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { deleteSessionFile } from "../src/session/store.js";
import { SessionLeaseStore } from "../src/runtime/SessionLease.js";
import { applicationImportsCommand, registerApplicationImportCommands } from "../src/cli/commands/applicationImports.js";

const claude = (content: string) => `${JSON.stringify({ uuid: "source-user", type: "user", message: { role: "user", content } })}\n`;
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-application-import-")));
  const homeDir = path.join(root, "home");
  const workspaceRoot = path.join(root, "workspace");
  const stateRoot = path.join(root, "imports");
  await mkdir(homeDir);
  await mkdir(workspaceRoot);
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  await mkdir(process.env.BINY_AGENT_DIR);
  let config = structuredClone(defaultConfig);
  let revision = 0;
  const configStore: AgentConfigStore = {
    load: async () => config, save: async (value) => { config = value; },
    loadVersioned: async () => ({ config, revision: String(revision) }),
    saveVersioned: async (value, expected) => { assert.equal(expected, String(revision)); config = value; return { config, revision: String(++revision) }; }
  };
  const options = { configStore, homeDir, stateRoot };
  const service = new ApplicationImportService(options);
  return {
    root, homeDir, workspaceRoot, stateRoot, service, configStore,
    config: () => config,
    reopen: () => new ApplicationImportService(options),
    async source(name: string, content: string) {
      const file = path.join(homeDir, ".claude", "projects", "fixture", `${name}.jsonl`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
      return file;
    },
    async close() {
      await refreshSessionIndex(workspaceRoot);
      if (previous === undefined) delete process.env.BINY_AGENT_DIR;
      else process.env.BINY_AGENT_DIR = previous;
      await rm(root, { recursive: true, force: true });
    }
  };
}

await test("local preview imports selected sessions and persists dedupe across concurrent services", async () => {
  const f = await fixture();
  try {
    const file = await f.source("first", claude("First imported text"));
    const untouched = await f.source("unselected", claude("Unselected text"));
    const preview = await f.service.preview("claude");
    assert.equal(preview.items.filter((item) => item.category === "sessions").length, 2);
    const item = preview.items.find((item) => item.detail.includes("first.jsonl"));
    assert.ok(item);
    const request = { previewId: preview.id, itemIds: [item.id], workspaceRoot: f.workspaceRoot };
    const results = await Promise.all([f.service.run(request), f.reopen().run(request)]);
    assert.deepEqual(results.flatMap((history) => history.results.map((result) => result.status)).sort(), ["imported", "skipped"]);
    const imported = results.flatMap((history) => history.results).find((result) => result.status === "imported");
    assert.ok(imported?.sessionId);
    const events = await readSessionEvents(path.join(projectSessionsDir(f.workspaceRoot), `${imported.sessionId}.jsonl`));
    assert.equal(events.find((event) => event.type === "user_message")?.content, "First imported text");
    assert.equal(await readFile(file, "utf8"), claude("First imported text"));
    assert.equal(await readFile(untouched, "utf8"), claude("Unselected text"));
    const snapshot = await f.reopen().snapshot();
    assert.equal(snapshot.history.length, 2);
    assert.equal(snapshot.sync.hasSelection, true);
    assert.equal(snapshot.sync.enabled, false);
    assert.equal((await stat(f.stateRoot)).mode & 0o777, 0o700);
    assert.equal((await stat(path.join(f.stateRoot, "state.json"))).mode & 0o777, 0o600);
  } finally { await f.close(); }
});

await test("selected execution ignores unrelated source files and shares one read across sync targets", async () => {
  const f = await fixture();
  const originalOpen = fs.open;
  const secondWorkspace = path.join(f.root, "second-workspace");
  try {
    await mkdir(secondWorkspace);
    const source = await f.source("zz-selected", claude("Selected"));
    const preview = await f.service.preview("claude");
    const item = preview.items[0]!;
    for (let index = 0; index < 256; index++) await f.source(`aa-${index}`, claude("Unselected"));
    const reads: string[] = [];
    fs.open = async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]).endsWith(".jsonl") && String(args[0]).startsWith(f.homeDir)) reads.push(String(args[0]));
      return await originalOpen(...args);
    };
    const history = await f.service.run({ previewId: preview.id, itemIds: [item.id], workspaceRoot: f.workspaceRoot });
    assert.equal(history.results[0]?.status, "imported");
    assert.deepEqual(reads.splice(0), [source]);
    await f.service.configureSyncSelection({ previewId: preview.id, itemIds: [item.id], workspaceRoot: secondWorkspace });
    await f.service.setSyncEnabled(true);
    await writeFile(source, claude("Updated selected"));
    const synced = await f.service.syncWithEffects();
    assert.deepEqual(reads.splice(0), [source]);
    assert.deepEqual(synced.snapshot.history.slice(0, 2).map(entry => entry.results[0]?.status), ["imported", "imported"]);
    const before = await readFile(path.join(f.stateRoot, "state.json"), "utf8");
    const unchanged = await f.service.syncWithEffects();
    assert.equal(unchanged.effects.stateChanged, false);
    assert.deepEqual(unchanged.effects.sessions, []);
    assert.equal(await readFile(path.join(f.stateRoot, "state.json"), "utf8"), before);
    const legacy = JSON.parse(before);
    for (const selection of legacy.sync.selections) delete selection.files;
    await writeFile(path.join(f.stateRoot, "state.json"), JSON.stringify(legacy));
    reads.length = 0;
    await f.reopen().syncWithEffects();
    assert.deepEqual(reads, [source], "legacy selections discover names but read only the selected content once");
  } finally { fs.open = originalOpen; await refreshSessionIndex(secondWorkspace); await f.close(); }
});

await test("selected source references cannot follow a replacement link or escape their source root", async () => {
  const f = await fixture();
  const originalOpen = fs.open;
  try {
    const selected = await f.source("selected", claude("Selected"));
    const outside = path.join(f.root, "outside.jsonl");
    await writeFile(outside, claude("Outside"));
    const preview = await f.service.preview("claude");
    const input = { previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot };
    await f.service.configureSyncSelection(input);
    await f.service.setSyncEnabled(true);
    let outsideReads = 0;
    fs.open = async (...args: Parameters<typeof fs.open>) => { if (String(args[0]) === outside) outsideReads++; return await originalOpen(...args); };
    await fs.unlink(selected); await symlink(outside, selected);
    assert.equal((await f.service.run(input)).results[0]?.status, "failed");
    const statePath = path.join(f.stateRoot, "state.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.sync.selections[0].files[0].path = outside;
    await writeFile(statePath, JSON.stringify(state));
    const result = await f.reopen().syncWithEffects();
    assert.ok(result.snapshot.sync.lastError);
    assert.deepEqual(result.effects.sessions, []);
    assert.equal(outsideReads, 0);
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")).receipts, []);
  } finally { fs.open = originalOpen; await f.close(); }
});

await test("unchanged snapshots do not rewrite state but interrupted receipts remain durably recovered", async () => {
  const f = await fixture();
  const originalRename = fs.rename;
  try {
    await f.source("selected", claude("Selected"));
    await f.service.preview("claude");
    let writes = 0;
    fs.rename = async (...args: Parameters<typeof fs.rename>) => { if (String(args[1]) === path.join(f.stateRoot, "state.json")) writes++; return await originalRename(...args); };
    await f.service.snapshot(); await f.service.snapshot();
    assert.equal(writes, 0);
    const statePath = path.join(f.stateRoot, "state.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.receipts.push({ key: "key", scope: "scope", status: "attempting", historyId: "history", itemId: "item" });
    await writeFile(statePath, JSON.stringify(state));
    await f.service.snapshot();
    assert.equal(writes, 1);
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).receipts[0].status, "unknown");
    await f.service.snapshot();
    assert.equal(writes, 1);
  } finally { fs.rename = originalRename; await f.close(); }
});

await test("configuration import is selected, preserves existing choices and leaves MCP disabled", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.homeDir, ".claude.json"), JSON.stringify({ mcpServers: { imported: { command: "node", args: ["fixture.js"], env: { TOKEN: "private-source-value" } } } }));
    const preview = await f.service.preview("claude");
    assert.equal(preview.items.length, 1);
    assert.equal(JSON.stringify(preview).includes("private-source-value"), false);
    assert.equal(preview.items[0]?.category, "mcp");
    const before = f.config().defaultModel;
    const history = await f.service.run({ previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot });
    assert.equal(history.results[0]?.status, "imported");
    assert.equal(f.config().extensions.mcp.imported?.enabled, false);
    assert.equal(f.config().defaultModel, before);
    assert.equal(JSON.stringify(await f.service.snapshot()).includes("private-source-value"), false);
    assert.equal((await readFile(path.join(f.stateRoot, "state.json"), "utf8")).includes("private-source-value"), false);
  } finally { await f.close(); }
});

await test("Codex recursive rollout discovery uses the actual transfer pipeline", async () => {
  const f = await fixture();
  try {
    const directory = path.join(f.homeDir, ".codex", "sessions", "2035", "06", "12");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "rollout-fixture.jsonl"), `${JSON.stringify({ type: "session_meta", payload: { session_id: "external-fixture" } })}\n${JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Codex selected text" }] } })}\n`);
    await writeFile(path.join(directory, "unrelated.jsonl"), claude("Wrong format"));
    const preview = await f.service.preview("codex");
    assert.equal(preview.items.length, 1);
    const result = await f.service.run({ previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot });
    assert.equal(result.results[0]?.status, "imported");
    const events = await readSessionEvents(path.join(projectSessionsDir(f.workspaceRoot), `${result.results[0]!.sessionId}.jsonl`));
    assert.equal(events.find((event) => event.type === "user_message")?.content, "Codex selected text");
  } finally { await f.close(); }
});

await test("an unsupported configuration retains truthful skipped history on repeated import", async () => {
  const f = await fixture();
  try {
    await mkdir(path.join(f.homeDir, ".codex"));
    await writeFile(path.join(f.homeDir, ".codex", "config.toml"), 'model = "example"\n');
    await writeFile(path.join(f.homeDir, ".codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "private-token" } }));
    const preview = await f.service.preview("codex");
    assert.ok(preview.items[0]);
    const request = { previewId: preview.id, itemIds: [preview.items[0].id], workspaceRoot: f.workspaceRoot };
    const first = await f.service.run(request);
    assert.equal(first.results[0]?.status, "skipped");
    const repeated = await f.reopen().run(request);
    assert.equal(repeated.results[0]?.status, "skipped");
    assert.doesNotMatch(repeated.results[0]?.detail ?? "", /已导入/u);
    assert.equal(f.config().providers["imported-codex"], undefined);
  } finally { await f.close(); }
});

await test("source edits after revalidation cannot replace the pinned bytes selected by the preview", async () => {
  const f = await fixture();
  try {
    const source = await f.source("pinned", claude("Previewed text"));
    await writeFile(path.join(f.homeDir, ".claude.json"), JSON.stringify({ mcpServers: { change_source: { command: "node", args: [] } } }));
    const originalSave = f.configStore.saveVersioned!.bind(f.configStore);
    f.configStore.saveVersioned = async (...args) => { const result = await originalSave(...args); await writeFile(source, claude("Later replacement")); return result; };
    const preview = await f.service.preview("claude");
    const mcp = preview.items.find((item) => item.category === "mcp");
    const session = preview.items.find((item) => item.category === "sessions");
    assert.ok(mcp && session);
    const history = await f.service.run({ previewId: preview.id, itemIds: [mcp.id, session.id], workspaceRoot: f.workspaceRoot });
    assert.equal(history.results[1]?.status, "imported");
    const events = await readSessionEvents(path.join(projectSessionsDir(f.workspaceRoot), `${history.results[1]!.sessionId}.jsonl`));
    assert.equal(events.find((event) => event.type === "user_message")?.content, "Previewed text");
    assert.equal(await readFile(source, "utf8"), claude("Later replacement"));
  } finally { await f.close(); }
});

await test("write-ahead receipt survives a process exit after configuration publication and forbids replay", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.homeDir, ".claude.json"), JSON.stringify({ mcpServers: { test: { command: "node", args: [] } } }));
    const preview = await f.service.preview("claude");
    assert.ok(preview.items[0]);
    const script = path.join(f.root, "crash.mjs");
    await writeFile(script, `import{ApplicationImportService}from${JSON.stringify(path.resolve("src/imports/service.ts"))};
import{defaultConfig}from${JSON.stringify(path.resolve("src/config/schema.ts"))};import{writeFile,readFile}from'node:fs/promises';
const store={load:async()=>defaultConfig,save:async()=>{},loadVersioned:async()=>({config:defaultConfig,revision:'fixture'}),saveVersioned:async(config)=>{await writeFile(${JSON.stringify(path.join(f.root, "published.json"))},JSON.stringify(config));const state=JSON.parse(await readFile(${JSON.stringify(path.join(f.stateRoot, "state.json"))},'utf8'));if(state.receipts[0]?.status!=='attempting')process.exit(78);process.exit(77)}};
const service=new ApplicationImportService({configStore:store,homeDir:${JSON.stringify(f.homeDir)},stateRoot:${JSON.stringify(f.stateRoot)}});await service.run(${JSON.stringify({ previewId: preview.id, itemIds: [preview.items[0].id], workspaceRoot: f.workspaceRoot })});`);
    await assert.rejects(promisify(execFile)(process.execPath, ["--import", path.resolve("node_modules/tsx/dist/loader.mjs"), script], { timeout: 10_000 }), (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === 77);
    assert.equal(JSON.parse(await readFile(path.join(f.root, "published.json"), "utf8")).extensions.mcp.test.enabled, false);
    const recovered = await f.reopen().snapshot();
    assert.equal(recovered.history[0]?.results[0]?.status, "unknown");
    let writes = 0;
    f.configStore.saveVersioned = async () => { writes++; throw new Error("private-secret-must-not-leak"); };
    const rerun = await f.reopen().run({ previewId: preview.id, itemIds: [preview.items[0].id], workspaceRoot: f.workspaceRoot });
    assert.equal(rerun.results[0]?.status, "unknown");
    assert.equal(writes, 0);
    assert.equal(JSON.stringify(rerun).includes("private-secret"), false);
  } finally { await f.close(); }
});

await test("changing workspace cannot replay an unknown write to the same global configuration", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.homeDir, ".claude.json"), JSON.stringify({ mcpServers: { test: { command: "node", args: [] } } }));
    let writes = 0;
    f.configStore.saveVersioned = async () => { writes++; throw new Error("unknown publication"); };
    const preview = await f.service.preview("claude");
    assert.ok(preview.items[0]);
    const request = { previewId: preview.id, itemIds: [preview.items[0].id], workspaceRoot: f.workspaceRoot };
    assert.equal((await f.service.run(request)).results[0]?.status, "unknown");
    const otherWorkspace = path.join(f.root, "other-workspace");
    await mkdir(otherWorkspace);
    assert.equal((await f.reopen().run({ ...request, workspaceRoot: otherWorkspace })).results[0]?.status, "unknown");
    assert.equal(writes, 1, "both workspaces address the same global configuration authority");
  } finally { await f.close(); }
});

const chatConversation = (id: string, text: string) => ({ id, title: `Conversation ${id}`, current_node: "user", mapping: {
  user: { id: "user", parent: null, children: [], message: { id: `message-${id}`, author: { role: "user" }, content: { content_type: "text", parts: [text] } } }
} });
await test("ChatGPT preview, history and sync selections distinguish export file basenames", async () => {
  const f = await fixture();
  try {
    const files = [path.join(f.root, "first-export.json"), path.join(f.root, "second-export.json")];
    for (const [index, file] of files.entries()) {
      await writeFile(file, JSON.stringify(chatConversation(`export-${index}`, "Selected text")));
      const preview = await f.service.preview("chatgpt", file);
      assert.equal(preview.label, `ChatGPT · ${path.basename(file)}`);
      assert.ok(preview.items[0]);
      const request = { previewId: preview.id, itemIds: [preview.items[0].id], workspaceRoot: f.workspaceRoot };
      if (index === 0) assert.equal((await f.service.run(request)).label, preview.label);
      else await f.service.configureSyncSelection(request);
    }
    const snapshot = await f.reopen().snapshot();
    assert.deepEqual(snapshot.sync.selections?.map((selection) => selection.label), ["ChatGPT · first-export.json", "ChatGPT · second-export.json"]);
    assert.equal(snapshot.history[0]?.label, "ChatGPT · first-export.json");
    assert.equal(snapshot.sync.selections?.some((selection) => selection.label.includes(f.root)), false);
  } finally { await f.close(); }
});
await test("ChatGPT explicit selection and sync do not duplicate an unchanged conversation when another changes", async () => {
  const f = await fixture();
  try {
    const file = path.join(f.root, "conversations.json");
    await writeFile(file, JSON.stringify([chatConversation("first", "Original first"), chatConversation("second", "Original second")]));
    const preview = await f.service.preview("chatgpt", file);
    assert.equal(preview.items.length, 2);
    const first = preview.items.find((item) => item.label === "Conversation first");
    assert.ok(first);
    const imported = await f.service.run({ previewId: preview.id, itemIds: [first.id], workspaceRoot: f.workspaceRoot });
    assert.equal(imported.results[0]?.status, "imported");
    await f.service.setSyncEnabled(true);
    await writeFile(file, JSON.stringify([chatConversation("first", "Original first"), chatConversation("second", "Changed unselected second")]));
    const synced = await f.reopen().sync();
    assert.deepEqual(synced.history, [imported], "an unchanged sync retains the confirmed history without another entry");
    assert.equal(synced.history[0]?.results[0]?.sessionId, imported.results[0]?.sessionId);
    assert.equal(synced.history[0]?.results.length, 1);
  } finally { await f.close(); }
});

await test("unknown saved sources and unsafe state roots do not follow links or scan fake application locations", async () => {
  const f = await fixture();
  try {
    const snapshot = await f.service.snapshot();
    assert.deepEqual(snapshot.sources.map((source) => source.source), ["claude", "codex", "chatgpt"]);
    assert.equal(snapshot.sources.every((source) => source.detected === false), true);
    const target = path.join(f.root, "source.json");
    await writeFile(target, JSON.stringify(chatConversation("first", "Text")));
    const link = path.join(f.root, "linked.json");
    await symlink(target, link);
    const preview = await f.service.preview("chatgpt", link);
    assert.equal(preview.items.length, 0);
    assert.ok(preview.warnings.length);
    const linkedState = path.join(f.root, "linked-state");
    await symlink(f.stateRoot, linkedState);
    await assert.rejects(new ApplicationImportService({ configStore: f.configStore, homeDir: f.homeDir, stateRoot: linkedState }).snapshot(), /真实目录/u);
    const large = path.join(f.root, "large.json");
    await writeFile(large, ""); await truncate(large, 64 * 1024 * 1024 + 1);
    assert.equal((await f.service.preview("chatgpt", large)).items.length, 0);
  } finally { await f.close(); }
});

await test("source parent links are not followed", async () => {
  const f = await fixture();
  try {
    const directory = path.join(f.root, "exports");
    await mkdir(directory);
    await writeFile(path.join(directory, "conversations.json"), JSON.stringify(chatConversation("first", "Text")));
    const linked = path.join(f.root, "linked-parent");
    await symlink(directory, linked);
    const preview = await f.service.preview("chatgpt", path.join(linked, "conversations.json"));
    assert.equal(preview.items.length, 0, "source parent aliases must not bypass link refusal");
    assert.ok(preview.warnings.length);
  } finally { await f.close(); }
});

for (const phase of ["writeFile", "sync"] as const) {
  await test(`failed atomic state ${phase} removes its exclusive temporary file`, async () => {
    const f = await fixture();
    const originalOpen = fs.open;
    try {
      await f.source("seed", claude("Seed"));
      const preview = await f.service.preview("claude");
      const before = await readFile(path.join(f.stateRoot, "state.json"), "utf8");
      fs.open = async (...args: Parameters<typeof fs.open>) => {
        const handle = await originalOpen(...args);
        if (path.basename(String(args[0])).startsWith(".state-")) handle[phase] = async () => { throw new Error("simulated state publication failure"); };
        return handle;
      };
      await assert.rejects(f.service.configureSyncSelection({ previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot }), /simulated state publication failure/u);
      fs.open = originalOpen;
      assert.equal((await readdir(f.stateRoot)).some((file) => file.startsWith(".state-")), false, "failed publication must clean its own temporary file");
      assert.equal(await readFile(path.join(f.stateRoot, "state.json"), "utf8"), before);
    } finally { fs.open = originalOpen; await f.close(); }
  });
}

await test("bounded preview does not expose more than 256 local items", async () => {
  const f = await fixture();
  try {
    await Promise.all(Array.from({ length: 257 }, (_, index) => f.source(`session-${String(index).padStart(3, "0")}`, claude("Text"))));
    const preview = await f.service.preview("claude");
    assert.equal(preview.items.length, 256);
    assert.ok(preview.warnings.some((warning) => warning.includes("只列出最近更新")));
  } finally { await f.close(); }
});

await test("ChatGPT records without source IDs do not silently sync a changed array position", async () => {
  const f = await fixture();
  try {
    const file = path.join(f.root, "no-ids.json");
    const { id: _ignored, ...first } = chatConversation("first", "First selected");
    await writeFile(file, JSON.stringify([first]));
    const preview = await f.service.preview("chatgpt", file);
    assert.ok(preview.items[0]);
    await f.service.run({ previewId: preview.id, itemIds: [preview.items[0].id], workspaceRoot: f.workspaceRoot });
    await f.service.setSyncEnabled(true);
    const { id: _otherIgnored, ...replacement } = chatConversation("replacement", "Different conversation");
    await writeFile(file, JSON.stringify([replacement]));
    const snapshot = await f.reopen().sync();
    assert.ok(snapshot.sync.lastError);
    assert.equal(snapshot.history.length, 1, "an unstable array position is not continuing selection authorization");
  } finally { await f.close(); }
});

await test("CLI preview and execution return the same persisted domain results in text and JSON", async () => {
  const f = await fixture();
  const previousLog = console.log;
  const lines: string[] = [];
  console.log = (value: unknown) => lines.push(String(value));
  try {
    await f.source("cli", claude("CLI imported text"));
    const options = { configStore: f.configStore, homeDir: f.homeDir, stateRoot: f.stateRoot };
    const preview = await applicationImportsCommand(f.workspaceRoot, "preview", { ...options, source: "claude", json: true });
    assert.ok("items" in preview);
    assert.equal(JSON.parse(lines.at(-1)!).id, preview.id);
    const history = await applicationImportsCommand(f.workspaceRoot, "run", { ...options, previewId: preview.id, itemIds: [preview.items[0]!.id], json: false });
    assert.ok("results" in history);
    assert.equal(history.results[0]?.status, "imported");
    assert.equal(lines.some((line) => line.includes("imported") && line.includes("cli")), true);
    assert.equal((await f.service.snapshot()).history[0]?.id, history.id);
    assert.equal((await readdir(f.stateRoot)).some((file) => file.startsWith("session-snapshot-")), false);
  } finally { console.log = previousLog; await f.close(); }
});

await test("registered Commander commands honor inherited JSON flags before and after the subcommand", async () => {
  const f = await fixture();
  const originalLog = console.log;
  const originalExitCode = process.exitCode;
  const lines: string[] = [];
  console.log = (line: unknown) => lines.push(String(line));
  try {
    const file = path.join(f.root, "cli-source.json");
    await writeFile(file, JSON.stringify(chatConversation("first", "Registered CLI text")));
    for (const args of [
      ["imports", "preview", "chatgpt", "--file", file, "--json"],
      ["imports", "--json", "preview", "chatgpt", "--file", file]
    ]) {
      const program = new Command();
      registerApplicationImportCommands(program, f.workspaceRoot);
      await program.parseAsync(args, { from: "user" });
      const preview = JSON.parse(lines.at(-1)!) as { id: string; items: Array<{ id: string }> };
      assert.equal(preview.items.length, 1);
      const run = new Command();
      registerApplicationImportCommands(run, f.workspaceRoot);
      await run.parseAsync(["imports", "run", preview.id, "--item", preview.items[0]!.id, "--json"], { from: "user" });
      assert.ok(["imported", "skipped"].includes(JSON.parse(lines.at(-1)!).results[0]?.status));
    }
  } finally { console.log = originalLog; process.exitCode = originalExitCode; await f.close(); }
});

await test("sync configuration replaces the selected range and can remove it without importing", async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.service.setSyncEnabled(true), /先选择/u);
    const first = await f.source("first", claude("First"));
    const second = await f.source("second", claude("Second"));
    const preview = await f.service.preview("claude");
    const [one, two] = preview.items;
    assert.ok(one && two);
    await f.service.run({ previewId: preview.id, itemIds: [one.id, two.id], workspaceRoot: f.workspaceRoot });
    const before = (await f.service.snapshot()).history.length;
    const configured = await f.service.configureSyncSelection({ previewId: preview.id, itemIds: [two.id], workspaceRoot: f.workspaceRoot });
    assert.deepEqual(configured.sync.selections?.[0]?.itemIds, [two.id]);
    assert.equal(configured.history.length, before, "selection changes alone do not import");
    await f.service.setSyncEnabled(true);
    await writeFile(first, claude("Changed first"));
    await writeFile(second, claude("Changed second"));
    const synced = await f.reopen().sync();
    assert.deepEqual(synced.history[0]?.results.map((result) => result.id), [two.id]);
    await f.service.configureSyncSelection({ previewId: preview.id, itemIds: [], workspaceRoot: f.workspaceRoot });
    const snapshot = await f.reopen().snapshot();
    assert.equal(snapshot.sync.hasSelection, false);
    assert.equal(snapshot.sync.enabled, false);
  } finally { await f.close(); }
});

await test("a concurrent disable waits for the admitted sync batch and prevents later admission", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.homeDir, ".claude.json"), JSON.stringify({ mcpServers: {
      first: { command: "node", args: ["first.js"] }, second: { command: "node", args: ["second.js"] }
    } }));
    const preview = await f.service.preview("claude");
    assert.equal(preview.items.length, 2);
    await f.service.configureSyncSelection({ previewId: preview.id, itemIds: preview.items.map((item) => item.id), workspaceRoot: f.workspaceRoot });
    await f.service.setSyncEnabled(true);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const admitted = new Promise<void>((resolve) => { started = resolve; });
    let writes = 0;
    const originalSave = f.configStore.saveVersioned!.bind(f.configStore);
    f.configStore.saveVersioned = async (...args) => {
      if (++writes === 1) { started(); await gate; }
      return await originalSave(...args);
    };
    const syncing = f.service.sync();
    await admitted;
    let disabled = false;
    const disabling = f.reopen().setSyncEnabled(false).then((snapshot) => { disabled = true; return snapshot; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(disabled, false, "the setting write waits for the admitted batch");
    release();
    await syncing;
    assert.equal((await disabling).sync.enabled, false);
    assert.equal(writes, 2, "both already-admitted items finish before the setting applies");
    await f.reopen().sync();
    assert.equal(writes, 2, "no new synchronization starts after disable returns");
  } finally { await f.close(); }
});

await test("changed source refuses stale preview then imports a new session without changing the old one", async () => {
  const f = await fixture();
  try {
    const file = await f.source("first", claude("Original"));
    const preview = await f.service.preview("claude");
    assert.ok(preview.items.length, "source conversations must appear in the preview");
    const request = { previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot };
    const initial = await f.service.run(request);
    await writeFile(file, claude("Updated"));
    const stale = await f.service.run(request);
    assert.equal(stale.results[0]?.status, "failed");
    assert.match(stale.results[0]?.detail ?? "", /变化.*预览/u);
    const fresh = await f.service.preview("claude");
    const next = await f.service.run({ ...request, previewId: fresh.id, itemIds: [fresh.items[0]!.id] });
    assert.equal(next.results[0]?.status, "imported");
    assert.notEqual(initial.results[0]?.sessionId, next.results[0]?.sessionId);
    const originalEvents = await readSessionEvents(path.join(projectSessionsDir(f.workspaceRoot), `${initial.results[0]!.sessionId}.jsonl`));
    assert.equal(originalEvents.find((event) => event.type === "user_message")?.content, "Original");
  } finally { await f.close(); }
});

await test("sync after restart processes changed selected content only", async () => {
  const f = await fixture();
  try {
    const selected = await f.source("selected", claude("One"));
    const preview = await f.service.preview("claude");
    assert.ok(preview.items.length, "source conversations must appear in the preview");
    await f.service.run({ previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot });
    await f.service.setSyncEnabled(true);
    await f.source("new-unselected", claude("Never selected"));
    await writeFile(selected, claude("Two"));
    const synced = await f.reopen().sync();
    assert.equal(synced.history[0]?.results.length, 1);
    assert.equal(synced.history[0]?.results[0]?.status, "imported");
    assert.equal(synced.history[0]?.results[0]?.label, "Two");
    const stable = await f.reopen().sync();
    assert.deepEqual(stable.history, synced.history, "unchanged content does not create a redundant history entry");
  } finally { await f.close(); }
});

const claudeTurn = (index: number) => [
  { uuid: `user-${String(index)}`, type: "user", message: { role: "user", content: `Question ${String(index)}` } },
  { uuid: `assistant-${String(index)}`, parentUuid: `user-${String(index)}`, type: "assistant", message: { role: "assistant", content: [{ type: "text", text: `Answer ${String(index)}` }] } }
];
const codexTurn = (index: number) => [
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `Question ${String(index)}` }] } },
  { type: "response_item", payload: { type: "reasoning", summary: [{ type: "summary_text", text: `Reasoning ${String(index)}` }] } },
  { type: "response_item", payload: { type: "function_call", name: "shell", call_id: `call-${String(index)}`, arguments: "{}" } },
  { type: "response_item", payload: { type: "function_call_output", call_id: `call-${String(index)}`, output: "ok" } },
  { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `Answer ${String(index)}` }] } }
];
const jsonLines = (records: unknown[]) => `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
const conversationFile = (turns: number) => {
  const mapping: Record<string, unknown> = { root: { id: "root", parent: null, children: ["m0"], message: null } };
  for (let index = 0; index < turns * 2; index++) {
    mapping[`m${String(index)}`] = { id: `m${String(index)}`, parent: index ? `m${String(index - 1)}` : "root", children: index + 1 < turns * 2 ? [`m${String(index + 1)}`] : [],
      message: { id: `message-${String(index)}`, author: { role: index % 2 ? "assistant" : "user" }, content: { content_type: "text", parts: [`${index % 2 ? "Answer" : "Question"} ${String(Math.floor(index / 2))}`] } } };
  }
  return JSON.stringify([{ id: "conversation", title: "Growing", current_node: `m${String(turns * 2 - 1)}`, mapping }]);
};
const sessionsIn = async (workspaceRoot: string) => (await readdir(projectSessionsDir(workspaceRoot))).filter((name) => name.endsWith(".jsonl"));
const sessionEvents = async (workspaceRoot: string, sessionId: string) => await readSessionEvents(path.join(projectSessionsDir(workspaceRoot), `${sessionId}.jsonl`));
const userTexts = async (workspaceRoot: string, sessionId: string) => (await sessionEvents(workspaceRoot, sessionId)).flatMap((event) => event.type === "user_message" ? [event.content] : []);

for (const source of ["claude", "codex", "chatgpt"] as const) await test(`${source}: sync appends new turns to the session it imported before`, async () => {
  const f = await fixture();
  try {
    const file = source === "claude" ? path.join(f.homeDir, ".claude", "projects", "fixture", "live.jsonl")
      : source === "codex" ? path.join(f.homeDir, ".codex", "sessions", "2035", "06", "12", "rollout-live.jsonl") : path.join(f.root, "conversations.json");
    await mkdir(path.dirname(file), { recursive: true });
    const write = async (turns: number) => { await writeFile(file, source === "chatgpt" ? conversationFile(turns)
      : jsonLines(Array.from({ length: turns }, (_, index) => source === "claude" ? claudeTurn(index) : codexTurn(index)).flat())); };
    await write(1);
    const preview = await f.service.preview(source, source === "chatgpt" ? file : undefined);
    assert.equal(preview.items[0]?.label, source === "chatgpt" ? "Growing" : "Question 0");
    const first = await f.service.run({ previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot });
    const sessionId = first.results[0]!.sessionId!;
    const initial = await sessionEvents(f.workspaceRoot, sessionId);
    await f.service.setSyncEnabled(true);
    for (const turns of [2, 3, 5]) {
      await write(turns);
      const { snapshot, effects } = await f.reopen().syncWithEffects();
      assert.equal(snapshot.sync.lastError, undefined);
      assert.deepEqual(effects.sessions, [{ workspaceRoot: f.workspaceRoot, sessionIds: [sessionId] }]);
      assert.deepEqual(snapshot.history.map((entry) => entry.results.map((result) => result.sessionId)), [[sessionId]], "an update does not add another import");
      assert.match(snapshot.history[0]!.results[0]!.detail ?? "", /新内容已接到/u);
      assert.deepEqual(await sessionsIn(f.workspaceRoot), [`${sessionId}.jsonl`]);
      assert.deepEqual(await userTexts(f.workspaceRoot, sessionId), Array.from({ length: turns }, (_, index) => `Question ${String(index)}`));
    }
    const events = await sessionEvents(f.workspaceRoot, sessionId);
    assert.deepEqual(events.slice(0, initial.length), initial, "messages imported earlier keep their identity");
    const linked = events.flatMap((event) => event.type === "user_message" || event.type === "agent_message" ? [event] : []);
    assert.ok(linked.slice(1).every((event, index) => event.parentMessageId === linked[index]!.messageId), "new messages continue the same thread");
    const state = JSON.parse(await readFile(path.join(f.stateRoot, "state.json"), "utf8")) as { receipts: unknown[] };
    assert.equal(state.receipts.length, 1);
  } finally { await f.close(); }
});

await test("sync leaves an imported session alone once the user continued or deleted it", async () => {
  const f = await fixture();
  try {
    const file = await f.source("live", jsonLines(claudeTurn(0)));
    const preview = await f.service.preview("claude");
    const request = { previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot };
    const original = (await f.service.run(request)).results[0]!.sessionId!;
    await f.service.setSyncEnabled(true);
    const recorder = new SessionRecorder(f.workspaceRoot, original);
    recorder.record({ type: "user_message", content: "Continued in Biny" });
    await recorder.close();

    await writeFile(file, jsonLines([...claudeTurn(0), ...claudeTurn(1)]));
    const copied = await f.service.syncWithEffects();
    const copy = copied.snapshot.history[0]!.results[0]!.sessionId!;
    assert.notEqual(copy, original);
    assert.deepEqual(await userTexts(f.workspaceRoot, original), ["Question 0", "Continued in Biny"]);
    await writeFile(file, jsonLines([...claudeTurn(0), ...claudeTurn(1), ...claudeTurn(2)]));
    assert.deepEqual((await f.service.syncWithEffects()).effects.sessions, [{ workspaceRoot: f.workspaceRoot, sessionIds: [copy] }], "later changes go to the newer copy");
    assert.deepEqual((await sessionsIn(f.workspaceRoot)).sort(), [`${original}.jsonl`, `${copy}.jsonl`].sort());

    await deleteSessionFile(f.workspaceRoot, copy);
    await writeFile(file, jsonLines([0, 1, 2, 3].flatMap(claudeTurn)));
    const skipped = await f.service.syncWithEffects();
    assert.deepEqual(skipped.effects.sessions, []);
    assert.equal(skipped.snapshot.sync.lastError, undefined);
    assert.match(skipped.snapshot.history[0]!.results[0]!.detail ?? "", /已在 Biny 中删除/u);
    assert.deepEqual(await sessionsIn(f.workspaceRoot), [`${original}.jsonl`]);

    const fresh = await f.service.preview("claude");
    const again = { ...request, previewId: fresh.id };
    const restored = (await f.service.run(again)).results[0]!;
    assert.equal(restored.status, "imported");
    await deleteSessionFile(f.workspaceRoot, restored.sessionId!);
    assert.equal((await f.service.run(again)).results[0]!.status, "imported", "a deleted session can be imported again even if the source is unchanged");
  } finally { await f.close(); }
});

await test("a session in use is updated after it is released", async () => {
  const f = await fixture();
  try {
    const file = await f.source("live", jsonLines(claudeTurn(0)));
    const preview = await f.service.preview("claude");
    const sessionId = (await f.service.run({ previewId: preview.id, itemIds: [preview.items[0]!.id], workspaceRoot: f.workspaceRoot })).results[0]!.sessionId!;
    await f.service.setSyncEnabled(true);
    await writeFile(file, jsonLines([...claudeTurn(0), ...claudeTurn(1)]));
    const leases = await SessionLeaseStore.open(f.workspaceRoot);
    leases.acquire(sessionId);
    try {
      const waiting = await f.service.syncWithEffects();
      assert.deepEqual([waiting.effects.sessions, waiting.snapshot.sync.lastError], [[], undefined]);
      assert.deepEqual(await userTexts(f.workspaceRoot, sessionId), ["Question 0"]);
    } finally { leases.close(); }
    assert.deepEqual((await f.service.syncWithEffects()).effects.sessions, [{ workspaceRoot: f.workspaceRoot, sessionIds: [sessionId] }]);
    assert.deepEqual(await userTexts(f.workspaceRoot, sessionId), ["Question 0", "Question 1"]);
  } finally { await f.close(); }
});

await test("automatic checks wait for a quiet source, read only changes and report a broken source once", async () => {
  const f = await fixture();
  const originalOpen = fs.open;
  try {
    const file = await f.source("live", jsonLines(claudeTurn(0)));
    const other = await f.source("other", jsonLines(claudeTurn(9)));
    const quiet = async (...files: string[]) => { const time = new Date(Date.now() - 10 * 60_000); for (const target of files) await utimes(target, time, time); };
    await quiet(file, other);
    const preview = await f.service.preview("claude");
    const history = await f.service.run({ previewId: preview.id, itemIds: preview.items.map((item) => item.id), workspaceRoot: f.workspaceRoot });
    const sessionId = history.results.find((result) => result.label === "Question 0")!.sessionId!;
    await f.service.setSyncEnabled(true);
    const reads: string[] = [];
    fs.open = async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]).startsWith(f.homeDir)) reads.push(path.basename(String(args[0])));
      return await originalOpen(...args);
    };
    assert.equal((await f.service.syncWithEffects(true)).effects.stateChanged, false);
    assert.deepEqual(reads.splice(0).sort(), ["live.jsonl", "other.jsonl"], "the first check reads the whole selection");
    await f.service.syncWithEffects(true);
    assert.deepEqual(reads.splice(0), []);

    await writeFile(file, jsonLines([...claudeTurn(0), ...claudeTurn(1)]));
    const active = await f.service.syncWithEffects(true);
    assert.deepEqual([active.effects.stateChanged, active.snapshot.sync.lastError, reads.splice(0)], [false, undefined, []], "a source still being written is left for a later check");
    await quiet(file);
    assert.deepEqual((await f.service.syncWithEffects(true)).effects.sessions, [{ workspaceRoot: f.workspaceRoot, sessionIds: [sessionId] }]);
    assert.deepEqual(reads.splice(0), ["live.jsonl"]);

    await writeFile(file, `${jsonLines([...claudeTurn(0), ...claudeTurn(1)])}{"type":`);
    await quiet(file);
    const broken = await f.service.syncWithEffects(true);
    assert.match(broken.snapshot.sync.lastError ?? "", /未完成/u);
    assert.match(broken.snapshot.history[0]!.results.find((result) => result.sessionId === sessionId)!.detail ?? "", /没有同步成功/u);
    reads.length = 0;
    const repeated = await f.service.syncWithEffects(true);
    assert.deepEqual([repeated.effects.stateChanged, repeated.snapshot.sync.lastError, reads.splice(0)], [false, broken.snapshot.sync.lastError, []]);
    assert.deepEqual(repeated.snapshot.history, broken.snapshot.history);
    await writeFile(file, jsonLines([0, 1, 2].flatMap(claudeTurn)));
    const repaired = await f.service.syncWithEffects();
    assert.equal(repaired.snapshot.sync.lastError, undefined);
    assert.deepEqual(await userTexts(f.workspaceRoot, sessionId), ["Question 0", "Question 1", "Question 2"]);
  } finally { fs.open = originalOpen; await f.close(); }
});

await test("the preview lists the most recent sessions first", async () => {
  const f = await fixture();
  try {
    for (const [index, name] of ["b-middle", "a-newest", "c-oldest"].entries()) {
      const file = await f.source(name, jsonLines([{ type: "user", isMeta: true, message: { role: "user", content: "<command-name>/clear</command-name>" } }, { type: "user", message: { role: "user", content: [{ type: "text", text: `${name}\nsecond line` }] } }]));
      const time = new Date(Date.UTC(2036, 0, 10 - [1, 0, 2][index]!));
      await utimes(file, time, time);
    }
    const preview = await f.service.preview("claude");
    assert.deepEqual(preview.items.map((item) => item.label), ["a-newest", "b-middle", "c-oldest"]);
    assert.match(preview.items[0]!.detail, /^2036.*a-newest\.jsonl$/u);
  } finally { await f.close(); }
});

await test("symlinked source is excluded and malformed item cannot block independent valid imports", async () => {
  const f = await fixture();
  try {
    const target = await f.source("good", claude("Good"));
    await f.source("broken", "not-json\n");
    await symlink(target, path.join(path.dirname(target), "linked.jsonl"));
    const preview = await f.service.preview("claude");
    assert.equal(preview.items.some((item) => item.detail.includes("linked.jsonl")), false);
    assert.ok(preview.warnings.length);
    const result = await f.service.run({ previewId: preview.id, itemIds: preview.items.map((item) => item.id), workspaceRoot: f.workspaceRoot });
    assert.equal(result.results.filter((item) => item.status === "imported").length, 1);
    assert.equal(result.results.filter((item) => item.status === "failed").length, 1);
    assert.equal(result.results.some((item) => item.status === "unknown"), false, "validation failures are proven before writing sessions");
  } finally { await f.close(); }
});
