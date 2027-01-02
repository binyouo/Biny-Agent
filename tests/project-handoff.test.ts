/** 个人助手主对话把项目里的活转给那个项目：认项目、桌面端没开也能送到、只送一次、没送到时说清楚。 */
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore } from "../src/config/store.js";
import { buildTimelineRows } from "../src/desktop/bridge/timelineRows.js";
import { BridgeSessionView } from "../src/desktop/bridge/sessionView.js";
import type { DesktopSessionDocument } from "../src/desktop/protocol.js";
import { personalStateDir } from "../src/runtime/personalMain.js";
import {
  handOffToProject, listHandoffProjects, matchHandoffProject, projectHandoffRules, takeProjectHandoffs, writeHandoffProjects, type HandoffProject
} from "../src/runtime/projectHandoff.js";
import { readProjectMainPointer } from "../src/runtime/projectMain.js";
import { runtimeIsBusy } from "../src/runtime/agentEvents.js";
import { connectRuntimeHost } from "../src/runtime/host/connection.js";
import { currentHostAppPath, isProcessAlive, readRegistration, runtimeHostPaths } from "../src/runtime/host/lifecycle.js";
import { readSessionEvents, type SessionEvent } from "../src/session/events.js";
import { sessionFilePath } from "../src/session/store.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

const project = (id: string, name: string, root = `/code/${id}`): HandoffProject => ({ id, name, path: root, dataRoot: `/nowhere/${id}` });

test("a project is found by its name, folder or path; anything unclear names the choices", () => {
  const projects = [project("p1", "账本 App"), project("p2", "Biny-Agent"), project("p3", "同名", "/a/same"), project("p4", "同名", "/b/same")];
  assert.equal(matchHandoffProject(projects, " 账本 App ").id, "p1");
  assert.equal(matchHandoffProject(projects, "biny-agent").id, "p2");
  assert.equal(matchHandoffProject(projects, "/b/same").id, "p4");
  assert.throws(() => matchHandoffProject(projects, "同名"), /\/a\/same, \/b\/same/u);
  assert.throws(() => matchHandoffProject(projects, "没有的"), /账本 App, Biny-Agent/u);
  assert.throws(() => matchHandoffProject([], "x"), /no projects/u);
});

test("without any listed project the personal conversation is not told to hand work over", async () => {
  await removeTestRoot(personalStateDir(), { recursive: true, force: true });
  assert.equal(await projectHandoffRules(), undefined);
  await writeHandoffProjects([]);
  assert.equal(await projectHandoffRules(), undefined);
});

