import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { WebSocket } from "ws";
import { BrowserRelay } from "../src/browser/BrowserRelay.js";
import { requestBrowserRelay } from "../src/browser/relayClient.js";
import { connectExtension, extensionOrigin, until, withRelay, type Call } from "./helpers/fakeExtension.js";

const page = (text = "Page", tabId = 7) => ({ ok: true, text, tabId, url: "https://example.com/", title: "Page" });

test("only the extension with the current token gets in, and the credentials file is private", async () => withRelay(async (relay, file) => {
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const port = new URL(relay.pairingUrl()).port;
  const token = new URL(relay.pairingUrl()).searchParams.get("token")!;
  assert.equal((await fetch(`http://127.0.0.1:${port}/command`, { method: "POST", body: "{}" })).status, 403);
  const fromPage = await fetch(`http://127.0.0.1:${port}/command`, { method: "POST", headers: { authorization: `Bearer ${token}`, origin: "https://example.com" }, body: JSON.stringify({ method: "status", args: {} }) });
  assert.equal(fromPage.status, 403, "a web page is refused even with the token");
  for (const [url, origin] of [[relay.pairingUrl(), "https://example.com"], [relay.pairingUrl().replace(token, "b".repeat(64)), extensionOrigin]]) {
    const [failure] = await once(new WebSocket(url!, { origin }), "error");
    assert.match(String(failure), /403/);
  }
  const old = relay.pairingUrl();
  await relay.connect(true);
  assert.notEqual(relay.pairingUrl(), old);
  const [failure] = await once(new WebSocket(old, { origin: extensionOrigin }), "error");
  assert.match(String(failure), /403/);
}));

test("status says why no browser is there, and errors tell the user what to do", async () => withRelay(async (relay, file) => {
  assert.deepEqual(await requestBrowserRelay("status", {}, { file }), { running: true, connected: false, browsers: [], state: "not_installed" });
  await assert.rejects(requestBrowserRelay("tabs", {}, { file }), /EXTENSION_NOT_INSTALLED/);

  relay.extensionVersion = "2.0.0 (0123abcd)";
  const old = await connectExtension(relay, undefined, { version: 2 });
  assert.deepEqual(old.ready, { type: "ready", extensionVersion: "2.0.0 (0123abcd)" }, "an old extension learns there is a newer one, so it can reload itself");
  assert.equal(relay.status().state, "outdated");
  await assert.rejects(relay.request("read", {}), /EXTENSION_OUTDATED/);
  assert.equal(old.calls.length, 0);
  old.socket.terminate();
  await until(() => relay.status().state !== "outdated");

  const fake = await connectExtension(relay);
  assert.equal(relay.status().state, "ready");
  fake.socket.terminate();
  await until(() => relay.status().state === "away");
  await assert.rejects(relay.request("read", {}), /EXTENSION_AWAY/);

  await relay.disconnect();
  assert.equal(relay.status().state, "off");
  await assert.rejects(relay.request("read", {}), /已被用户断开/);
}));

test("credentials reach the extension folder when they change, and leave it once the user disconnects", async () => {
  const written: Array<{ port: number; token: string } | undefined> = [];
  await withRelay(async (relay, file) => {
    const token = () => new URL(relay.pairingUrl()).searchParams.get("token");
    assert.equal(written.at(-1)?.token, token());
    await relay.connect(true);
    assert.equal(written.at(-1)?.token, token());
    await relay.disconnect();
    assert.equal(written.at(-1), undefined);
    const again = new BrowserRelay(file, { onCredentials: async (value) => { written.push(value); } });
    await relay.close();
    try {
      await again.start();
      assert.equal(again.status().state, "off", "a restart does not undo the user's choice");
      assert.equal(written.at(-1), undefined);
      await again.connect();
      assert.ok(written.at(-1));
    } finally { await again.close(); }
  }, { onCredentials: async (value) => { written.push(value); } });
});

test("another port is used when the saved one is taken", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-relay-port-"));
  const file = path.join(root, "relay.json");
  const other = createServer();
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const taken = (other.address() as { port: number }).port;
  await writeFile(file, JSON.stringify({ port: taken, token: "c".repeat(64), seen: true }));
  const relay = new BrowserRelay(file);
  try {
    await relay.start();
    assert.notEqual(new URL(relay.pairingUrl()).port, String(taken));
    assert.equal((JSON.parse(await readFile(file, "utf8")) as { token: string }).token, "c".repeat(64));
  } finally { await relay.close(); other.close(); await rm(root, { recursive: true, force: true }); }
});

