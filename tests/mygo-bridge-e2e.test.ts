import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, test as base, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BridgeClient, createSandbox } from "./fixtures/mygo-bridge-client.mjs";
import { startMockModel } from "./fixtures/mygo-mock-model.mjs";
import { SessionLeaseStore } from "../src/runtime/SessionLease.js";

// 真实 Runtime Host 与 Memory Owner，模型是本地模拟服务，Keychain 是沙箱里的假命令。
// Beta 只面向 macOS，其他平台的凭据后端不同，整组跳过。
const skip = process.platform !== "darwin";
const test = (name: string, options: { timeout: number }, run: (context: TestContext) => Promise<void>): void => { base(name, { ...options, skip }, run); };
// 设置 BINY_MYGO_TEST_RUNTIME 时改测打包后的运行目录，使用其中自带的 Node。
const packaged = process.env.BINY_MYGO_TEST_RUNTIME;
const entry = packaged ? path.join(packaged, "dist/desktop/bridge/main.js") : fileURLToPath(new URL("../src/desktop/bridge/main.ts", import.meta.url));
// 源码入口靠加载器运行；放进环境变量，适配器启动的 Host 与 Memory Owner 才能一并继承。
const launchOptions = packaged
  ? { node: path.join(packaged, "bin/node") }
  : { env: { NODE_OPTIONS: `--import ${pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href}` } };
const sandbox = createSandbox();
const secret = "sk-test-only-0123456789";
let model: Awaited<ReturnType<typeof startMockModel>>;
let client: InstanceType<typeof BridgeClient>;
let projectId = "";

const launch = (): InstanceType<typeof BridgeClient> => new BridgeClient(entry, sandbox, launchOptions);
const processes = (): string[] => execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" }).split("\n").filter((line) => line.includes(sandbox.root));
const userTurns = (): number => model.requests.filter(({ input }: { input: { tools?: unknown[] } }) => input.tools?.length).length;

async function reconnect(sessionId?: string): Promise<void> {
  client = launch();
  await client.call("hello", { protocol: 2 });
  await client.call("bootstrap");
  await desktop("selectProject", projectId);
  if (sessionId) await client.call("session.open", { projectId, sessionId });
}

async function start(text: string): Promise<string> {
  const { sessionId } = await client.send(projectId, text) as { sessionId: string };
  await client.call("session.open", { projectId, sessionId });
  return sessionId;
}

const desktop = async (method: string, ...args: unknown[]): Promise<any> => await client.desktop(method, ...args);
const row = (sessionId: string, kind: string): any => client.timeline(sessionId).findLast((item: any) => item.kind === kind);
const idle = (sessionId: string): Promise<unknown> => client.until(() => {
  const user = row(sessionId, "user");
  const actions = row(sessionId, "actions");
  return client.sessions.get(sessionId)?.busy === false && user && actions?.turn === user.turn && !row(sessionId, "status");
}, "回合结束");
// 新会话会先发出空闲快照，随后才进入推理。按同一轮已持久化的回复确认完成。
async function answeredTurn(sessionId: string, messageId?: string): Promise<string> {
  return await client.until(() => {
    const user = row(sessionId, "user");
    const actions = row(sessionId, "actions");
    if (!user || !actions || (messageId && user.user.messageId !== messageId) || actions.turn !== user.turn) return;
    if (client.sessions.get(sessionId)?.busy === false && !row(sessionId, "status")) return actions.actions.messageId;
  }, "目标消息的回复已落盘") as string;
}
/** 与应用共用同一份会话占用记录，扮演另一个正在写入的进程。 */
async function leases(): Promise<SessionLeaseStore> {
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = sandbox.agentDir;
  try {
    return await SessionLeaseStore.open(path.join(sandbox.desktopRoot, "projects", projectId));
  } finally {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
  }
}
const calls = (sessionId: string): any[] => client.timeline(sessionId).flatMap((item: any) => item.kind === "activity" ? item.activity.phases.flatMap((phase: any) => phase.tools ?? []) : []);
const approval = (sessionId: string): any => calls(sessionId).flatMap((tool) => tool.permissions ?? []).find((permission) => !permission.resolved) ?? row(sessionId, "permission")?.permission;

before(async () => {
  if (skip) return;
  model = await startMockModel();
  client = launch();
  projectId = (await client.setup(sandbox, model.url, secret)).project.id;
});

