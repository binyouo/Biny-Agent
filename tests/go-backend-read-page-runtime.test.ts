import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AgentConfigStore } from "../src/config/store.js";
import { workspaceAgentDir } from "../src/config/paths.js";
import { configSchema, defaultConfig, type AgentConfig } from "../src/config/schema.js";
import { createCommandRuntime } from "../src/runtime/CommandRuntime.js";
import { formatHashlineLine } from "../src/tools/file/hashline.js";

// 从配置打开开关，经真正的运行时读文件：一次是模型回合里的 Read（按编辑模式重建的那个），一次是注册表里的 Read。
const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const posixOnly = { timeout: 60_000, skip: process.platform === "win32" && "uses a shell script as the server" };
const realBinary = process.env.BINY_GO_SERVER ? path.resolve(process.env.BINY_GO_SERVER) : undefined;
const fileText = "from disk\nsecond \"quoted\"\r\nthird\n";

/** command 是放进 sh 脚本里 exec 的命令。脚本每次启动往 started 追加一行，用来确认起过几个进程。 */
async function fixture(context: TestContext, command: string, readPage: boolean | undefined, hashline: boolean, remote = false, delegate = false) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-read-page-runtime-")));
  const root = path.join(base, "root");
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, "file.txt"), fileText);
  const started = path.join(base, "started");
  const binaryPath = path.join(base, "biny-server");
  await fs.writeFile(binaryPath, `#!/bin/sh\necho x >> '${started}'\nexec ${command.replaceAll("{base}", base)}\n`, { mode: 0o755 });
  const toolResults: string[] = [];
  // 假的模型服务：还没有工具结果时让模型调用 Read，有了就记下它并结束。
  const model = createServer((request, response) => { void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { tools?: unknown[]; messages: { role: string; content: unknown }[] };
    const result = body.messages.findLast(message => message.role === "tool");
    // delegate：主回合调用 Task，由子代理去读；只记子代理收到的 Read 结果。
    const worker = JSON.stringify(body.messages[0]?.content).includes("focused, bounded worker inside Biny");
    if (result && (!delegate || worker)) toolResults.push(typeof result.content === "string" ? result.content : JSON.stringify(result.content));
    const [name, args] = delegate && !worker ? ["Task", { task: "Read file.txt and report.", background: false }] : ["Read", { path: "file.txt" }];
    const delta = !Array.isArray(body.tools) || result ? { content: "done" }
      : { tool_calls: [{ index: 0, id: "read", type: "function", function: { name, arguments: JSON.stringify(args) } }] };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`${[{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" in delta ? "tool_calls" : "stop" }] }]
      .map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`);
  })().catch((error: unknown) => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const address = model.address();
  assert.ok(address && typeof address !== "string");
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(base, "agent");
  const config: AgentConfig = configSchema.parse({
    ...defaultConfig, agent: { ...defaultConfig.agent, toolExecutionMode: "direct" }, defaultModel: "local-test",
    goBackend: { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, readPage }, binaryPath },
    chat: { ...defaultConfig.chat, hashlineEdit: hashline },
    providers: { local: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${String(address.port)}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { "local-test": { provider: "local", model: "chat", contextWindow: 128_000, capabilities: { tools: true, reasoning: false, streaming: true } } },
    thinking: { ...defaultConfig.thinking, enabled: false },
    permission: { ...defaultConfig.permission, mode: "full-access", criticalAlwaysAsk: false },
    extensions: { ...defaultConfig.extensions, skills: [], subagent: { ...defaultConfig.extensions.subagent, enabled: delegate } },
    checkpoints: { enabled: false },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } },
    activity: { ...defaultConfig.activity, enabled: false }, heartbeat: { ...defaultConfig.heartbeat, enabled: false }
  });
  if (remote) {
    // 远程项目：本机目录里的绑定文件加上全局的主机登记。SSH 只在用到远程工具时才连接，这里不会用到。
    const hostId = "11111111-1111-4111-8111-111111111111";
    await fs.mkdir(path.join(base, "agent"), { recursive: true });
    await fs.writeFile(path.join(base, "agent/remote-hosts.json"), JSON.stringify({ version: 1, hosts: [{ id: hostId, name: "fixture", sshTarget: "fixture.invalid", source: "manual", createdAt: "2026-01-01T00:00:00.000Z" }] }));
    await fs.mkdir(path.join(root, ".biny"));
    await fs.writeFile(path.join(root, ".biny/remote-workspace.json"), JSON.stringify({ version: 1, hostId, path: "/srv/project" }));
  }
  const configStore: AgentConfigStore = { load: async () => structuredClone(config), save: async () => undefined };
  const runtime = await createCommandRuntime(root, { configStore });
  const lines = async (file: string) => (await fs.readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
  context.after(async () => {
    await runtime.close().catch(() => undefined);
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    await fs.rm(base, { recursive: true, force: true });
  });
  return {
    root, runtime,
    /** 跑一个真正的模型回合，返回模型收到的 Read 结果。 */
    turn: async () => {
      const outcome = await runtime.agent.runTask("Read file.txt", { emotionAnalysis: false, capabilitySelection: { tools: [delegate ? "Task" : "Read"], skills: "none" } });
      assert.equal(outcome.status, "completed");
      assert.equal(toolResults.length, 1, "模型应当恰好收到一次 Read 的结果");
      return toolResults[0]!;
    },
    starts: async () => (await lines(started)).length,
    requests: async () => (await lines(path.join(base, "requests"))).map(line => JSON.parse(line) as { params: Record<string, unknown> }),
    fallbacks: async () => await lines(path.join(workspaceAgentDir(root), "logs/go-backend.jsonl"))
  };
}