test("a browser keeps its ID when it reconnects, and an operation started in between waits for it", async () => withRelay(async (relay) => {
  const first = await connectExtension(relay);
  first.socket.terminate();
  await until(() => !relay.status().connected);
  const reading = relay.request("read", { browserId: first.instance, tabId: 7 });
  await connectExtension(relay, () => page("Back"), { instance: first.instance });
  assert.equal((await reading as { text: string }).text, "Back");
  const again = await connectExtension(relay, () => page("Newest"), { instance: first.instance });
  assert.deepEqual(relay.status().browsers.map((item) => item.browserId), [first.instance], "the new connection replaces the old one");
  assert.equal((await relay.request("read", {}) as { text: string }).text, "Newest");
  assert.equal(again.calls.length, 1);
}, { returnMs: 2000 }));

test("several browsers: identical tab numbers are never guessed, and a session stays with its browser", async () => withRelay(async (relay) => {
  const a = await connectExtension(relay, () => page("A"));
  const b = await connectExtension(relay, () => page("B"));
  await assert.rejects(relay.request("read", { tabId: 7 }, undefined, "chat"), /browserId/);
  assert.equal((await relay.request("read", { browserId: a.instance, tabId: 7 }, undefined, "chat") as { text: string }).text, "A");
  assert.equal((await relay.request("read", {}, undefined, "chat") as { text: string }).text, "A");
  assert.equal((await relay.request("read", { browserId: b.instance, tabId: 7 }, undefined, "other") as { text: string }).text, "B");
  await assert.rejects(relay.request("read", { browserId: randomUUID() }), /没有连接/);
}));

test("operations run side by side, and cancelling one leaves the others and the connection alone", async () => withRelay(async (relay) => {
  const waiting = new Map<string, Call>();
  const fake = await connectExtension(relay, (call) => { waiting.set(call.params.session!, call); return undefined; });
  const controller = new AbortController();
  const slow = assert.rejects(relay.request("click", { ref: "e1" }, controller.signal, "slow"), { code: "unknown" });
  const other = relay.request("read", {}, undefined, "other");
  await until(() => waiting.size === 2);
  controller.abort();
  await slow;
  await until(() => fake.cancelled.length === 1);
  assert.equal(fake.cancelled[0], waiting.get("slow")!.id);
  fake.socket.send(JSON.stringify({ id: waiting.get("other")!.id, ok: true, result: page("Still here") }));
  assert.equal((await other as { text: string }).text, "Still here");
  assert.equal(relay.status().connected, true);
}));

test("an extension that never answers is given up: a read is unavailable, an action is unknown", async () => withRelay(async (relay) => {
  const fake = await connectExtension(relay);
  await assert.rejects(relay.request("read", {}), { code: "unavailable" });
  await assert.rejects(relay.request("click", { ref: "e1" }), { code: "unknown" });
  await until(() => fake.cancelled.length === 2);
}, { timeoutMs: 100 }));

test("an action whose answer was lost or makes no sense is unknown and never sent again", async () => withRelay(async (relay, file) => {
  for (const method of ["click", "evaluate"] as const) {
    const lost = await connectExtension(relay, (_call, socket) => { socket.terminate(); return undefined; });
    await assert.rejects(requestBrowserRelay(method, method === "click" ? { ref: "e1" } : { code: "document.title = 'x'" }, { file }), { code: "unknown" });
    const back = await connectExtension(relay, () => ({ malformed: true }), { instance: lost.instance });
    assert.equal(lost.calls.length, 1);
    assert.equal(back.calls.length, 0);
    await assert.rejects(relay.request("click", { ref: "e1" }), { code: "unknown" });
    back.socket.terminate();
    await until(() => !relay.status().connected);
  }
}));

test("a refusal from the page is an ordinary failure with its explanation; an unsure one is unknown", async () => withRelay(async (relay, file) => {
  let answer: unknown = { ok: false, code: "STALE_REF", text: "STALE_REF: read the page again" };
  await connectExtension(relay, () => answer);
  await assert.rejects(requestBrowserRelay("click", { ref: "e1" }, { file }), { code: "invalid", message: "STALE_REF: read the page again" });
  answer = { ok: false, code: "OUTCOME_UNKNOWN", text: "stopped halfway" };
  await assert.rejects(requestBrowserRelay("click", { ref: "e1" }, { file }), { code: "unknown" });
}));