test("handing over starts the project's own background service, and the desktop can still talk to it while it works", { timeout: 120_000 }, async (t) => {
  await removeTestRoot(personalStateDir(), { recursive: true, force: true });
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-handoff-")));
  const seen: string[] = [];
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const provider = createServer((request, response) => { void (async () => {
    let source = "";
    for await (const chunk of request) source += String(chunk);
    const body = JSON.parse(source) as { messages: unknown[]; tools?: unknown[] };
    if (body.tools?.length) {
      seen.push(JSON.stringify(body));
      if (seen.length === 1) await held;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([{ choices: [{ index: 0, delta: { content: body.tools?.length ? "收到。" : JSON.stringify({ tools: [], skillIds: [] }) }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]"]
      .map((part) => `data: ${typeof part === "string" ? part : JSON.stringify(part)}\n\n`).join(""));
  })().catch((error: unknown) => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address();
  assert.ok(address && typeof address !== "string");
  const configDir = path.join(root, "config");
  await createFileConfigStore(root, { globalDir: configDir }).save({
    ...structuredClone(defaultConfig), defaultModel: "local-test",
    providers: { local: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${String(address.port)}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { "local-test": { provider: "local", model: "local-test", contextWindow: 128000, capabilities: { tools: true, vision: true, reasoning: false, streaming: true } } },
    thinking: { ...defaultConfig.thinking, enabled: false },
    chat: { ...defaultConfig.chat, defaultToolSelection: "all", defaultSkillSelection: "none" },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } },
    heartbeat: { ...defaultConfig.heartbeat, enabled: false }
  });
  t.after(async () => {
    release();
    const pid = (await readRegistration(runtimeHostPaths(root)))?.pid;
    if (pid) process.kill(pid, "SIGTERM");
    for (let index = 0; pid && index < 200 && isProcessAlive(pid); index += 1) await delay(50);
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    await removeTestRoot(root, { recursive: true, force: true });
  });
  await writeHandoffProjects([{ id: "p1", name: "账本 App", path: root, dataRoot: root }]);
  assert.equal(await connectRuntimeHost(root, { configDir }), undefined, "nothing runs for this project yet");

  // 两张单同时到：只建一个项目对话，也只启动一个后台。
  const handed = await Promise.all([handOffToProject("账本 App", "加一个按月汇总", { configDir }), handOffToProject("p1", "修一下登录", { configDir })]);
  const sessionId = await readProjectMainPointer(root);
  assert.deepEqual(handed.map((result) => result.sessionId), [sessionId, sessionId]);
  assert.deepEqual(await takeProjectHandoffs(), ["p1"]);
  assert.deepEqual(await takeProjectHandoffs(), [], "the desktop is told once");

  // 转来的那一轮还在跑，桌面端照样能接着说。
  const desktop = await connectRuntimeHost(root, { configDir, surface: "desktop", clientId: "desktop-test" });
  assert.ok(desktop);
  t.after(async () => { await desktop.close(); });
  await desktop.waitForReady();
  const { snapshot } = await desktop.ensureSession({ sessionId, writeIntent: true });
  assert.ok(runtimeIsBusy(snapshot));
  assert.equal(snapshot.queuedMessages?.length, 1, "the second one waits its turn");
  assert.equal((await desktop.queueRunMessageForSession(sessionId, "再加个图表", "queue")).accepted, true);
  release();
  const said = async (): Promise<string[]> => (await readSessionEvents(sessionFilePath(root, sessionId!))).flatMap((event) => event.type === "user_message" && !event.auditOnly ? [event.content] : []);
  for (let index = 0; index < 400 && !(await said()).join().includes("再加个图表"); index += 1) await delay(50);
  const text = (await said()).join("\n");
  for (const wanted of ["加一个按月汇总", "修一下登录", "再加个图表"]) assert.equal(text.split(wanted).length, 2, `${wanted} arrives exactly once`);
  assert.match(seen[0] ?? "", /ProjectWork/u, "the turn runs with the project conversation's own tools");
});

test("a project whose folder is gone, or whose service cannot start, says nothing was sent", async (t) => {
  await removeTestRoot(personalStateDir(), { recursive: true, force: true });
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-handoff-fail-")));
  t.after(async () => { await removeTestRoot(root, { recursive: true, force: true }); });
  await writeHandoffProjects([project("p1", "拔掉的盘"), { id: "p2", name: "坏的", path: root, dataRoot: root }]);
  assert.equal((await listHandoffProjects()).length, 2);
  await assert.rejects(handOffToProject("拔掉的盘", "x"), /folder is not available.*Nothing was sent/u);
  const entry = process.env.BINY_RUNTIME_HOST_ENTRY;
  process.env.BINY_RUNTIME_HOST_ENTRY = path.join(root, "missing.js");
  t.after(() => { if (entry === undefined) delete process.env.BINY_RUNTIME_HOST_ENTRY; else process.env.BINY_RUNTIME_HOST_ENTRY = entry; });
  await assert.rejects(handOffToProject("坏的", "x"), /could not be started\. Nothing was sent/u);
  assert.equal(await readProjectMainPointer(root), undefined);
  assert.deepEqual(await takeProjectHandoffs(), []);
});

test("another project's service is started the same way as the current one", () => {
  assert.equal(currentHostAppPath(undefined, ["/app/node", "/app/shared", "--biny-runtime-host", "--workspace-root", "/x"]), "/app/shared");
  assert.equal(currentHostAppPath(undefined, ["/usr/bin/node", "/cli/hostProcess.js", "--workspace-root", "/x"]), undefined);
});

test("the personal conversation keeps one entry to the project, and a failed hand-off is an ordinary step", () => {
  const events = [
    { type: "user_message", content: "账本加汇总", messageId: "u1" },
    { type: "tool_call", tool: "ProjectHandoff", toolCallId: "t1", args: { project: "账本 App", message: "加汇总" } },
    { type: "tool_result", tool: "ProjectHandoff", toolCallId: "t1", result: { projectId: "p1", projectName: "账本 App", sessionId: "s" } },
    { type: "tool_call", tool: "ProjectHandoff", toolCallId: "t2", args: { project: "没有", message: "x" } },
    { type: "tool_error", tool: "ProjectHandoff", toolCallId: "t2", error: "No project matches" },
    { type: "assistant_message", content: "交过去了。", messageId: "a1" }
  ] as SessionEvent[];
  const view = new BridgeSessionView("p0", "s1", 1, false);
  view.completeLoad({ session: { id: "s1" }, events, liveEvents: [] } as unknown as DesktopSessionDocument);
  const rows = buildTimelineRows(view.turnsOf(), new WeakMap(), { sessionId: "s1", readOnly: false });
  assert.deepEqual(rows.flatMap((row) => row.kind === "project" ? [row.project] : []), [{ projectId: "p1", name: "账本 App" }]);
  assert.equal(rows.filter((row) => row.kind === "activity").length, 1);
});