const fake = `'${process.execPath}' '${serverScript}' '${JSON.stringify({ readPage: { result: { content: "from go", lines: 1, hasMore: false } }, requestsFile: "{base}/requests" })}'`;
/** 工具结果在消息里是 JSON 文本。 */
const inMessage = (hashline: boolean, text: string) => JSON.stringify(hashline ? text.split("\n").map((line, index) => formatHashlineLine(line, index + 1)).join("\n") : text).slice(1, -1);

for (const hashline of [false, true]) {
  const mode = hashline ? "hashline" : "replace";
  test(`配置打开 readPage（${mode}）：回合里的 Read 和注册表里的 Read 都把页交给 Go，共用一个进程`, posixOnly, async context => {
    const { root, runtime, turn, starts, requests, fallbacks } = await fixture(context, fake, true, hashline);
    assert.equal(await starts(), 0, "没有读之前不启动进程");
    assert.ok((await turn()).includes(inMessage(hashline, "from go")));
    assert.match(JSON.stringify(await runtime.sessionCommand("ToolCall", { name: "Read", input: { path: "file.txt", lineCount: 1 } })), /from go/u);
    assert.deepEqual((await requests()).map(request => request.params), [
      { path: path.join(root, "file.txt"), startLine: 1, lineCount: 200 }, { path: path.join(root, "file.txt"), startLine: 1, lineCount: 1 }
    ]);
    assert.equal(await starts(), 1);
    await runtime.close();
    assert.deepEqual(await fallbacks(), []);
  });

  for (const [name, readPage] of [["关着", false], ["没写", undefined]] as const) {
    test(`配置里 readPage ${name}（${mode}）：回合里的 Read 读磁盘，不起进程`, posixOnly, async context => {
      const { runtime, turn, starts, fallbacks } = await fixture(context, fake, readPage, hashline);
      assert.ok((await turn()).includes(inMessage(hashline, "from disk\nsecond \"quoted\"\nthird")));
      assert.match(JSON.stringify(await runtime.sessionCommand("ToolCall", { name: "Read", input: { path: "file.txt" } })), /from disk/u);
      await runtime.close();
      assert.equal(await starts(), 0);
      assert.deepEqual(await fallbacks(), []);
    });
  }

  test(`配置打开 readPage（${mode}）：经 Task 派出的子代理的 Read 也把页交给 Go`, posixOnly, async context => {
    const { root, runtime, turn, requests } = await fixture(context, fake, true, hashline, false, true);
    assert.ok((await turn()).includes(inMessage(hashline, "from go")));
    assert.deepEqual((await requests()).map(request => request.params), [{ path: path.join(root, "file.txt"), startLine: 1, lineCount: 200 }]);
    await runtime.close();
  });

  // 回合里按编辑模式重建的 Read 读的是本机的数据目录（原有行为）。远程项目里它不能把页交给 Go。
  test(`远程项目（${mode}）：配置打开 readPage 时回合里的 Read 也不交给 Go，不起进程`, posixOnly, async context => {
    const { runtime, turn, starts, fallbacks } = await fixture(context, fake, true, hashline, true);
    assert.ok((await turn()).includes(inMessage(hashline, "from disk\nsecond \"quoted\"\nthird")));
    await runtime.close();
    assert.equal(await starts(), 0);
    assert.deepEqual(await fallbacks(), []);
  });

  test(`真实的 biny-server（${mode}）：回合里模型收到的 Read 结果在开关开着和关着时逐字节相同`, { ...posixOnly, skip: posixOnly.skip || (!realBinary && "没有设置 BINY_GO_SERVER") }, async context => {
    const on = await fixture(context, `'${realBinary!}'`, true, hashline);
    const off = await fixture(context, `'${realBinary!}'`, false, hashline);
    // durationMs 是协调器给每个工具结果加的耗时，每次运行都不同，不是 Read 的输出；其余按字节比较。
    const timeless = (text: string) => text.replace(/"durationMs":\d+/u, '"durationMs":0');
    const [withGo, withoutGo] = [await on.turn(), await off.turn()];
    assert.match(withGo, /"durationMs":\d+/u);
    assert.equal(timeless(withGo), timeless(withoutGo));
    assert.ok(withGo.includes(inMessage(hashline, "from disk\nsecond \"quoted\"\nthird")));
    await on.runtime.close();
    await off.runtime.close();
    // 进程只在第一次发请求时启动；没有回退记录说明这一页是 Go 给的。
    assert.equal(await on.starts(), 1);
    assert.deepEqual(await on.fallbacks(), []);
    assert.equal(await off.starts(), 0);
  });
}