after(async () => {
  if (skip) return rmSync(sandbox.root, { recursive: true, force: true });
  await client.close();
  await model.close();
  for (const line of processes()) try { process.kill(Number.parseInt(line, 10), "SIGTERM"); } catch { /* 已自行退出 */ }
  // 进程收尾时还会写数据目录，确认全部退出后再删除。
  for (const deadline = Date.now() + 15_000; processes().length > 0;) {
    assert.ok(Date.now() < deadline, "Host 或 Memory Owner 没有按时退出");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("桌面接口与 Electron 版共用处理函数，窗口动作转成反向请求", { timeout: 60_000 }, async () => {
  const boot = await desktop("bootstrap");
  assert.equal(boot.activeProjectId, projectId);
  assert.equal(boot.workspace.project.id, projectId);
  // 省略的参数用 null 占位，处理函数看到的是 undefined。
  assert.ok(Array.isArray((await desktop("listSessionTreePage", projectId, null)).sessions));
  await assert.rejects(desktop("renameProject", projectId, ""), /too_small|至少|>=1/u);
  // 清空一项设置要带上明确的空值，省略表示不改。
  assert.equal((await desktop("personalUpdateSettings", { receiptEmoji: "👍" })).receiptEmoji, "👍");
  assert.equal((await desktop("personalUpdateSettings", { receiptEmoji: null })).receiptEmoji, "👍");
  assert.equal((await desktop("personalUpdateSettings", { receiptEmoji: { $null: true } })).receiptEmoji, null);
  await assert.rejects(client.call("desktop", { method: "constructor", args: [] }), { code: "invalid_request" });
  await assert.rejects(desktop("browserSnapshot", projectId), /主窗口|尚未接入/u);
  const opening = desktop("openExternal", "https://example.com/");
  const request: any = await client.until(() => client.events.find((event: any) => event.type === "window" && event.action === "shell.external"), "反向请求");
  assert.deepEqual([request.action, request.params], ["shell.external", { url: "https://example.com/" }]);
  await client.call("window.reply", { id: request.id, result: null });
  await opening;
});

test("输入区目录按菜单分组返回，发送带上能力选择和用量", { timeout: 60_000 }, async () => {
  const catalog: any = await client.call("composer.catalog", { projectId });
  const names = catalog.tools.map((tool: any) => tool.name);
  assert.ok(names.includes("Read") && names.includes("Bash"));
  assert.equal(names.includes("AskUserQuestion"), false, "没有独立选择价值的工具不列出");
  assert.deepEqual(catalog.tools.find((tool: any) => tool.name === "Read").group, "workspace");
  assert.ok(Array.isArray(catalog.skills));
  const { sessionId } = await client.call("send", {
    projectId, text: "只用读取工具", messageId: "capability-1", capabilities: { tools: ["Read"], skills: [] }, memory: { useMemories: false, contributeMemories: false }
  }) as { sessionId: string };
  await client.call("session.open", { projectId, sessionId });
  await answeredTurn(sessionId, "capability-1");
  const offered = (): string[] => model.requests.findLast((request: any) => request.input.tools?.length).input.tools.map((tool: any) => tool.name ?? tool.function?.name);
  assert.ok(offered().includes("Read"));
  assert.equal(offered().includes("Bash"), false);
  assert.ok(client.sessions.get(sessionId).usage, "会话状态带有格式化后的上下文用量");

  // 会话保存的工具选择对没有单独指定的回合同样有效，例如手机或目标续跑发起的修改。
  await desktop("setSessionToolSelection", projectId, sessionId, { tools: ["Read"], mcpServers: [] });
  const turns = userTurns();
  await client.call("run.edit", { projectId, sessionId, messageId: row(sessionId, "user").user.messageId, text: "改成这样问", attachments: [], requestKey: "edit-tools" });
  await client.until(() => userTurns() > turns, "修改后的请求");
  assert.deepEqual([offered().includes("Read"), offered().includes("Bash")], [true, false]);
  await answeredTurn(sessionId);
});

test("目标按输入框里选好的工具执行；之后的新任务是另一个会话", { timeout: 60_000 }, async () => {
  const { sessionId } = await desktop("runSlashCommand", projectId, null, "/goal set 整理说明文档 [[slow 40]]", { toolSelection: { tools: ["Read"], mcpServers: [] } });
  // 第一轮还没开始写记录时就能打开，随后的内容照常推送。
  await client.call("session.open", { projectId, sessionId });
  await client.until(() => client.sessions.get(sessionId)?.busy && /整理说明文档/u.test(row(sessionId, "user")?.user.text) && row(sessionId, "assistant")?.text, "目标的第一轮");
  const request = model.requests.findLast(({ input }: any) => input.tools?.length && JSON.stringify(input.messages).includes("整理说明文档")) as any;
  const tools = request.input.tools.map((tool: any) => tool.name ?? tool.function?.name);
  // 进行中的目标固定带 Bash，用来核对完成证据。
  assert.deepEqual(["Read", "Bash", "Write", "Edit"].map((name) => tools.includes(name)), [true, true, false, false]);
  await desktop("runSlashCommand", projectId, sessionId, "/goal clear");
  const { runId } = client.sessions.get(sessionId);
  if (runId) await client.call("run.stop", { projectId, sessionId, runId });
  await client.until(() => client.sessions.get(sessionId)?.busy === false, "目标停下");
  const next = await client.send(projectId, "另一件事") as { sessionId: string };
  assert.notEqual(next.sessionId, sessionId, "新任务不能落进目标会话");
  await client.call("session.open", { projectId, sessionId: next.sessionId });
  await idle(next.sessionId);
});

test("凭据只进入测试 Keychain 服务，不落明文也不回传", { timeout: 60_000 }, async () => {
  const listed = await client.call("provider.list", { projectId });
  assert.equal(JSON.stringify([listed, client.events]).includes(secret), false);
  const sessionId = await start("第一条");
  await idle(sessionId);
  assert.equal(model.requests.at(-1).authorization, `Bearer ${secret}`, "Host 能读到刚保存的密钥");
  const calls = sandbox.keychainCalls();
  assert.ok(calls.some((call: { action: string }) => call.action === "add-generic-password"));
  assert.ok(calls.some((call: { action: string }) => call.action === "find-generic-password"));
  assert.deepEqual([...new Set(calls.map((call: { service: string }) => call.service))], ["com.biny.isolated.test"]);
  // grep 以 1 退出表示一处都没找到。
  const leaks = spawnSync("/usr/bin/grep", ["-rlF", secret, path.join(sandbox.root, "data"), sandbox.project, path.join(sandbox.root, "home")], { encoding: "utf8" });
  assert.equal(leaks.status, 1, leaks.stdout);
});

test("与日常应用同名的服务商：保存、替换、删除都只动 Beta 自己的 Keychain 条目", { timeout: 60_000 }, async () => {
  const items = path.join(sandbox.root, "items.json");
  const read = (): Record<string, string> => JSON.parse(readFileSync(items, "utf8"));
  const provider = { providerType: "openai-compatible", providerAlias: "deepseek", baseUrl: model.url, model: "mock-model" };
  const seen = sandbox.keychainCalls().length;
  await client.call("provider.save", { projectId, provider: { ...provider, apiKey: "sk-beta-first" } });
  const [key] = Object.entries(read()).find(([, value]) => value.includes("sk-beta-first"))!;
  // 日常应用用相同账号名保存过密钥；Beta 的任何操作都不能碰到它。
  const daily = key.replace("com.biny.isolated.test|", "com.biny.agent|");
  writeFileSync(items, JSON.stringify({ ...read(), [daily]: "daily-secret" }));
  await client.call("provider.save", { projectId, provider: { ...provider, apiKey: "sk-beta-second" } });
  assert.match(read()[key], /sk-beta-second/u);
  await client.call("provider.remove", { projectId, providerAlias: "deepseek" });
  assert.equal(read()[daily], "daily-secret");
  assert.equal(key in read(), false, "删除服务商后 Beta 的密钥也被清除");
  const calls = sandbox.keychainCalls().slice(seen);
  assert.ok(calls.some((call: { action: string }) => call.action === "delete-generic-password"));
  assert.deepEqual([...new Set(calls.map((call: { service: string }) => call.service))], ["com.biny.isolated.test"]);
});

test("Host 与 Memory Owner 由适配器启动，数据都在隔离目录，项目里不产生文件", { timeout: 60_000 }, async () => {
  const commands = processes().join("\n");
  assert.ok(commands.includes(`${entry} --biny-runtime-host`), "Host 使用同一入口与运行目录");
  assert.doesNotMatch(commands, /Electron|app\.asar|Contents\/MacOS\/Biny/u);
  assert.deepEqual(readdirSync(sandbox.project).sort(), ["README.md"]);
  assert.deepEqual(readdirSync(path.join(sandbox.root, "home")), [], "主目录下的日常数据位置没有被创建");
});

test("打开历史只读：不请求模型、不产生新回合", { timeout: 60_000 }, async () => {
  const sessionId = await start("只读历史");
  const reply = await answeredTurn(sessionId);
  await client.close();
  const before = userTurns();
  await reconnect(sessionId);
  assert.equal(await answeredTurn(sessionId), reply);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(userTurns(), before);
  assert.equal(client.timeline(sessionId).filter((item: any) => item.kind === "user").length, 1);
  assert.equal(client.sessions.get(sessionId)?.busy, false);
});

test("同一 messageId 重复发送只执行一次；回执丢失后按事实核对", { timeout: 60_000 }, async () => {
  const messageId = "0b8f3a52-5a3e-4f38-9d9e-000000000001";
  const before = userTurns();
  const receipts = await Promise.allSettled([client.send(projectId, "只执行一次", { messageId }), client.send(projectId, "只执行一次", { messageId })]);
  const accepted = receipts.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<{ sessionId: string }>;
  const { sessionId } = accepted.value;
  await client.call("session.open", { projectId, sessionId });
  await answeredTurn(sessionId, messageId);
  assert.equal(userTurns(), before + 1);
  // 适配器在回执送达前被杀：界面拿不到结果，重连后只核对、不重发。
  const lostId = "0b8f3a52-5a3e-4f38-9d9e-000000000002";
  const lost = client.send(projectId, "回执会丢", { messageId: lostId, sessionId }).then(() => "received", () => "lost");
  await client.until(() => client.timeline(sessionId).some((item: any) => item.user?.messageId === lostId), "Host 已接受");
  client.child.kill("SIGKILL");
  await lost;
  await client.exited;
  await reconnect(sessionId);
  const verified = await client.call("send.verify", { projectId, sessionId, messageId: lostId });
  assert.equal((verified as { state: string }).state, "accepted");
  const missing = await client.call("send.verify", { projectId, sessionId, messageId: "0b8f3a52-5a3e-4f38-9d9e-00000000dead" });
  assert.notEqual((missing as { state: string }).state, "accepted");
  await answeredTurn(sessionId, lostId);
  assert.equal(client.timeline(sessionId).filter((item: any) => item.user?.messageId === lostId && item.kind === "user").length, 1);
  assert.equal(userTurns(), before + 2);
});

test("排队消息合并送达；后台进程中途退出时能找回原文，核对结果不当成没收到", { timeout: 90_000 }, async () => {
  const queue = async (sessionId: string, text: string): Promise<string> => {
    const messageId = randomUUID();
    await client.send(projectId, text, { sessionId, messageId });
    return messageId;
  };
  const running = (sessionId: string): Promise<unknown> => client.until(() => client.sessions.get(sessionId)?.busy && (row(sessionId, "assistant")?.text.length ?? 0) > 0, "运行中");
  const merged = await start("[[slow 30]]");
  await running(merged);
  const [first, second] = [await queue(merged, "排队一"), await queue(merged, "排队二")];
  await answeredTurn(merged, first);
  assert.equal(row(merged, "user").user.text, "排队一\n\n排队二");
  assert.deepEqual(client.timeline(merged).filter((item: any) => item.kind === "saved"), [], "已送达的消息不再列为未投递");
  assert.equal((await client.call("send.verify", { projectId, sessionId: merged, messageId: second })).state, "accepted");

  const lost = await start("[[slow 400]]");
  await running(lost);
  const messageId = await queue(lost, "后台退出前排的队");
  const hosts = processes().filter((line) => line.includes("runtime-host") || line.includes("runtimeHost"));
  assert.ok(hosts.length, processes().join("\n"));
  for (const line of hosts) process.kill(Number.parseInt(line, 10), "SIGKILL");
  client.child.kill("SIGKILL");
  await client.exited;
  await reconnect(lost);
  assert.equal((await client.call("send.verify", { projectId, sessionId: lost, messageId })).state, "accepted");
  const saved: any = await client.until(() => client.timeline(lost).find((item: any) => item.kind === "saved"), "找回排队消息");
  assert.deepEqual(saved.saved.messages.map(({ id, text }: any) => [id, text]), [[messageId, "后台退出前排的队"]]);
});

test("审批：适配器被杀后仍能批准，文件只写一次；拒绝没有写入", { timeout: 90_000 }, async () => {
  const { permissionMode } = await desktop("setPermissionMode", projectId, "ask") as { permissionMode: string };
  assert.equal(permissionMode, "ask");
  const sessionId = await start("[[write approved.txt 批准后写入]]");
  const pending = await client.until(() => approval(sessionId), "等待审批");
  assert.equal(existsSync(path.join(sandbox.project, "approved.txt")), false);
  client.child.kill("SIGKILL");
  await client.exited;
  await reconnect(sessionId);
  const restored = await client.until(() => approval(sessionId), "重连后恢复审批");
  assert.equal(restored.requestId, pending.requestId);
  const decision = { projectId, sessionId, requestId: pending.requestId, decision: "once" };
  const results = await Promise.allSettled([client.call("permission.resolve", decision), client.call("permission.resolve", decision)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1, "重复批准只有一次生效");
  await idle(sessionId);
  assert.equal(readFileSync(path.join(sandbox.project, "approved.txt"), "utf8"), "批准后写入");
  writeFileSync(path.join(sandbox.project, "approved.txt"), "用户改过");
  await assert.rejects(client.call("permission.resolve", decision));
  assert.equal(readFileSync(path.join(sandbox.project, "approved.txt"), "utf8"), "用户改过");

  const denied = await start("[[write denied.txt 不该出现]]");
  const request = await client.until(() => approval(denied), "等待审批");
  await client.call("permission.resolve", { projectId, sessionId: denied, requestId: request.requestId, decision: "deny", message: "先别写" });
  await idle(denied);
  assert.equal(existsSync(path.join(sandbox.project, "denied.txt")), false);
});

test("提问：重连后恢复，过期的 runId 被拒绝，回答只提交一次", { timeout: 90_000 }, async () => {
  await desktop("setPermissionMode", projectId, "full-access");
  const sessionId = await start("[[ask]]");
  const waiting = (): any => { const item = row(sessionId, "question"); return item?.question.state === "pending" && item.question.runId && item.question; };
  const question = await client.until(waiting, "等待回答");
  client.child.kill("SIGKILL");
  await client.exited;
  await reconnect(sessionId);
  const restored = await client.until(waiting, "重连后恢复提问");
  assert.deepEqual([restored.runId, restored.toolCallId], [question.runId, question.toolCallId]);
  const answer = { projectId, sessionId, runId: question.runId, toolCallId: question.toolCallId, response: { status: "answered", answers: [{ id: "lang", selected: ["Go"] }, { id: "extra", selected: [], text: "保持简单" }] } };
  await assert.rejects(client.call("question.answer", { ...answer, runId: "stale-run" }));
  await client.call("question.answer", answer);
  await idle(sessionId);
  await assert.rejects(client.call("question.answer", answer));
  assert.equal(row(sessionId, "question").question.state, "answered");
});

test("流式输出堵塞时仍能停止；旧 runId 不影响当前回合", { timeout: 90_000 }, async () => {
  const sessionId = await start("[[long 3000]]");
  const { runId } = await client.until(() => { const state = client.sessions.get(sessionId); return state?.busy && state.runId && state; }, "运行中");
  await client.until(() => (row(sessionId, "assistant")?.text.length ?? 0) > 500, "已有流式内容");
  client.child.stdout.pause();
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const stopped = client.call("run.stop", { projectId, sessionId, runId });
  client.child.stdout.resume();
  await stopped;
  await client.until(() => client.sessions.get(sessionId)?.busy === false, "已停止");
  await assert.rejects(client.call("run.stop", { projectId, sessionId, runId: "stale-run" }));
  await assert.rejects(client.call("send", { projectId, sessionId, text: "过期插话", messageId: "stale-steer", delivery: "steer", expectedRunId: runId }));
});

test("超过 64 KiB 的正文完整到达；被截断的命令输出有标记", { timeout: 90_000 }, async () => {
  writeFileSync(path.join(sandbox.project, "big.txt"), "一行较长的内容，用来检查大结果。\n".repeat(4_000));
  const sessionId = await start("[[bash cat big.txt]]");
  await idle(sessionId);
  const [item] = calls(sessionId);
  const turn = row(sessionId, "activity").turn;
  assert.ok(turn);
  const request = { projectId, sessionId, itemId: item.id, turn };
  await assert.rejects(client.call("item.detail", { ...request, turn: "missing-turn" }));
  const detail: any = await client.call("item.detail", request);
  // 界面只拿到输出末尾并标明截断，不能把它当成全文。
  const command = detail.blocks.find((block: any) => block.kind === "command");
  assert.equal(command.truncated, true);
  assert.ok(command.output.startsWith("…\n") && command.output.length < 20_000);
  const long = await start("[[long 2000]]");
  await idle(long);
  const text = row(long, "assistant").text;
  assert.ok(Buffer.byteLength(text) > 64 * 1024);
  assert.ok(text.endsWith("第 2000 行：混排 English 与 `code`，用于检查滚动和锚点。"));
  await client.call("session.resync", { projectId, sessionId: long });
  await client.until(() => client.events.at(-1)?.reset, "完整快照");
  assert.equal(row(long, "assistant").text, text);
});

test("一轮里的思考、工具和改动按阶段分组，详情、着色和复制文本按需取", { timeout: 90_000 }, async () => {
  const sessionId = await start("[[tour]]");
  await idle(sessionId);
  // Host 的空闲状态可能先于已持久化的工具和改动帧到达。
  await client.until(() => row(sessionId, "actions")?.actions.messageId && row(sessionId, "activity") && row(sessionId, "files"), "完整的工具回合");
  const activity = row(sessionId, "activity").activity;
  assert.deepEqual(activity.phases.map((phase: any) => phase.kind), ["thinking", "exploring", "thinking", "making", "running", "thinking"]);
  assert.deepEqual([activity.running, activity.toolCount], [false, 4]);
  const [thinking, exploring, , making, running] = activity.phases;
  assert.equal(thinking.summary, "先确认 README 里写了什么，再决定怎么改。");
  assert.equal(thinking.expandable, true);
  assert.equal(exploring.tools.length, 2);
  assert.deepEqual([making.verb, making.rest, making.tools[0].plus], ["已修改", "编辑 1", 3]);
  assert.equal(running.tools[0].object, "检查文档");
  const detail = async (itemId: string): Promise<any[]> => (await client.call("item.detail", { projectId, sessionId, itemId }) as any).blocks;
  assert.match((await detail(thinking.id))[0].text, /- 找到要改的标题/u);
  const command = (await detail(running.tools[0].id)).find((block) => block.kind === "command");
  assert.deepEqual([command.status, command.exitCode, command.output, command.error], ["failed", 3, "正在检查\n缺少文件\n", undefined]);
  const diff = (await detail(making.tools[0].id)).find((block) => block.kind === "diff");
  assert.equal(diff.marks.length, diff.text.split("\n").length);
  assert.deepEqual([diff.additions, diff.deletions], [3, 1]);
  const changes = await client.until(() => client.events.findLast(event => event.type === "session" && event.sessionId === sessionId && event.changes?.some((file: any) => file.status === "completed"))?.changes, "会话变更") as any[];
  const file = changes.find(entry => entry.path.endsWith("README.md"));
  assert.deepEqual([file.add, file.del, file.status], [3, 1, "completed"]);
  assert.ok(!("diff" in file));
  const change = { projectId, sessionId, path: file.path, revision: file.revision, offset: 0 };
  assert.deepEqual(await client.call("change.read", change), { text: diff.text });
  await assert.rejects(client.call("change.read", { ...change, revision: "obsolete" }));
  const { actions } = row(sessionId, "actions");
  assert.deepEqual(actions.tools, ["Read", "Grep", "Edit", "Bash"]);
  assert.ok(actions.hasContent && actions.usage.length > 0 && actions.duration.startsWith("Worked for "));
  assert.equal(row(sessionId, "files").files[0].description, "更新文件 · README.md");
  const { turn } = row(sessionId, "actions");
  const text = await client.call("turn.text", { projectId, sessionId, turn, side: "assistant", format: "plain" }) as { text: string };
  assert.equal(text.text, "README 已更新，检查命令以退出码 3 结束：缺少文件。");
  // 工具和技能的筛选请求也算在内，排在正式步骤前面。
  const trace = await client.call("turn.trace", { projectId, sessionId, turn }) as any;
  assert.deepEqual(trace.steps.slice(-5).map((step: any) => step.calls[0] ?? step.preview), ["读取文件", "搜索文件内容", "编辑文件", "执行命令", "README 已更新，检查命令以退出码 3 结束：缺少文件。"]);
  const code = "const 名称 = \"值\"; // 说明\n";
  const colored = await client.call("highlight", { code, language: "ts" }) as { language: string; styles: string[][]; runs: number[] };
  assert.equal(colored.language, "typescript");
  assert.equal(colored.runs.filter((_, index) => index % 2 === 0).reduce((sum, count) => sum + count, 0), Array.from(code).length);
  assert.ok(colored.styles.length > 2);
  const source = await desktop("referenceForMessage", projectId, sessionId, actions.messageId);
  const question = await desktop("referenceForMessage", projectId, sessionId, row(sessionId, "user").user.messageId);
  assert.notEqual(question.uri, source.uri);
  assert.equal((await desktop("referenceResolve", projectId, question.uri)).content, "[[tour]]");
  const quote = await desktop("referenceCaptureSelectionQuote", projectId, source.uri, "检查命令以退出码 3 结束");
  assert.equal(quote.kind, "snippet");
  const resolved = await desktop("referenceResolve", projectId, quote.uri);
  assert.equal(resolved.content, "检查命令以退出码 3 结束");
  assert.equal(resolved.messageId, actions.messageId);
  const offset = source.content.indexOf("退出码 3");
  assert.ok(offset >= 0);
  const snippet = await desktop("referenceCaptureSnippet", projectId, source.uri, offset, offset + "退出码 3".length);
  assert.equal(snippet.content, "退出码 3");
  assert.equal((await desktop("referenceCaptureQuote", projectId, source.uri, snippet.content)).uri, snippet.uri);
  assert.equal((await desktop("referenceResolve", projectId, snippet.uri)).messageId, actions.messageId);
  assert.ok((await desktop("referenceKinds")).some(({ kind }: { kind: string }) => kind === "date"));
  const [today] = await desktop("referenceSearch", projectId, "今天", "date", "Asia/Shanghai");
  const date = await desktop("referenceDateDetail", projectId, today.uri);
  assert.equal(date.range.timeZone, "Asia/Shanghai");
  assert.ok(date.conversations.some((value: { sessionId: string; messageId: string }) =>
    value.sessionId === sessionId && value.messageId === question.messageId), "日期引用漏掉当前项目的已落盘消息");
  assert.equal(await desktop("referenceCancelIndex", "b2d62a61-e050-4214-9d8e-30054cbee025"), false);
  assert.deepEqual(await desktop("referenceBacklinks", projectId, source.uri), []);
  // 用同一份隔离数据在原生界面重新打开已经落盘的对话。
  if (packaged && process.env.BINY_MYGO_TEST_UI === "1") {
    await client.close();
    try {
      execFileSync("go", ["test", "-mod=readonly", "-count=1", "-run", "^TestLiveTour$", "./internal/app"], {
        cwd: fileURLToPath(new URL("../native/mygo-desktop/", import.meta.url)),
        env: { ...process.env, BINY_MYGO_LIVE: sandbox.root, BINY_MYGO_RUNTIME: packaged, BINY_MYGO_TOUR: sessionId },
        stdio: "inherit", timeout: 75_000
      });
    } finally {
      await reconnect(sessionId);
    }
  }
  const beforeLink = model.requests.length;
  const linked = await start(`复查 @[上次回答](${source.uri})`);
  await idle(linked);
  assert.ok(model.requests.slice(beforeLink).some(({ input }: { input: unknown }) =>
    JSON.stringify(input).includes("README 已更新，检查命令以退出码 3 结束")), "模型未收到引用正文");
  // 模拟模型会在回复里原样复述链接，问题和回复各产生一条来源。
  const linkedReply = await client.until(() => row(linked, "actions")?.actions.messageId, "带链接的回复已落盘");
  const incoming = await desktop("referenceBacklinks", projectId, source.uri) as { sourceUri: string }[];
  const sources = await Promise.all(incoming.map(link => desktop("referenceResolve", projectId, link.sourceUri)));
  assert.deepEqual(sources.map(ref => ref.messageId).sort(), [row(linked, "user").user.messageId, linkedReply].sort());
  assert.ok(sources.every(ref => ref.threadId === linked));
});

test("重新生成和编辑立即改写画面，完成后由真实回合取代；回应随会话状态更新", { timeout: 90_000 }, async () => {
  const sessionId = await start("原来的问题");
  await idle(sessionId);
  const answered = await client.until(() => { const actions = row(sessionId, "actions")?.actions; return actions?.messageId && actions; }, "回复已落盘") as any;
  assert.equal(answered.retry, answered.messageId);
  const reply = await desktop("referenceForMessage", projectId, sessionId, answered.messageId);
  const original = await desktop("referenceForMessage", projectId, sessionId, row(sessionId, "user").user.messageId);
  await client.call("message.react", { projectId, sessionId, messageId: answered.messageId, emoji: "👍", remove: false });
  await client.until(() => client.sessions.get(sessionId)?.reactions?.[answered.messageId]?.[0]?.emoji === "👍", "回应已记录");
  const seen = client.events.length;
  await client.call("run.retry", { projectId, sessionId, messageId: answered.retry, requestKey: "retry-1" });
  await client.until(() => { const actions = row(sessionId, "actions")?.actions; return actions?.messageId && actions.messageId !== answered.messageId && actions; }, "新回复");
  await idle(sessionId);
  const first = client.events.slice(seen).find((event: any) => event.type === "timeline" && event.order);
  assert.ok(first.order.some((key: string) => key.endsWith("/status")) && !first.order.some((key: string) => key.endsWith("/actions")), "旧回复先撤下");
  assert.deepEqual(row(sessionId, "actions").actions.version, { index: 1, count: 2 });
  const latest = row(sessionId, "actions").actions.messageId;
  assert.ok(latest);
  assert.equal((await desktop("referenceResolve", projectId, reply.uri)).messageId, latest);
  const turns = userTurns();
  await client.call("message.version", { projectId, sessionId, messageId: latest, direction: "prev" });
  await client.until(() => row(sessionId, "actions")?.actions.messageId === answered.messageId, "切回第一版");
  assert.deepEqual(row(sessionId, "actions").actions.version, { index: 0, count: 2 });
  assert.equal((await desktop("referenceResolve", projectId, reply.uri)).messageId, answered.messageId);
  await client.call("message.version", { projectId, sessionId, messageId: answered.messageId, direction: "next" });
  await client.until(() => row(sessionId, "actions")?.actions.messageId === latest, "恢复新版");
  assert.equal(userTurns(), turns, "浏览历史版本不应调用模型");
  const { user } = row(sessionId, "user");
  assert.ok(user.messageId);
  const edited = client.events.length;
  await client.call("run.edit", { projectId, sessionId, messageId: user.messageId, text: "改过的问题", attachments: [], requestKey: "edit-1" });
  await client.until(() => {
    const replacement = row(sessionId, "user")?.user;
    return replacement?.messageId && replacement.messageId !== user.messageId && replacement.text === "改过的问题";
  }, "新消息");
  await idle(sessionId);
  await client.until(() => client.sessions.get(sessionId)?.rewriting === undefined, "改写结束");
  const orders = client.events.slice(edited).filter((event: any) => event.type === "timeline" && event.order).map((event: any) => event.order);
  assert.ok(orders.every((order: string[]) => order.filter((key) => key.endsWith("/user")).length === 1), "改写期间不会同时出现新旧两条");
  assert.equal(row(sessionId, "user").user.text, "改过的问题");
  assert.equal((await desktop("referenceResolve", projectId, original.uri)).content, "改过的问题");
  const currentReply = await client.until(() => row(sessionId, "actions")?.actions.messageId, "编辑后的回复已落盘");
  assert.equal((await desktop("referenceResolve", projectId, reply.uri)).messageId, currentReply);
  assert.equal(client.timeline(sessionId).filter((item: any) => item.kind === "user").length, 1);
});

test("任务运行时修改已发送的消息：停止当前任务并替换，不留下两条消息", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[long 200]] 写得太长的要求");
  const user = await client.until(() => { const item = row(sessionId, "user")?.user; return item?.messageId && row(sessionId, "assistant")?.text && item; }, "开始输出") as any;
  const first = client.sessions.get(sessionId).runId;
  assert.ok(first);
  await client.call("run.edit", { projectId, sessionId, messageId: user.messageId, text: "短一些", attachments: [], requestKey: "edit-running" });
  await client.until(() => row(sessionId, "user")?.user.text === "短一些", "画面换成新消息");
  await answeredTurn(sessionId);
  await client.until(() => client.sessions.get(sessionId)?.rewriting === undefined, "改写结束");
  assert.equal(client.timeline(sessionId).filter((item: any) => item.kind === "user").length, 1);
  assert.notEqual(client.sessions.get(sessionId).runId, first);
  assert.doesNotMatch(row(sessionId, "assistant").text, /写得太长/u);
});

test("新会话的第一轮正常结束时，不会短暂提示任务已暂停", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[long 40]] 第一条消息");
  await answeredTurn(sessionId);
  // 回合结束后还会重读一次会话，等它完成再下结论。
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const states = client.events.filter((event: any) => event.type === "session" && event.sessionId === sessionId) as any[];
  assert.ok(states.some((state) => state.busy), "会话应在回答途中打开");
  assert.deepEqual(states.flatMap((state) => state.recovery ?? []), []);
});