test("operations become the extension's own actions, with the session they belong to", async () => withRelay(async (relay) => {
  const fake = await connectExtension(relay, () => page());
  const sent = async (method: Parameters<BrowserRelay["request"]>[0], args: object) => {
    await relay.request(method, args, undefined, "chat");
    const { session, tool, args: given } = fake.calls.at(-1)!.params;
    assert.equal(session, "chat");
    return [tool, given];
  };
  assert.deepEqual(await sent("open", { url: "https://example.com/" }), ["tabs", { action: "new", url: "https://example.com/" }]);
  assert.deepEqual(await sent("select", { tabId: 3 }), ["tabs", { action: "select", tab: 3 }]);
  assert.deepEqual(await sent("read", { interactive: true }), ["snapshot", { interactive: true, maxChars: 40_000 }]);
  assert.deepEqual(await sent("read", { mode: "text" }), ["text", { maxChars: 40_000 }]);
  assert.deepEqual(await sent("back", { tabId: 3 }), ["navigate", { tab: 3, go: "back" }]);
  assert.deepEqual(await sent("fill", { ref: "e1", value: "hi", submit: true }), ["type", { ref: "e1", text: "hi", clear: true, submit: true }]);
  assert.deepEqual(await sent("fill", { ref: "e1", value: "hi", append: true }), ["type", { ref: "e1", text: "hi", clear: false }]);
  assert.deepEqual(await sent("choose", { ref: "e1", values: ["Blue"] }), ["select", { ref: "e1", values: ["Blue"] }]);
  assert.deepEqual(await sent("wait", { selector: "#done", timeoutSeconds: 5 }), ["wait", { selector: "#done", timeoutSeconds: 5, timeout: 5 }]);
}));

test("tabs keep their owner; addresses with a password in them are left out", async () => withRelay(async (relay, file) => {
  const tab = { id: 7, windowId: 2, url: "https://example.com/", title: "Existing", active: true, owner: "user" };
  const fake = await connectExtension(relay, () => [tab, { ...tab, id: 8, url: "https://me:secret@example.com/" }]);
  assert.deepEqual(await requestBrowserRelay("tabs", {}, { file }), { browsers: [{ browserId: fake.instance, browserName: "Chrome test", tabs: [tab] }] });
}));

test("only completed actions tell the preview which tab they were in, and a failing preview changes nothing", async () => withRelay(async (relay) => {
  const fake = await connectExtension(relay, ({ params }) => params.tool === "screenshot" ? { ...page(), mimeType: "image/png", data: "iVBORw0KGgo=" } : page("Done", 11));
  const activity: unknown[] = [];
  relay.attachActivity((target) => { activity.push(target); throw new Error("preview unavailable"); });
  await relay.request("read", {});
  await relay.request("screenshot", {});
  await relay.request("wait", { seconds: 1 });
  assert.deepEqual(activity, []);
  assert.deepEqual(await relay.request("open", { url: "https://example.org/" }, undefined, "chat"), { browserId: fake.instance, browserName: "Chrome test", tabId: 11, text: "Done" });
  assert.deepEqual(activity, [{ browserId: fake.instance, tabId: 11, sessionId: "chat", browserName: "Chrome test" }]);
  await relay.request("close", {});
  assert.equal(activity.length, 1, "a closed tab has nothing to preview");
}));

