import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentModel, ModelStreamEvent } from "../src/agent/core/types.js";
import { ToolExecutionCoordinator } from "../src/agent/toolExecutionCoordinator.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { runSubagentTask } from "../src/extensions/subagent.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { formatHashlineLine } from "../src/tools/file/hashline.js";
import { createToolRegistry } from "../src/tools/registry.js";
import type { ReadPageProvider, ReadPageRequest } from "../src/tools/types.js";
import { testModel } from "./helpers/model.js";

// Read 在每个回合和每个子代理里按编辑模式重建。这里走真实的构造路径，确认重建出来的 Read 仍然拿得到 readPage。
const limit = { timeout: 30_000 };
const modes = [["replace", false], ["hashline", true]] as const;

async function workspace(context: TestContext) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "go-read-page-routing-")));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent-state");
  context.after(async () => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(path.join(root, "file.txt"), "from disk\nsecond\n");
  const requests: ReadPageRequest[] = [];
  const readPage: ReadPageProvider = async request => {
    requests.push(request);
    return { content: "from go", lines: 1, hasMore: false };
  };
  return { root, requests, readPage };
}

const expected = (hashline: boolean, text: string) => hashline ? text.split("\n").map((line, index) => formatHashlineLine(line, index + 1)).join("\n") : text;

for (const [mode, hashline] of modes) {
  test(`回合的工具（${mode}）：有 readPage 时 Read 用它给的页，没有时读磁盘`, limit, async context => {
    const { root, requests, readPage } = await workspace(context);
    await ensureAgentDirs(root);
    const config = configSchema.parse({ ...defaultConfig, permission: { ...defaultConfig.permission, mode: "full-access" } });
    const recorder = new SessionRecorder(root, `routing-${mode}`);
    await recorder.recordAndFlush({ type: "user_message", content: "read" });
    const read = async (provider: ReadPageProvider | undefined) => {
      const runtime = { workspaceRoot: root, config, recorder, toolRegistry: createToolRegistry({ workspaceRoot: root, ignore: [] }), readPage: provider };
      const tools = new ToolExecutionCoordinator(runtime, new PermissionManager(config.permission), () => undefined).createAgentTools({ mode });
      const result = await tools.find(tool => tool.name === "Read")!.execute(`read-${String(requests.length)}-${String(provider !== undefined)}`, { path: "file.txt" });
      return (result.details as { content: string }).content;
    };
    assert.equal(await read(undefined), expected(hashline, "from disk\nsecond"));
    assert.deepEqual(requests, []);
    assert.equal(await read(readPage), expected(hashline, "from go"));
    assert.deepEqual(requests, [{ path: path.join(root, "file.txt"), startLine: 1, lineCount: 200 }]);
  });

  test(`子代理的工具（${mode}）：有 readPage 时 Read 用它给的页，没有时读磁盘`, limit, async context => {
    const { root, requests, readPage } = await workspace(context);
    const config = structuredClone(defaultConfig);
    config.chat.hashlineEdit = hashline;
    const run = async (provider: ReadPageProvider | undefined) => {
      let seen = "";
      let step = 0;
      const model: AgentModel = testModel({ provider: "synthetic", modelId: "synthetic", supportsTools: true,
        stream: async modelContext => {
          step += 1;
          if (step === 1) return events({ type: "tool-call", id: "read", name: "Read", arguments: { path: "file.txt" } }, "tool-calls");
          seen = JSON.stringify(modelContext.messages.findLast(message => message.role === "toolResult" && message.toolCallId === "read"));
          return events({ type: "text-delta", text: "done" }, "stop");
        }
      });
      const output = await runSubagentTask({
        workspaceRoot: root, config, readPage: provider,
        toolRegistry: createToolRegistry({ workspaceRoot: root, ignore: [] }, { ...config.web.search, enabled: false }),
        getModelSettings: () => ({ model, contextWindow: undefined })
      }, "read file.txt", undefined, "read-only");
      assert.equal(output, "done");
      return seen;
    };
    // 工具结果在消息里是 JSON 文本，内容里的引号和换行都被转义过。
    const inMessage = (text: string) => JSON.stringify(JSON.stringify(expected(hashline, text))).slice(1, -1);
    assert.ok((await run(undefined)).includes(inMessage("from disk\nsecond")));
    assert.deepEqual(requests, []);
    assert.ok((await run(readPage)).includes(inMessage("from go")));
    assert.deepEqual(requests, [{ path: path.join(root, "file.txt"), startLine: 1, lineCount: 200 }]);
  });
}

async function* events(event: ModelStreamEvent, reason: "tool-calls" | "stop"): AsyncGenerator<ModelStreamEvent> {
  yield { type: "start" };
  yield event;
  yield { type: "finish", reason };
}
