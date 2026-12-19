import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { defaultConfig } from "../src/config/schema.js";
import { saveConfigFile } from "../src/config/loader.js";
import { spawnRuntimeHost, terminateSpawnedHost } from "../src/runtime/RuntimeHost.js";
import { readSessionEvents } from "../src/session/events.js";
import { createSessionFile, ensureAgentDirs, sessionFilePath } from "../src/session/store.js";
import { readSessionMessages } from "../src/session/inspection.js";
import type { RemoteView } from "../src/remote/api.js";
import { routingToken } from "../src/remote/crypto.js";
import { phoneHandshake } from "./helpers/remotePhone.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

async function until(condition: () => boolean | Promise<boolean>, message: () => string = () => "Expected state was not observed"): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!await condition()) {
    assert.ok(Date.now() < deadline, message());
    await new Promise<void>(resolve => setTimeout(resolve, 10));
  }
}

test("native pairing uses the built CLI, shared Host, permission and persisted session through encrypted sockets", { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-remote-e2e-")));
  const previous = process.env.BINY_AGENT_DIR;
  const agentDir = path.join(root, "agent");
  process.env.BINY_AGENT_DIR = agentDir;
  const cleanups: Array<() => void | Promise<void>> = [];
  const cleanup = (work: () => void | Promise<void>): void => { cleanups.push(work); };
  t.after(async () => {
    const failures: unknown[] = [];
    for (const work of cleanups.reverse()) { try { await work(); } catch (error) { failures.push(error); } }
    try { await removeTestRoot(root, { recursive: true, force: true }); }
    finally { if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous; }
    if (failures.length) throw new AggregateError(failures, "Remote test resources did not stop cleanly.");
  });
  let agentRequests = 0;
  let held: ServerResponse | undefined;
  const provider = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += String(chunk);
    const body = JSON.parse(raw);
    const latestUser = (body.messages as Array<{ role: string; content: unknown }>).filter(message => message.role === "user" && !/<biny_(?:runtime|date)_context/u.test(JSON.stringify(message.content))).at(-1);
    if (Array.isArray(body.tools) && JSON.stringify(latestUser?.content ?? "").includes("cancel-probe")) {
      held = response;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Waiting for cancellation" }, finish_reason: null }] })}\n\n`);
      return;
    }
    const parts = [];
    if (Array.isArray(body.tools) && body.tools.length && ++agentRequests === 1) {
      parts.push({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "phone-write", type: "function", function: { name: "Write", arguments: JSON.stringify({ path: "phone-result.txt", content: "written from phone\n" }) } }] }, finish_reason: null }] });
      parts.push({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
    } else {
      parts.push({ choices: [{ index: 0, delta: { content: Array.isArray(body.tools) ? "Phone request completed" : "[]" }, finish_reason: null }] });
      parts.push({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([...parts.map(part => `data: ${JSON.stringify(part)}\n\n`), "data: [DONE]\n\n"].join(""));
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  cleanup(async () => { provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); });
  const providerAddress = provider.address();
  assert.ok(providerAddress && typeof providerAddress !== "string");
  const config = structuredClone(defaultConfig);
  config.defaultModel = "local-test";
  config.providers = { local: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${providerAddress.port}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } };
  config.models = { "local-test": { provider: "local", model: "local-test", contextWindow: 128000, capabilities: { tools: true, reasoning: false, streaming: true } } };
  config.permission.mode = "ask";
  config.context.memory.enabled = false;
  config.context.memory.useMemories = false;
  config.context.memory.generateMemories = false;
  config.context.identity.enabled = false;
  config.heartbeat.enabled = false;
  config.activity.enabled = false;
  config.checkpoints.enabled = false;
  config.thinking.enabled = false;
  config.chat.defaultToolSelection = "all";
  config.chat.defaultSkillSelection = "none";
  config.chat.skillExtraction.enabled = false;
  config.extensions.mcp = {};
  config.extensions.plugins = [];
  config.extensions.globalPlugins = [];
  await saveConfigFile(agentDir, config);
  await ensureAgentDirs(root);
  const history = Array.from({ length: 24 }, (_, index) => ({ type: index % 2 ? "assistant_message" : "user_message", content: `history-${index}`, time: "2026-11-02T00:00:00.000Z" }));
  await createSessionFile(root, "phone-history", Buffer.from(history.map(event => JSON.stringify(event)).join("\n") + "\n"));
  const latest = await readSessionMessages(root, "phone-history", { offset: 0, limit: 20, fromEnd: true });
  assert.equal(latest.offset, 4);
  assert.equal(latest.messages[0]?.content, "history-4");
  assert.equal(latest.messages.at(-1)?.content, "history-23");
  assert.equal(latest.nextOffset, null);
  const host = await spawnRuntimeHost(root, { workspaceRoot: root, surface: "cli", keepAlive: true });
  cleanup(async () => { try { await host.client.close(); } finally { await terminateSpawnedHost(host.process, 1000); } });
  await host.client.waitForReady();

  const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(relay, "listening");
  cleanup(async () => { for (const socket of relay.clients) socket.terminate(); await new Promise<void>(resolve => relay.close(() => resolve())); });
  const relayAddress = relay.address();
  assert.ok(relayAddress && typeof relayAddress !== "string");
  const relayUrl = `http://127.0.0.1:${relayAddress.port}`;
  let agent: WebSocket | undefined;
  let tokenHash = "";
  const phones = new Map<string, WebSocket>();
  const wire: string[] = [];
  let nextPhone = 0;
  relay.on("connection", (socket, request) => {
    const url = new URL(request.url!, relayUrl);
    if (url.pathname === "/agent") {
      agent = socket;
      socket.on("message", data => {
        const raw = data.toString();
        wire.push(raw);
        const frame = JSON.parse(raw);
        if (frame.t === "register") { tokenHash = frame.tokenHash; socket.send(JSON.stringify({ t: "registered", proto: 1 })); }
        else if (frame.t === "wmsg") phones.get(frame.id)?.send(typeof frame.b === "string" ? Buffer.from(frame.b, "base64") : frame.s);
        else if (frame.t === "wclose") phones.get(frame.id)?.close(frame.code, frame.reason);
      });
    } else {
      const [, , token] = url.pathname.split("/");
      assert.equal(createHash("sha256").update(token!).digest("hex"), tokenHash);
      const id = `phone-${++nextPhone}`;
      phones.set(id, socket);
      agent!.send(JSON.stringify({ t: "wopen", id, path: "/__biny_e2e__" }));
      socket.on("message", (data, binary) => {
        const bytes = data as Buffer;
        wire.push(binary ? bytes.toString("latin1") : bytes.toString());
        agent!.send(JSON.stringify(binary ? { t: "wmsg", id, b: bytes.toString("base64") } : { t: "wmsg", id, s: bytes.toString() }));
      });
      socket.on("close", () => { phones.delete(id); if (agent?.readyState === WebSocket.OPEN) agent.send(JSON.stringify({ t: "wclose", id })); });
    }
  });
  const cli = path.resolve("dist/cli/index.js");
  const remote = spawn(process.execPath, [cli, "remote", "run", "--relay", relayUrl, "--json"], { cwd: root, env: { ...process.env, BINY_RELAY_REGISTRATION_KEY: "remote-test-registration-key" }, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  remote.stdout.on("data", chunk => { stdout += String(chunk); });
  remote.stderr.on("data", chunk => { stderr += String(chunk); });
  cleanup(async () => { await terminateSpawnedHost(remote, 1000); });
  await until(() => stdout.includes("\n"), () => `CLI did not register: ${stderr}`);
  const pairing = JSON.parse(stdout.trim());
  assert.equal(pairing.workspace, root);
  const link = new URL(pairing.pairingUrl);
  assert.equal(link.protocol, "biny:");
  assert.equal(link.hostname, "connect");
  assert.equal(link.searchParams.get("v"), "1");
  assert.equal(link.searchParams.get("e2e"), "1");
  assert.equal(link.searchParams.get("u"), relayUrl);
  assert.equal(link.searchParams.get("k"), pairing.code);
  // 与真实手机一样，每条通道先用固定的设备 ID 登记，之后的请求才会被受理。
  const device = { id: crypto.randomUUID(), name: "CLI e2e phone" };
  const connectPhone = async () => {
    const socket = new WebSocket(`${relayUrl.replace("http:", "ws:")}/c/${await routingToken(pairing.code)}/__biny_e2e__`);
    cleanup(async () => { if (socket.readyState !== WebSocket.CLOSED) { const closed = once(socket, "close"); socket.terminate(); await closed; } });
    await once(socket, "open");
    const cipher = await phoneHandshake(link.searchParams.get("k")!, text => socket.send(text), async () => String((await once(socket, "message"))[0]));
    let view: RemoteView | undefined;
    const pending = new Map<string, (value: { result?: unknown; error?: string }) => void>();
    let incoming = Promise.resolve();
    let failure: unknown;
    socket.on("message", data => {
      incoming = incoming.then(async () => {
        const value = await cipher.open(data as Buffer) as { t: string; id: string; view?: RemoteView; result?: unknown; error?: string };
        if (value.t === "response") { pending.get(value.id)?.(value); pending.delete(value.id); }
        else if (value.view) view = value.view;
      }).catch(error => { failure = error; socket.terminate(); });
    });
    const phone = {
      view: () => view,
      async request<T>(method: string, fields: Record<string, unknown> = {}): Promise<T> {
        const id = crypto.randomUUID();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await new Promise<T>((resolve, reject) => {
            timer = setTimeout(() => reject(failure ?? new Error(`No response for ${method}`)), 10000);
            pending.set(id, response => response.error ? reject(new Error(response.error)) : resolve(response.result as T));
            void cipher.seal(cipher.encode({ id, method, ...fields })).then(packet => socket.send(packet)).catch(reject);
          });
        } finally { clearTimeout(timer); pending.delete(id); }
      },
      async close() { const closed = once(socket, "close"); socket.close(); await closed; await incoming; assert.equal(failure, undefined); }
    };
    const identified = await phone.request<{ immediateProbe?: boolean }>("identify", { device });
    assert.equal(identified.immediateProbe, true);
    return phone;
  };
  let phone = await connectPhone();
  const listed = await phone.request<{ items: Array<{ id: string; name: string; path: string }> }>("projects");
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0]!.path, root);
  const projectId = listed.items[0]!.id;
  await phone.request("open", { projectId, sessionId: "phone-history" });
  await assert.rejects(phone.request("send", { sessionId: "another-session", text: "must not run" }), /selection changed/u);
  assert.equal(agentRequests, 0, "a stale selection must not dispatch any model request");
  const catalog = await phone.request<{ items: Array<{ id: string }> }>("sessions", { projectId });
  assert.ok(catalog.items.some(item => item.id === "phone-history"));
  const historyPage = await phone.request<{ offset: number; messages: Array<{ content: string }> }>("history", { sessionId: "phone-history" });
  assert.equal(historyPage.offset, 4);
  assert.equal(historyPage.messages.at(-1)?.content, "history-23");
  const created = await phone.request<RemoteView>("create", { projectId });
  const createdSession = created.sessionId;
  const transcript = sessionFilePath(root, createdSession);
  const submitted = await phone.request<{ accepted: boolean }>("send", { sessionId: createdSession, text: "Create phone-result.txt for this private phone request" });
  assert.equal(submitted.accepted, true);
  await until(() => phone.view()?.state.kind === "runs" && Boolean((phone.view()!.state as Extract<RemoteView["state"], { kind: "runs" }>).pendingPermission));
  const permission = (phone.view()!.state as Extract<RemoteView["state"], { kind: "runs" }>).pendingPermission!;
  await assert.rejects(readFile(path.join(root, "phone-result.txt")), { code: "ENOENT" });
  assert.ok(JSON.stringify(permission.request).includes("phone-result.txt"));
  // 等授权时插一句话；指明的那一轮不对时改为排队，再改写、移除它。
  const active = (phone.view()!.state as Extract<RemoteView["state"], { kind: "runs" }>).activeRun.runId;
  assert.equal((await phone.request<{ delivery?: string }>("send", { sessionId: createdSession, text: "steered from phone", delivery: "steer", runId: active })).delivery, "steer");
  const late = await phone.request<{ delivery?: string; messageId: string }>("send", { sessionId: createdSession, text: "queued from phone", delivery: "steer", runId: "another-run" });
  assert.equal(late.delivery, "queue");
  await phone.request("queue.update", { sessionId: createdSession, messageId: late.messageId, action: "edit", text: "changed from phone" });
  await until(() => phone.view()?.queued?.[0]?.content === "changed from phone");
  await phone.request("queue.update", { sessionId: createdSession, messageId: late.messageId, action: "remove" });
  await until(() => !phone.view()?.queued?.length);
  await assert.rejects(phone.request("queue.update", { sessionId: createdSession, messageId: late.messageId, action: "remove" }), /已经开始处理/u);
  assert.equal((await phone.request<{ accepted: boolean }>("permission", { sessionId: createdSession, requestId: permission.requestId, approved: true })).accepted, true);
  await assert.rejects(phone.request("permission", { sessionId: createdSession, requestId: permission.requestId, approved: true }), /已经处理过了/u);
  await until(async () => await readFile(path.join(root, "phone-result.txt"), "utf8").catch(() => "") === "written from phone\n");
  await until(() => phone.view()?.state.kind === "idle");
  const reply = await phone.request<{ messages: Array<{ content: string }> }>("history", { sessionId: createdSession });
  assert.ok(reply.messages.some(message => message.content.includes("Phone request completed")));
  const events = await readSessionEvents(transcript);
  assert.equal(events.filter(event => event.type === "user_message" && event.content.includes("private phone request")).length, 1);
  assert.ok(events.some(event => event.type === "tool_result"));
  assert.equal(events.filter(event => event.type === "user_message" && !event.auditOnly && event.content === "steered from phone").length, 1);
  assert.ok(!events.some(event => event.type === "user_message" && !event.auditOnly && event.content.includes("changed from phone")));
  const found = await phone.request<{ total: number; hits: Array<{ role: string }> }>("search", { sessionId: createdSession, query: "STEERED from" });
  assert.equal(found.total, 1);
  assert.equal(found.hits[0]?.role, "user");
  // 这条对话改过的文件、它的 diff 和文件内容；项目外面的文件读不到。
  const changes = await phone.request<{ total: number; items: Array<{ path: string; operation: string; added: number }> }>("changes", { sessionId: createdSession });
  assert.deepEqual(changes.items.map(item => [item.path, item.operation, item.added]), [["phone-result.txt", "create", 1]]);
  assert.match((await phone.request<{ diff: string }>("changes.diff", { sessionId: createdSession, path: "phone-result.txt" })).diff, /^\+written from phone$/mu);
  await assert.rejects(phone.request("changes.diff", { sessionId: createdSession, path: "other.txt" }), /没有这个文件的改动/u);
  assert.ok((await phone.request<{ entries: Array<{ name: string }> }>("files.list", { sessionId: createdSession, path: "." })).entries.some(entry => entry.name === "phone-result.txt"));
  assert.equal((await phone.request<{ content?: string }>("files.read", { sessionId: createdSession, path: "phone-result.txt" })).content, "written from phone\n");
  await assert.rejects(phone.request("files.read", { sessionId: createdSession, path: "../outside" }), /不在项目目录/u);
  // 改名后按标题能搜到；消息内容命中时给出消息 ID；归档后两样都不再出现，恢复后回来。
  type Found = { sessions: Array<{ id: string; title: string }>; messages: Array<{ session: { id: string }; messageId?: string; role: string; excerpt: string }> };
  await phone.request("session.update", { projectId, sessionId: createdSession, title: "Harbour plan" });
  assert.deepEqual((await phone.request<Found>("search", { query: "harbour" })).sessions.map(item => [item.id, item.title]), [[createdSession, "Harbour plan"]]);
  const steered = (await phone.request<Found>("search", { query: "steered phone" })).messages.find(item => item.session.id === createdSession);
  assert.equal(steered?.role, "user");
  assert.equal(steered?.messageId, events.find(event => event.type === "user_message" && event.content === "steered from phone")?.messageId);
  await phone.request("session.update", { projectId, sessionId: createdSession, archived: true });
  assert.deepEqual(await phone.request<Found>("search", { query: "harbour" }), { sessions: [], messages: [] });
  assert.ok((await phone.request<{ items: Array<{ id: string }> }>("recent", { archived: true })).items.some(item => item.id === createdSession));
  await phone.request("session.update", { projectId, sessionId: createdSession, archived: false });
  assert.ok((await phone.request<{ items: Array<{ id: string }> }>("recent")).items.some(item => item.id === createdSession));
  const context = await phone.request<{ thinking: string; levels: string[]; usage?: { used: number; window?: number } }>("context", { sessionId: createdSession });
  assert.ok(Array.isArray(context.levels) && typeof context.thinking === "string");
  assert.ok((context.usage?.used ?? 0) > 0, "a conversation with finished turns reports how much context it uses");
  await phone.request("compact", { sessionId: createdSession }).then(result => { assert.equal(typeof (result as { done: boolean }).done, "boolean"); }, error => { assert.ok(error instanceof Error && error.message, "a refused compaction says why"); });
  await until(() => phone.view()?.state.kind === "idle");
  assert.ok(events.some(event => event.type === "assistant_message" || event.type === "agent_message"));
  assert.ok(!wire.join("\n").includes("private phone request"));
  assert.ok(!wire.join("\n").includes("written from phone"));
  assert.ok(!wire.join("\n").includes(pairing.code));
  const sessions = await host.client.listRuntimeSessions();
  assert.ok(sessions.some(session => session.sessionId === createdSession), "mobile and local client share the same Host session");
  await phone.request("send", { sessionId: createdSession, text: "cancel-probe" });
  await until(() => held !== undefined && phone.view()?.state.kind === "runs");
  const cancelledRunId = (phone.view()!.state as Extract<RemoteView["state"], { kind: "runs" }>).activeRun.runId;
  await phone.request("cancel", { sessionId: createdSession, runId: cancelledRunId });
  await until(async () => {
    try {
      return (await readSessionEvents(transcript)).some(event => event.type === "turn_status"
        && event.runtime?.runId === cancelledRunId && event.status === "cancelled");
    } catch (error) {
      if (error instanceof Error && error.message === `Session changed repeatedly while reading: ${transcript}`) return false;
      throw error;
    }
  });
  await until(() => held!.destroyed);
  const beforeReconnect = agentRequests;
  await phone.close();
  await until(() => phones.size === 0);
  phone = await connectPhone();
  await phone.request("open", { projectId, sessionId: createdSession });
  const restored = await phone.request<{ messages: Array<{ content: string }> }>("history", { sessionId: createdSession });
  assert.ok(restored.messages.some(message => message.content.includes("Phone request completed")));
  assert.equal(agentRequests, beforeReconnect, "reconnecting reads history without resubmitting a model request");
  await phone.close();
  await until(() => phones.size === 0);
  const stopped = once(remote, "exit");
  remote.kill("SIGINT");
  const [exitCode] = await stopped;
  assert.equal(exitCode, 0, stderr);
});