/** 逐帧记录正文长度和状态文字，用来检查中间过程；只看最终结果会漏掉一闪而过的错误。 */
async function record(sessionId: string, run: () => Promise<void>): Promise<{ text: string; status?: string; recovery?: any }[]> {
  const frames: { text: string; status?: string; recovery?: any }[] = [];
  const sample = (): void => {
    const text = client.timeline(sessionId).filter((item: any) => item.kind === "assistant").map((item: any) => item.text).join("\n");
    const frame = { text, status: row(sessionId, "status")?.status.label, recovery: client.sessions.get(sessionId)?.recovery };
    if (JSON.stringify(frame) !== JSON.stringify(frames.at(-1))) frames.push(frame);
  };
  const timer = setInterval(sample, 2);
  try { await run(); await new Promise((resolve) => setTimeout(resolve, 800)); sample(); } finally { clearInterval(timer); }
  return frames;
}
const assertNeverShrinks = (frames: { text: string }[]): void => {
  for (const [index, frame] of frames.entries()) if (index) assert.ok(frame.text.length >= frames[index - 1]!.text.length, `正文变短：${frames[index - 1]!.text} -> ${frame.text}`);
};

test("停止后保留已经输出的正文，重新打开也在；接着提问时不丢", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[slow 200]] 停止保留");
  const text = (): string => row(sessionId, "assistant")?.text ?? "";
  await client.until(() => text().length > 40, "已输出一段");
  const frames = await record(sessionId, async () => {
    await client.call("run.stop", { projectId, sessionId, runId: client.sessions.get(sessionId).runId });
    await client.until(() => client.sessions.get(sessionId)?.recovery?.paused, "任务已暂停");
  });
  assertNeverShrinks(frames);
  const kept = text();
  assert.ok(kept.length > 40);
  await client.close();
  await reconnect(sessionId);
  await client.until(() => text() === kept, "重新打开后正文仍在");
  await client.send(projectId, "停止后的新问题", { sessionId });
  await client.until(() => row(sessionId, "user")?.user.text === "停止后的新问题" && row(sessionId, "actions")?.turn === row(sessionId, "user")?.turn && !client.sessions.get(sessionId)?.busy, "新问题的回答");
  assert.ok(client.timeline(sessionId).some((item: any) => item.kind === "assistant" && item.text === kept));
  const request = model.requests.findLast(({ input }: any) => input.tools?.length) as any;
  assert.equal(JSON.stringify(request.input.messages.filter((message: any) => message.role === "assistant")).includes("第 1 行"), false, "半截回答只用于显示，不进模型上下文");
});