test("file tools save binary output, refuse overwrite and deny uploads before dispatch", async () => withRelay(async (relay, file) => {
  const { createBrowserRelayTools } = await import("../src/tools/browserRelay.js");
  const root = path.dirname(file);
  let picture = "iVBORw0KGgo=";
  const fake = await connectExtension(relay, ({ params }) => params.tool === "upload" ? page("Uploaded") : { ...page(), mimeType: "image/png", data: picture });
  const tools = createBrowserRelayTools(file, { workspaceRoot: root, ignore: [] });
  const run = async (name: string, args: object, context: { deniedPaths?: string[]; onImage?: (image: { data: string }) => boolean } = {}) => {
    const tool = tools.find((item) => item.name === name)!;
    const execution = await tool.resolveExecution(tool.schema.parse(args));
    assert.ok(!("isError" in execution));
    return await execution.execute({ toolCallId: "file", operationId: "file", ...context }) as Record<string, unknown>;
  };
  await run("ChromeRelayScreenshot", { path: "screen.png" });
  assert.equal((await readFile(path.join(root, "screen.png"))).toString("hex"), "89504e470d0a1a0a");
  await assert.rejects(run("ChromeRelayScreenshot", { path: "screen.png" }), /changed|exist/i);
  await writeFile(path.join(root, "private.txt"), "secret");
  const before = fake.calls.length;
  await assert.rejects(run("ChromeRelayUpload", { ref: "e1", paths: ["private.txt"] }, { deniedPaths: ["private.txt"] }), /禁止/);
  await assert.rejects(run("ChromeRelayUpload", { ref: "e1", paths: ["../outside"] }), /escapes/);
  await assert.rejects(run("ChromeRelayScreenshot", {}), /保存路径/, "a picture nobody can see is not taken");
  assert.equal(fake.calls.length, before);
  await writeFile(path.join(root, "document.txt"), "public");
  await run("ChromeRelayUpload", { ref: "e1", paths: ["document.txt"] });
  assert.equal((fake.calls.at(-1)!.params.args!.files as Array<{ data: string }>)[0]!.data, Buffer.from("public").toString("base64"));
  picture = (await sharp({ create: { width: 20, height: 10, channels: 3, background: "#123456" } }).png().toBuffer()).toString("base64");
  let seen: string | undefined;
  const result = await run("ChromeRelayScreenshot", {}, { onImage: (image) => { seen = image.data; return true; } });
  assert.equal(result.imageReturned, true);
  assert.equal((await sharp(Buffer.from(seen!, "base64")).metadata()).width, 20);
}));

test("public tool execution persists results, unknown outcomes and permission denial", async () => withRelay(async (relay, file) => {
  const { ToolExecutionCoordinator } = await import("../src/agent/toolExecutionCoordinator.js");
  const { defaultConfig } = await import("../src/config/schema.js");
  const { PermissionManager } = await import("../src/permission/PermissionManager.js");
  const { SessionRecorder } = await import("../src/session/recorder.js");
  const { ensureAgentDirs } = await import("../src/session/store.js");
  const { readSessionEvents } = await import("../src/session/events.js");
  const { ToolRegistry } = await import("../src/tools/registry.js");
  const { createBrowserRelayTools } = await import("../src/tools/browserRelay.js");
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-relay-runtime-"));
  let recorder: InstanceType<typeof SessionRecorder> | undefined;
  try {
    await ensureAgentDirs(root);
    recorder = new SessionRecorder(root);
    const config = structuredClone(defaultConfig);
    config.permission.mode = "full-access";
    const registry = new ToolRegistry();
    for (const tool of createBrowserRelayTools(file)) registry.register(tool);
    const coordinator = new ToolExecutionCoordinator({ workspaceRoot: root, config, recorder, toolRegistry: registry }, new PermissionManager(config.permission), () => undefined);
    const fake = await connectExtension(relay, ({ method }, socket) => { if (method === "tabs.list") return []; socket.terminate(); return undefined; });
    await coordinator.createAgentTools().find((tool) => tool.name === "ChromeRelayListTabs")!.execute("list", {});
    await coordinator.createAgentTools().find((tool) => tool.name === "ChromeRelayClick")!.execute("click", { tabId: 1, ref: "e1", element: "Save" });
    await coordinator.waitForIdle();
    await recorder.flush();
    const events = await readSessionEvents(recorder.filePath);
    assert.ok(events.some((event) => event.type === "tool_call" && event.toolCallId === "list"));
    assert.ok(events.some((event) => event.type === "tool_result" && event.toolCallId === "list" && event.executionStatus === "succeeded"));
    assert.ok(events.some((event) => event.type === "tool_result" && event.toolCallId === "click" && event.executionStatus === "unknown"));
    config.permission.mode = "read-only";
    const denied = new ToolExecutionCoordinator({ workspaceRoot: root, config, recorder, toolRegistry: registry }, new PermissionManager(config.permission), () => undefined);
    await denied.createAgentTools().find((tool) => tool.name === "ChromeRelayClick")!.execute("denied", { tabId: 1, ref: "e1", element: "Save" });
    await denied.waitForIdle(); await recorder.flush();
    assert.equal(fake.calls.length, 2);
    assert.ok((await readSessionEvents(recorder.filePath)).some((event) => event.type === "tool_result" && event.toolCallId === "denied" && event.executionStatus === "failed"));
  } finally { await recorder?.close(); await rm(root, { recursive: true, force: true }); }
}));
