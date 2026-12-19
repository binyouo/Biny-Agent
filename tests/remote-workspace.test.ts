import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { mobileWorkspace } from "../src/desktop/electron/main/mobileWorkspace.js";
import { browserCommand, terminalCommand } from "../src/remote/workspace.js";
import { createRemoteScreenSession } from "../src/remote/screen.js";
import { remoteRequestSchema } from "../src/remote/api.js";

function fixture(approve: (kind: "browser" | "terminal") => Promise<boolean>) {
  const id = randomUUID();
  const output = { terminalId: id, sequence: 1, replay: "first" };
  const writes: string[] = [];
  const releases: string[] = [];
  const peer = mobileWorkspace("project", "/work/demo", "session", {
    mobileBrowser: async () => ({}),
    releaseMobileBrowser: project => { releases.push(project); }
  }, {
    list: project => project === "project" ? [{ terminalId: id, slotId: "default" }] : [],
    create: async () => ({ ...output }),
    read: () => ({ ...output }),
    write: (_id, data) => { writes.push(data); },
    dispose: () => assert.fail("must not stop the shell on disconnect"),
    resize: () => {}
  }, approve);
  return { id, peer, output, releases, writes };
}

test("terminal grants do not cover the browser, and output retries reset instead of duplicating writes", async () => {
  const prompts: string[] = [];
  const { id, peer, output, writes, releases } = fixture(async kind => { prompts.push(kind); return kind === "terminal"; });
  const read = async (sequence?: number) => await peer.terminal({ type: "read", terminalId: id, sequence }) as { data: string; reset: boolean };
  assert.equal((await read()).reset, true);
  output.sequence++;
  output.replay += "中文";
  const delta = await read(1);
  assert.equal(delta.reset, false);
  assert.equal(Buffer.from(delta.data, "base64").toString(), "中文");
  assert.equal((await read(1)).reset, true);
  output.replay = "rolling";
  assert.equal((await read(2)).reset, true);
  await peer.terminal({ type: "write", terminalId: id, data: "ok" });
  await assert.rejects(peer.terminal({ type: "write", terminalId: randomUUID(), data: "elsewhere" }), /不属于/);
  await assert.rejects(peer.browser({ type: "view" }), /未允许/);
  assert.deepEqual(prompts, ["terminal", "browser"]);
  peer.close();
  await assert.rejects(peer.terminal({ type: "write", terminalId: id, data: "late" }), /切换/);
  assert.deepEqual(writes, ["ok"]);
  assert.deepEqual(releases, ["project"]);
});

test("late approval after switching the conversation never sends input", async () => {
  const result = Promise.withResolvers<boolean>();
  const asked = Promise.withResolvers<void>();
  const { id, peer, writes } = fixture(async () => { asked.resolve(); return await result.promise; });
  const pending = peer.terminal({ type: "write", terminalId: id, data: "late" });
  await asked.promise;
  peer.close();
  result.resolve(true);
  await assert.rejects(pending, /切换/);
  assert.deepEqual(writes, []);
});

test("mobile browser and terminal commands are bounded and do not accept arbitrary input methods", () => {
  const tabId = randomUUID();
  assert.ok(browserCommand.safeParse({ type: "navigate", tabId, url: "http://localhost:8080/" }).success);
  assert.ok(!browserCommand.safeParse({ type: "navigate", tabId, url: "file:///tmp/secret" }).success);
  assert.ok(!browserCommand.safeParse({ type: "click", tabId, x: 2, y: 0 }).success);
  assert.ok(!browserCommand.safeParse({ type: "evaluate", tabId, text: "1" }).success);
  assert.ok(!terminalCommand.safeParse({ type: "create", cols: 0, rows: 3000 }).success);
  assert.ok(!terminalCommand.safeParse({ type: "write", terminalId: tabId, data: "a".repeat(16385) }).success);
  assert.ok(!remoteRequestSchema.safeParse({ id: randomUUID(), method: "memory.clear" }).success);
});

test("only a window owned by this project and session can stream, including while capture is pending", async () => {
  const owner = { sessionId: "s", projectId: "p" };
  let window = { ...owner, label: "Fixture" };
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const events: unknown[] = [];
  const screen = createRemoteScreenSession({
    agentWindow: () => window,
    capture: async () => {
      started.resolve();
      await finish.promise;
      return { image: { mimeType: "image/jpeg", dataBase64: "/9j/2Q==" }, label: "Fixture", width: 1, height: 1 };
    },
    status: async () => ({ stopEpoch: 0, localActive: false }),
    requestControl: async () => ({ allowed: false, always: false }),
    input: async () => {},
    indicator: async () => ({ stopEpoch: 0 })
  }, { name: "Phone", controlAlwaysAllowed: () => false, rememberControl() {} }, event => events.push(event));
  try {
    const start = (expected: typeof owner) => screen.start("agent", "hd", undefined, undefined, expected);
    await assert.rejects(start({ ...owner, projectId: "other" }), /当前对话/);
    await assert.rejects(start({ ...owner, sessionId: "other" }), /当前对话/);
    await start(owner);
    await started.promise;
    window = { ...window, sessionId: "another" };
    finish.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(screen.target, undefined);
    assert.ok(!events.some(event => (event as { t: string }).t === "screen"));
  } finally { await screen.close(); }
});