test("继续执行中途再停，两段正文都留下", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[slow 200]] 再停一次");
  const texts = (): string[] => client.timeline(sessionId).filter((item: any) => item.kind === "assistant").map((item: any) => item.text);
  const stop = async (): Promise<void> => {
    await client.call("run.stop", { projectId, sessionId, runId: client.sessions.get(sessionId).runId });
    await client.until(() => !client.sessions.get(sessionId)?.busy && client.sessions.get(sessionId)?.recovery, "已停下");
  };
  await client.until(() => (texts()[0]?.length ?? 0) > 20, "第一段");
  await stop();
  await client.call("run.resume", { projectId, sessionId });
  await client.until(() => client.sessions.get(sessionId)?.busy && (texts()[1]?.length ?? 0) > 20, "第二段");
  await stop();
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(texts().length, 2);
});

test("连接中途断开时保留正文并说明原因；重试时不叠加旧的半截回答", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[cut]] 断线");
  const frames = await record(sessionId, async () => { await client.until(() => row(sessionId, "outcome"), "断线提示"); });
  assertNeverShrinks(frames);
  assert.match(row(sessionId, "assistant").text, /^断开之前/u);
  const { outcome } = row(sessionId, "outcome");
  assert.match(outcome.text, /连接断开了/u);
  assert.equal(outcome.canContinue, false);
  await client.call("run.retry", { projectId, sessionId, messageId: outcome.retry, requestKey: "retry-cut" });
  await client.until(() => client.sessions.get(sessionId)?.busy === false && row(sessionId, "outcome") && !client.sessions.get(sessionId)?.rewriting, "再次断线");
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.ok(client.timeline(sessionId).filter((item: any) => item.kind === "assistant").length <= 1, "重试不能把上次的半截回答叠在一起");
});

