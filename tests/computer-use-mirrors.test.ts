import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeProcessDriver } from "../src/computer/nativeDriver.js";
import { createComputerUseMcpServer } from "../src/computer/mcpServer.js";
import { ComputerUseController, type ComputerDriver, type DriverReply } from "../src/computer/controller.js";
import { createFileConfigStore } from "../src/config/store.js";
import { ComputerAuditStore } from "../src/computer/auditStore.js";
import { LocalComputerMcpPolicy } from "../src/computer/mcpPolicy.js";

const helper = NativeProcessDriver.resolveBinary();
const nativeHelperSkip = process.platform !== "darwin" ? "requires macOS"
  : existsSync(helper) ? false : `computer-use helper is not built: ${helper} is missing (run pnpm build:activity-sidecar)`;

test("standalone MCP only lists and closes its own mirrors and cleans them up on disconnect", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-mcp-mirror-owner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const owners = new Map<number, unknown>();
  const store = createFileConfigStore(root, { globalDir: root });
  const peers = [];
  for (const name of ["first", "second"]) {
    const driver = new NativeProcessDriver(() => undefined);
    driver.daemonCommand = async (cmd, args = {}) => {
      const window = Number(args.window_id);
      let data: Record<string, unknown>;
      if (cmd === "app_identity") data = { pid: 12, bundleId: "test.fixture", name: "Fixture", running: true };
      else if (cmd === "pip_open") {
        owners.set(window, args.request_id);
        data = { window_id: window };
      } else if (cmd === "pip_close") {
        const selected = [...owners].filter(([id, owner]) => (args.all || id === window) && (args.request_id === undefined || owner === args.request_id));
        for (const [id] of selected) owners.delete(id);
        data = { closed: selected.length };
      } else {
        data = { sessions: [...owners].filter(([, owner]) => args.request_id === undefined || owner === args.request_id).map(([id]) => ({ window_id: id })), armed: [] };
      }
      return { data, images: [] };
    };
    const server = createComputerUseMcpServer(driver, new LocalComputerMcpPolicy(driver, store, new ComputerAuditStore(), async () => undefined, async () => undefined));
    const client = new Client({ name, version: "1" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await Promise.all([client.connect(left), server.connect(right)]);
    peers.push({ client, server });
  }
  const [first, second] = peers;
  assert.ok(first && second);
  for (const [peer, id] of [[first, 42], [second, 43]] as const) {
    const open = await peer.client.callTool({ name: "pip_open", arguments: { pid: 12, window_id: id } });
    assert.notEqual(open.isError, true, JSON.stringify(open));
  }
  const listed = await first.client.callTool({ name: "pip_list", arguments: {} });
  const content = listed.content as { text: string }[];
  assert.deepEqual(JSON.parse(content[0]!.text).sessions, [{ window_id: 42 }]);
  await second.client.callTool({ name: "pip_close", arguments: { window_id: 42 } });
  assert.deepEqual([...owners.keys()], [42, 43]);
  await first.client.close();
  await first.server.close();
  assert.deepEqual([...owners.keys()], [43]);
  await second.client.callTool({ name: "pip_close", arguments: { all: true } });
  assert.equal(owners.size, 0);
});

test("closing standalone MCP cancels a pending mirror open before cleaning up its lease", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-mcp-mirror-pending-"));
  const opening = Promise.withResolvers<AbortSignal | undefined>();
  const finish = Promise.withResolvers<void>();
  const calls: string[] = [];
  const driver = new NativeProcessDriver(() => undefined);
  driver.daemonCommand = async (cmd, _args, signal) => {
    calls.push(cmd);
    if (cmd === "app_identity") return { data: { pid: 12, bundleId: "test.fixture", name: "Fixture", running: true }, images: [] };
    if (cmd === "pip_open") {
      signal?.addEventListener("abort", () => finish.resolve(), { once: true });
      opening.resolve(signal);
      await finish.promise;
      signal?.throwIfAborted();
    }
    return { data: {}, images: [] };
  };
  const policy = new LocalComputerMcpPolicy(driver, createFileConfigStore(root, { globalDir: root }), new ComputerAuditStore(), async () => undefined, async () => undefined);
  const server = createComputerUseMcpServer(driver, policy);
  const client = new Client({ name: "mirror-pending", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    finish.resolve();
    try { await client.close(); await server.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  await Promise.all([client.connect(left), server.connect(right)]);
  const opened = client.callTool({ name: "pip_open", arguments: { pid: 12, window_id: 42 } }).catch(() => undefined);
  const signal = await opening.promise;
  const closing = server.close();
  assert.equal(signal?.aborted, true);
  await closing;
  await opened;
  assert.deepEqual(calls, ["app_identity", "pip_open", "pip_close"]);
});

test("in-product mirrors enforce app approval and close a late open after takeover", async () => {
  const calls: { operation: string; args: Record<string, unknown> }[] = [];
  let finish: (value: DriverReply) => void = () => undefined;
  let opened: () => void = () => undefined;
  const dispatched = new Promise<void>(resolve => { opened = resolve; });
  const driver: ComputerDriver = {
    start: async () => undefined, stop: async () => undefined,
    list: async () => { throw new Error("unused"); }, observe: async () => { throw new Error("unused"); }, act: async () => { throw new Error("unused"); },
    mirror: async (operation, args) => {
      calls.push({ operation, args });
      if (operation === "open") { opened(); return await new Promise<DriverReply>(resolve => { finish = resolve; }); }
      return { data: { closed: 1 }, images: [] };
    }
  };
  let approved = false;
  const controller = new ComputerUseController(driver, { enabled: true, authorize: async () => {
    if (!approved) throw new Error("approval_required"); return "com.example.editor";
  } });
  const request = { operation: "open" as const, pid: 12, windowId: "42", onMinimize: true };
  await assert.rejects(controller.mirror("session", request), /approval_required/);
  assert.equal(calls.length, 0);
  approved = true;
  const opening = controller.mirror("session", request);
  await dispatched;
  controller.control("takeover");
  finish({ data: { window_id: 42, pid: 12 }, images: [] });
  await assert.rejects(opening, /computer_mirror_invalidated/);
  assert.ok(calls.some(call => call.operation === "close" && call.args.window_id === 42 && call.args.request_id === calls[0]!.args.request_id));
});

test("the real daemon exposes mirror state and rejects invalid targets without opening a window", { skip: nativeHelperSkip }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "biny-mirror-"));
  const driver = new NativeProcessDriver(() => undefined, { socketDir: directory });
  try {
    assert.deepEqual((await driver.daemonCommand("pip_list")).data, { sessions: [], armed: [] });
    await assert.rejects(driver.daemonCommand("pip_open", { window_id: 0 }), /pip_invalid_window_id/);
    await assert.rejects(driver.daemonCommand("pip_close", {}), /pip_close_requires_target/);
    assert.equal((await driver.daemonCommand("pip_close", { all: true })).data.closed, 0);
    assert.equal((await driver.daemonCommand("appshot_status")).data.tapDisablesRecovered, 0);
    const unmappable = Array.from({ length: 600 }, (_, index) => String.fromCharCode(0xe000 + index)).join("");
    await assert.rejects(driver.daemonCommand("type_text", { pid: process.pid, text: unmappable, input_method: "physical" }), /input_method_(unmappable_character|layout_required|layout_unavailable)/);
  } finally { await driver.dispose(); await rm(directory, { recursive: true, force: true }); }
});

test("MCP mirror tools carry exact window identity and minimize arming to the driver", async () => {
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  class Driver extends NativeProcessDriver {
    override async daemonCommand(cmd: string, args: Record<string, unknown> = {}) {
      calls.push({ cmd, args });
      return { data: { window_id: args.window_id, sessions: [] }, images: [] };
    }
  }
  const driver = new Driver(() => undefined);
  const server = createComputerUseMcpServer(driver, { run: async (_name, _args, operation) => await operation() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "mirror-test", version: "1" });
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const { tools } = await client.listTools();
    for (const name of ["pip_open", "pip_close", "pip_list"]) assert.ok(tools.some(tool => tool.name === name), name);
    await client.callTool({ name: "pip_open", arguments: { window_id: 42, pid: 12, on_minimize: true } });
    await client.callTool({ name: "pip_list", arguments: {} });
    await client.callTool({ name: "pip_close", arguments: { window_id: 42 } });
    assert.deepEqual(calls, [
      { cmd: "pip_open", args: { window_id: 42, pid: 12, on_minimize: true } },
      { cmd: "pip_list", args: {} },
      { cmd: "pip_close", args: { window_id: 42 } }
    ]);
  } finally { await client.close(); await server.close(); await driver.dispose(); }
});
