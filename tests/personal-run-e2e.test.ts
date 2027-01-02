/**
 * 后台运行的验收：主对话派出「订酒店」，后台会话按用户不在场执行，付款这一步停下来等授权，
 * 批准后接着做，同一类操作 30 分钟内不再问，做完的结论进通知队列等着贴回主对话。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { FileModelsStore, modelCatalogCacheKey } from "../src/llm/ModelsStore.js";
import { pendingPermission } from "../src/runtime/agentEvents.js";
import { createCommandRuntime, type CommandRuntime } from "../src/runtime/CommandRuntime.js";
import { InteractiveAgentRuntime } from "../src/runtime/InteractiveAgentRuntime.js";
import { writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { listPersonalNotices } from "../src/runtime/personalNotices.js";
import { listPersonalRuns, PersonalRunService } from "../src/runtime/personalRuns.js";
import { readSessionCatalogRecord } from "../src/session/catalog.js";
import { readSessionEvents } from "../src/session/events.js";
import { sessionFilePath } from "../src/session/store.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-run-e2e-"));
const oldAgentDir = process.env.BINY_AGENT_DIR;
process.env.BINY_AGENT_DIR = path.join(root, "global");
// 命令文本里同时有浏览器点击和付款字样，归入「购买、付款或预订」；实际只是 echo，不会碰浏览器。
const pay = (step: number) => `echo ${step} biny browser click e12 --element "Confirm and pay"`;
let step = 0;
const systems: string[] = [];
const provider = createServer((req, res) => { void (async () => {
  let source = "";
  for await (const chunk of req) source += String(chunk);
  const body = JSON.parse(source) as { messages: Array<{ role: string; content: unknown }>; tools?: unknown[] };
  const auxiliary = !body.tools?.length;
  if (!auxiliary) {
    systems.push(JSON.stringify(body.messages));
    // 模型收到任务后、第一步付款前，主对话切到了另一个项目。
    if (step === 0) await writePersonalMainPointer(path.join(root, "new-project"), "new-main");
  }
  const call = (id: string, command: string) => ({ tool_calls: [{ index: 0, id, type: "function", function: { name: "Bash", arguments: JSON.stringify({ command }) } }] });
  const delta = auxiliary ? { content: JSON.stringify({ skillIds: [] }) }
    : step === 0 ? call("pay-1", pay(1))
      : step === 1 ? call("pay-2", pay(2))
        : { content: "订好了：银座 Hotel A，周五一晚 1.8 万日元。" };
  if (!auxiliary) step += 1;
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end([{ choices: [{ index: 0, delta, finish_reason: null }] }, {
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" in delta ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  }, "[DONE]"].map(part => `data: ${typeof part === "string" ? part : JSON.stringify(part)}\n\n`).join(""));
})().catch(error => { res.writeHead(500); res.end(String(error)); }); });
await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
const address = provider.address();
assert.ok(address && typeof address !== "string");
let runtime: CommandRuntime | undefined;
let interactive: InteractiveAgentRuntime | undefined;
let service: PersonalRunService | undefined;
try {
  const workspace = path.join(root, "workspace");
  await mkdir(workspace);
  const config = configSchema.parse({ ...defaultConfig,
    defaultModel: "main",
    providers: { test: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { main: { provider: "test", model: "main-model", capabilities: { tools: true, reasoning: false, streaming: true } } },
    thinking: { ...defaultConfig.thinking, enabled: false },
    chat: { ...defaultConfig.chat, defaultToolSelection: "all" },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } },
    heartbeat: { ...defaultConfig.heartbeat, enabled: false },
    // 普通权限全部放行，只留个人助手的档位决定要不要先问。
    permission: { ...defaultConfig.permission, mode: "full-access" }
  });
  const sourceKey = modelCatalogCacheKey("test", config.providers.test!);
  await new FileModelsStore().write(sourceKey, { sourceKey, models: [
    { id: "main-model", displayName: "Main", provider: "test", contextWindow: 200_000, maxInputTokens: 200_000, maxOutputTokens: 8_000, capabilities: {}, reasoningEfforts: [] }
  ] });
  runtime = await createCommandRuntime(workspace, { configStore: { load: async () => config, save: async () => undefined } });
  const persistenceRoot = runtime.persistenceRoot;
  const mainFile = sessionFilePath(persistenceRoot, "personal-main-chat");
  await mkdir(path.dirname(mainFile), { recursive: true });
  await writeFile(mainFile, "");
  await writePersonalMainPointer(persistenceRoot, "personal-main-chat");
  interactive = new InteractiveAgentRuntime(runtime);
  const session = interactive;
  let notices = 0;
  service = new PersonalRunService({
    persistenceRoot: () => persistenceRoot,
    createRuntime: async () => session,
    canStart: () => true,
    onNotice: () => { notices += 1; },
    intervalMs: 10
  });
  service.start();

  const started = await service.dispatch({ title: "订周五东京的酒店", task: "订周五银座附近的酒店，每晚 2 万日元以内。", parentSessionId: "personal-main-chat" });
  assert.deepEqual((await readSessionCatalogRecord(persistenceRoot, started.sessionId))?.background, { kind: "run", sourceId: started.runId });

  // 付款这一步挂起等授权，运行记录标成在等。
  let waiting = pendingPermission(session.getSnapshot());
  for (let index = 0; index < 500 && !waiting; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    waiting = pendingPermission(session.getSnapshot());
  }
  assert.ok(waiting, "the payment step waits for the user's approval");
  assert.match(JSON.stringify(waiting), /30 分钟/u);
  for (let index = 0; index < 100 && (await listPersonalRuns())[0]?.status !== "waiting"; index += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await listPersonalRuns())[0]?.status, "waiting");
  assert.deepEqual(await listPersonalNotices(), [], "nothing is posted while it waits");

  session.answerPermission(waiting.requestId, { approved: true, scope: "once" });
  for (let index = 0; index < 500 && service.hasActiveWork(); index += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(service.hasActiveWork(), false);
  const [run] = await listPersonalRuns();
  assert.equal(run?.status, "completed");
  assert.equal(step, 3, "both payment steps ran and the model gave its final reply");
  const events = await readSessionEvents(sessionFilePath(persistenceRoot, started.sessionId));
  const results = events.filter(event => event.type === "tool_result");
  assert.equal(results.length, 2);
  assert.ok(results.every(event => event.type === "tool_result" && !JSON.stringify(event).includes("要先问你")), "the second payment step was not asked again");
  assert.match(systems[0] ?? "", /BACKGROUND RUN RULES/u, "the run follows the user's background rules");
  assert.match(systems[0] ?? "", /BACKGROUND RUN — You were dispatched/u);

  const [notice] = await listPersonalNotices();
  assert.deepEqual([notice?.key, notice?.kind, notice?.status, notice?.content], [`run:${started.runId}`, "task", "pending", "订好了：银座 Hotel A，周五一晚 1.8 万日元。"]);
  assert.equal(notices, 1);
  console.log("personal run e2e tests passed");
} finally {
  service?.stop();
  await interactive?.close().catch(() => undefined);
  if (!interactive) await runtime?.close().catch(() => undefined);
  await new Promise<void>(resolve => provider.close(() => resolve()));
  if (oldAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
  else process.env.BINY_AGENT_DIR = oldAgentDir;
  await rm(root, { recursive: true, force: true });
}