test("密钥错误给出中文原因和设置入口，不说成任务暂停", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[fail 401]] 密钥错误");
  const { outcome } = await client.until(() => row(sessionId, "outcome"), "失败提示") as any;
  assert.match(outcome.text, /^API Key 无效或已过期/u);
  assert.match(outcome.text, /Incorrect API key provided/u, "保留原文供排查");
  assert.equal(outcome.settings, true);
  assert.ok(outcome.retry);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.notEqual(client.sessions.get(sessionId).recovery?.paused, true);
});

test("服务暂时报错时显示重试进度，成功后正常回答", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[fail 500 1]] 短暂故障");
  const { status } = await client.until(() => /正在重试/u.test(row(sessionId, "status")?.status.label ?? "") && row(sessionId, "status"), "重试进度") as any;
  assert.match(status.label, /^请求失败，正在重试（2\/\d+）$/u);
  const frames = await record(sessionId, async () => { await idle(sessionId); });
  assert.equal(row(sessionId, "assistant").text, "重试后的回答");
  assert.equal(row(sessionId, "outcome"), undefined);
  assert.ok(frames.every((frame) => frame.recovery === undefined));
});

test("达到长度上限时说明原因，可以继续", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[length]] 太长");
  const { outcome } = await client.until(() => row(sessionId, "outcome")?.outcome.canContinue && row(sessionId, "outcome"), "长度提示") as any;
  assert.match(outcome.text, /达到长度上限/u);
  assert.equal(row(sessionId, "assistant").text, "写到一半就到了上限");
});

test("退出前暂停任务，重新打开后可以继续", { timeout: 60_000 }, async () => {
  const sessionId = await start("[[long 400]] 暂停后继续");
  await client.until(() => row(sessionId, "assistant")?.text, "开始输出");
  await client.call("tasks.pause", {});
  const state = await client.until(() => { const value = client.sessions.get(sessionId); return value?.busy === false && value.recovery && value; }, "任务已暂停") as any;
  assert.equal(state.recovery.canContinue, true);
  assert.equal((await client.call("ping") as { running: boolean }).running, false);
  // 暂停后应用随即退出，后台不再接收这个连接的新任务。
  await assert.rejects(client.send(projectId, "退出途中的消息"), /exiting/u);
  await client.close();
  await reconnect(sessionId);
  await client.until(() => client.sessions.get(sessionId)?.recovery?.canContinue, "重新打开后仍可继续");
});

test("复制为分支保留父会话和历史，继续聊天不改变原记录", { timeout: 60_000 }, async () => {
  const parent = await start("分支原文");
  await idle(parent);
  const workspace = await desktop("duplicateSession", projectId, parent);
  const child = workspace.selectedSessionId;
  assert.ok(child && child !== parent);
  await client.call("session.open", { projectId, sessionId: child });
  await client.until(() => row(child, "user")?.user.text === "分支原文", "分支继承历史");
  await client.send(projectId, "分支追加", { sessionId: child });
  await client.until(() => row(child, "user")?.user.text === "分支追加", "分支收到新消息");
  await idle(child);
  await client.call("session.open", { projectId, sessionId: parent });
  assert.equal(row(parent, "user").user.text, "分支原文");
});

test("会话正被别处写入时，发送失败后立即说明占用方；对方退出后重试恢复", { timeout: 60_000 }, async () => {
  const parent = await start("占用前的问题");
  await idle(parent);
  const child = (await desktop("duplicateSession", projectId, parent)).selectedSessionId as string;
  await client.call("session.open", { projectId, sessionId: child });
  assert.equal((await client.until(() => client.sessions.get(child), "会话状态") as any).conflict, undefined);
  const owner = await leases();
  try {
    owner.acquire(child);
    await assert.rejects(client.send(projectId, "占用时的追问", { sessionId: child }), { code: "writer_conflict" });
    const { conflict }: any = await client.until(() => client.sessions.get(child).conflict && client.sessions.get(child), "占用状态");
    assert.deepEqual([conflict.sessionId, conflict.ownerPid, conflict.conflictKind], [child, process.pid, "external_writer"]);
    // 其他会话照常使用。
    await client.send(projectId, "不受影响的追问", { sessionId: parent });
    await client.call("session.open", { projectId, sessionId: parent });
    await idle(parent);
  } finally {
    owner.close();
  }
  await desktop("retryRuntime", projectId, child);
  await client.call("session.open", { projectId, sessionId: child });
  await client.until(() => !client.sessions.get(child).conflict, "占用解除");
  await client.send(projectId, "释放后的追问", { sessionId: child });
  await client.until(() => row(child, "user")?.user.text === "释放后的追问", "恢复后可以继续");
  await idle(child);
});

test("快速对话与主窗口各看各的会话，离开时互不影响", { timeout: 60_000 }, async () => {
  const main = await start("主窗口的问题");
  await idle(main);
  const receipt = await client.call("send", {
    projectId, text: "浮窗里的问题", messageId: randomUUID(), window: "quick", promptContext: "<front-app name=\"测试前台\"/>"
  });
  const quick = receipt.sessionId as string;
  await client.call("session.open", { projectId, sessionId: quick, window: "quick" });
  await idle(quick);
  // 回合结束后还会另发一次生成标题的请求，所以在全部请求里找。
  assert.ok(model.requests.some(({ input }: { input: unknown }) => /测试前台/u.test(JSON.stringify(input))), "前台上下文应随提问发给模型");
  assert.equal((await desktop("bootstrap")).selectedSessionId, main);
  // 主窗口的会话仍然打开着，可以继续重发完整时间线。
  await client.call("session.resync", { projectId, sessionId: main });

  // 两个窗口看同一个会话时，后打开的也要收到运行状态，只有都离开才停止推送。
  const seen = client.events.length;
  await client.call("session.open", { projectId, sessionId: quick });
  await client.until(() => client.events.slice(seen).some((event: any) => event.type === "session" && event.sessionId === quick), "主窗口收到会话状态");
  await assert.rejects(client.call("session.resync", { projectId, sessionId: main }), /尚未打开/u);
  await client.call("session.close", { projectId, sessionId: quick, window: "quick" });
  await client.call("session.resync", { projectId, sessionId: quick });
  await client.call("session.close", { projectId, sessionId: quick });
  await assert.rejects(client.call("session.resync", { projectId, sessionId: quick }), /尚未打开/u);
});

test("会话包从原生保存对话框导出，重新导入后可打开独立历史", { timeout: 60_000 }, async () => {
  const source = await start("导出再导入");
  await idle(source);
  const file = path.join(sandbox.root, "roundtrip.biny.json");
  const seen = client.events.length;
  const save = desktop("exportSession", projectId, source, "biny");
  const dialog = async (action: string, result: unknown) => {
    const request: any = await client.until(() => client.events.slice(seen).find((event: any) => event.type === "window" && event.action === action), action);
    await client.call("window.reply", { id: request.id, result });
  };
  await dialog("dialog.save", { canceled: false, filePath: file });
  await save;
  assert.ok(existsSync(file));
  const load = desktop("importSession", projectId);
  await dialog("dialog.open", { canceled: false, filePaths: [file] });
  const { selectedSessionId } = await load;
  assert.ok(selectedSessionId && selectedSessionId !== source);
  await client.call("session.open", { projectId, sessionId: selectedSessionId });
  await client.until(() => row(selectedSessionId, "user")?.user.text === "导出再导入", "导入的历史");
});

test("子代理卡片按修订读取，没有变化时不重发", { timeout: 90_000 }, async () => {
  assert.equal((await client.enableSubagents(projectId)).status, "committed");
  const sessionId = await start("[[task]]");
  const { task } = await client.until(() => row(sessionId, "task"), "子代理卡片") as any;
  assert.deepEqual([task.title, task.name], ["检查文档结构", "文档助手"]);
  await idle(sessionId);
  const query = { projectId, sessionId, taskRunId: row(sessionId, "task").task.taskRunId, name: "文档助手" };
  const header = await client.call("task.read", { ...query, summary: true }) as any;
  assert.equal(header.view.statusLabel, "已完成");
  assert.deepEqual(header.view.rows, []);
  assert.deepEqual(header.view.messages, []);
  const read = await client.call("task.read", query) as any;
  assert.equal(read.view.statusLabel, "已完成");
  assert.ok(read.view.rows.some((item: any) => item.kind === "assistant" && item.text));
  assert.deepEqual(await client.call("task.read", { ...query, revision: read.revision }), { revision: read.revision });
});

test("远程访问清除令牌和恢复默认中继使用显式 null", { timeout: 10_000 }, async () => {
  assert.equal((await desktop("remoteAccessStatus")).state, "disabled");
  assert.equal((await desktop("remoteAccessSetRelay", "https://relay.example.com")).officialRelay, false);
  assert.equal((await desktop("remoteAccessSetToken", "temporary")).hasToken, true);
  assert.equal((await desktop("remoteAccessSetToken", { $null: true })).hasToken, false);
  assert.equal((await desktop("remoteAccessSetRelay", { $null: true })).officialRelay, true);
});

test("隔离档案导入 ChatGPT 后通知对应项目，并可移除同步选择", { timeout: 30_000 }, async () => {
  const file = path.join(sandbox.root, "conversations.json");
  const exported = (...texts: string[]) => JSON.stringify([{ id: "one", title: "导入测试", current_node: `m${String(texts.length)}`,
    mapping: Object.fromEntries(texts.map((text, index) => [`m${String(index + 1)}`, { parent: index ? `m${String(index)}` : null, message: {
      id: `m${String(index + 1)}`, author: { role: index % 2 ? "assistant" : "user" }, create_time: 1791337600 + index, content: { content_type: "text", parts: [text] }
    } }])) }]);
  writeFileSync(file, exported("问题", "回答"));
  const seen = client.events.length;
  const preview = desktop("previewApplicationImport", "chatgpt");
  const request: any = await client.until(() => client.events.slice(seen).find((event: any) => event.action === "dialog.open"), "选择导出文件");
  await client.call("window.reply", { id: request.id, result: { canceled: false, filePaths: [file] } });
  const { id: previewId, items } = await preview;
  const history = await desktop("runApplicationImport", { projectId, previewId, itemIds: [items[0].id] });
  assert.equal(history.results[0].status, "imported");
  const snapshot = await desktop("applicationImports");
  assert.equal(snapshot.sync.selections[0].projectId, projectId);
  const changed: any = await client.until(() => client.events.slice(seen).find((event: any) => event.method === "applicationImportsChanged"), "通知导入结果");
  assert.deepEqual(changed.payload.projects, [{ projectId, sessionIds: [history.results[0].sessionId] }]);
  assert.equal((await desktop("setApplicationImportSync", true)).sync.enabled, true);
  const imported = history.results[0].sessionId as string;
  await client.call("session.open", { projectId, sessionId: imported });
  writeFileSync(file, exported("问题", "回答", "追问", "新的回答"));
  await desktop("syncApplicationImports");
  await client.until(() => row(imported, "assistant")?.text === "新的回答", "正在看的导入会话跟着来源更新");
  const cleared = await desktop("configureApplicationImportSync", { projectId, previewId, itemIds: [] });
  assert.equal(cleared.sync.hasSelection, false);
  assert.equal(cleared.sync.enabled, false);
});

test("独立工作树的会话：单独读取工作树状态，@ 文件按它自己的目录查找和读取", { timeout: 60_000 }, async () => {
  const gitDirectory = path.join(sandbox.project, ".git");
  const git = (...args: string[]): void => { execFileSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: sandbox.project, stdio: "ignore" }); };
  try {
    git("init", "-b", "main"); git("add", "."); git("commit", "-m", "init");
    const other = await start("不隔离");
    await idle(other);
    // 发送途中重新打开别的会话，新任务仍要落在自己的工作树里。
    const [{ sessionId }] = await Promise.all([
      client.send(projectId, "在工作树里", { isolated: true }) as Promise<{ sessionId: string }>,
      client.call("session.open", { projectId, sessionId: other })
    ]);
    await client.call("session.open", { projectId, sessionId });
    await idle(sessionId);
    const { checkout } = await client.until(() => client.sessions.get(sessionId)?.checkout && client.sessions.get(sessionId), "会话状态带上自己的目录") as any;
    const read = async () => (await client.call("worktree.read", { projectId, sessionId }) as any).status;
    const created = await read();
    assert.deepEqual([created.status, created.exists, created.dirty, created.unchanged], ["active", true, false, true]);
    writeFileSync(path.join(checkout, "只在工作树.md"), `开头${"长".repeat(40_000)}`);
    assert.equal((await read()).dirty, true);
    const [found] = await desktop("referenceSearch", projectId, "只在工作树", "file", null, { sessionId });
    assert.equal(found.label, "只在工作树.md");
    assert.deepEqual(await desktop("referenceSearch", projectId, "只在工作树", "file"), [], "项目目录里没有这个文件");
    assert.equal((await desktop("referenceSearch", projectId, "只在工作树", "file", null, null, sessionId)).length, 1);
    const resolved = await desktop("referenceResolve", projectId, found.uri, sessionId);
    assert.deepEqual([resolved.truncated, resolved.content.startsWith("开头长"), resolved.content.includes("\ufffd")], [true, true, false]);
    await assert.rejects(desktop("referenceResolve", projectId, found.uri), { code: "not_found" });
    await assert.rejects(desktop("referenceResolve", projectId, "biny://file/%"), { code: "not_found" });
    assert.deepEqual(await client.call("worktree.read", { projectId, sessionId: other }), {});
  } finally {
    rmSync(gitDirectory, { recursive: true, force: true });
  }
});

test("坏帧使适配器退出而不是错位继续；界面关闭管道后不残留", { timeout: 60_000 }, async () => {
  const broken = launch();
  await broken.call("hello", { protocol: 2 });
  await assert.rejects(broken.call("hello", { protocol: 999 }));
  await assert.rejects(broken.call("没有这个操作"));
  broken.child.stdin.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x7b]));
  await broken.exited;
  assert.equal(broken.child.signalCode, null);
  client.child.stdin.end();
  await client.exited;
  assert.deepEqual([client.child.exitCode, client.child.signalCode], [0, null]);
  await reconnect();
});
