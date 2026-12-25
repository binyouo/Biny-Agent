import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { APICallError } from "ai";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentSession } from "../src/agent/AgentSession.js";
import type { AgentMessage, ModelStreamEvent } from "../src/agent/core/types.js";
import { attachmentRoot, readAttachment, saveAttachment } from "../src/attachments/store.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { ImageRejectionMemory } from "../src/agent/context/visionProjection.js";
import { ProviderRegistry } from "../src/llm/ProviderRuntime.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";

const selections = [
  { name: "未配置", alias: undefined, flag: undefined, enabled: false },
  { name: "旧配置", alias: "eyes", flag: undefined, enabled: true },
  { name: "开启", alias: "eyes", flag: true, enabled: true },
  { name: "关闭并保留选择", alias: "eyes", flag: false, enabled: false }
];
for (const vision of [true, false, undefined]) for (const selection of selections) {
  test(`视觉辅助只补足主模型的图片能力 vision=${vision} ${selection.name}`, async context => {
    const { enabled } = selection;
    const root = await mkdtemp(path.join(os.tmpdir(), "biny-vision-routing-"));
    await ensureAgentDirs(root);
    const config = configSchema.parse({ ...defaultConfig,
      defaultModel: "primary", visionModel: selection.alias, visionModelEnabled: selection.flag,
      providers: { local: { type: "openai-compatible", baseUrl: "https://model.invalid/v1", requiresApiKey: false } },
      models: {
        primary: { provider: "local", model: "primary", capabilities: { vision } },
        eyes: { provider: "local", model: "eyes", capabilities: { vision: true } }
      },
      context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } }
    });
    const requests: AgentMessage[][] = [];
    const visionRequests: AgentMessage[][] = [];
    const primary = testModel({ ...new ProviderRegistry(config).createModelSettings("primary").model,
      stream: async modelContext => {
        requests.push(structuredClone(modelContext.messages));
        return (async function* (): AsyncGenerator<ModelStreamEvent> {
          yield { type: "text-delta", text: "Inspected" }; yield { type: "finish", reason: "stop" };
        })();
      }
    });
    const eyes = testModel({ provider: "test", modelId: "eyes", stream: async modelContext => {
      visionRequests.push(structuredClone(modelContext.messages));
      return (async function* (): AsyncGenerator<ModelStreamEvent> {
        yield { type: "text-delta", text: "A blue square" }; yield { type: "finish", reason: "stop" };
      })();
    } });
    context.mock.method(ProviderRegistry.prototype, "createModelSettings", (alias: string) => {
      assert.equal(alias, "eyes", "只允许已配置的独立视觉请求");
      return { model: eyes, contextWindow: undefined };
    });
    const agent = new AgentSession({ workspaceRoot: root, attachmentRoot: attachmentRoot(root), config, model: primary,
      toolRegistry: new ToolRegistry(), permissionManager: new PermissionManager(config.permission), recorder: new SessionRecorder(root) });
    try {
      const reference = await saveAttachment(root, "square.png", "image/png", Buffer.from("pixels"));
      const attachment = await readAttachment(root, reference);
      assert.ok(attachment);
      await agent.initialize();
      const outcome = await agent.runTask("Describe the picture", { attachments: [attachment] });
      assert.equal(outcome.status, "completed", outcome.error);
      assert.equal(requests.length, 1);
      const parts = requests[0]!.flatMap(message => typeof message.content === "string" ? [] : message.content);
      const described = enabled && vision === false;
      assert.equal(parts.some(part => part.type === "image"), vision !== false, "能力未知时照常发送用户的图片");
      assert.equal(JSON.stringify(requests[0]).includes("A blue square"), described);
      assert.equal(JSON.stringify(requests[0]).includes("no vision model is enabled"), !enabled && vision === false, "没有视觉模型时如实说明看不到图片");
      assert.equal(visionRequests.length, described ? 1 : 0);
      assert.equal((await readAttachment(root, reference))?.data, attachment.data, "识图不能改写原附件");
    } finally { await agent.close(); await removeTestRoot(root, { recursive: true, force: true }); }
  });
}

async function rejectionRun(error: string | APICallError, options: { eyes?: "works" | "fails"; vision?: boolean; alwaysFail?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-vision-rejection-"));
  await ensureAgentDirs(root);
  const config = configSchema.parse({ ...defaultConfig,
    defaultModel: "primary", visionModel: options.eyes ? "eyes" : undefined,
    providers: { local: { type: "openai-compatible", baseUrl: "https://model.invalid/v1", requiresApiKey: false } },
    models: {
      primary: { provider: "local", model: "primary", capabilities: { vision: options.vision } },
      eyes: { provider: "local", model: "eyes", capabilities: { vision: true } }
    },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } }
  });
  const imageCounts: number[] = [];
  const bodies: string[] = [];
  const primary = testModel({ ...new ProviderRegistry(config).createModelSettings("primary").model,
    stream: async context => {
      const count = context.messages.flatMap(message => typeof message.content === "string" ? [] : message.content).filter(part => part.type === "image").length;
      imageCounts.push(count);
      bodies.push(JSON.stringify(context.messages));
      if (count || options.alwaysFail) throw typeof error === "string" ? new Error(error) : error;
      return (async function* (): AsyncGenerator<ModelStreamEvent> {
        yield { type: "text-delta", text: "Done" }; yield { type: "finish", reason: "stop" };
      })();
    }
  });
  const eyes = testModel({ provider: "test", modelId: "eyes", stream: async () => {
    if (options.eyes === "fails") throw new Error("vision offline");
    return (async function* (): AsyncGenerator<ModelStreamEvent> {
      yield { type: "text-delta", text: "A blue square" }; yield { type: "finish", reason: "stop" };
    })();
  } });
  const agent = new AgentSession({ workspaceRoot: root, attachmentRoot: attachmentRoot(root), config, model: primary,
    toolRegistry: new ToolRegistry(), permissionManager: new PermissionManager(config.permission), recorder: new SessionRecorder(root) });
  const mocked = mock.method(ProviderRegistry.prototype, "createModelSettings", () => ({ model: eyes, contextWindow: undefined }));
  const attachment = (await readAttachment(root, await saveAttachment(root, "square.png", "image/png", Buffer.from("pixels"))))!;
  await agent.initialize();
  return { agent, imageCounts, bodies, attachment,
    async close() { mocked.mock.restore(); await agent.close(); await removeTestRoot(root, { recursive: true, force: true }); } };
}

test("模型拒绝图片后只去掉图片重试一次，并在本次会话里记住", async () => {
  for (const eyes of [undefined, "works"] as const) {
    const run = await rejectionRun("This model does not support image input", { eyes });
    try {
      const first = await run.agent.runTask("Describe the picture", { attachments: [run.attachment] });
      assert.equal(first.status, "completed", first.error);
      assert.deepEqual(run.imageCounts, [1, 0]);
      assert.match(run.bodies[1]!, eyes ? /A blue square/u : /no vision model is enabled/u);
      const second = await run.agent.runTask("And now?");
      assert.equal(second.status, "completed", second.error);
      assert.deepEqual(run.imageCounts, [1, 0, 0], "历史里的图片不再触发同样的失败");
    } finally { await run.close(); }
  }
});

test("错误没有提到图片时，去掉图片仍失败就恢复发送图片", async () => {
  const badRequest = new APICallError({ message: "invalid parameter", url: "https://model.invalid", requestBodyValues: {}, statusCode: 400 });
  const run = await rejectionRun(badRequest, { alwaysFail: true });
  try {
    assert.equal((await run.agent.runTask("Describe", { attachments: [run.attachment] })).status, "failed");
    assert.deepEqual(run.imageCounts, [1, 0]);
    await run.agent.runTask("Again", { attachments: [run.attachment] });
    assert.equal(run.imageCounts[2], 1, "图片不是失败原因，不能让模型一直看不到图片");
  } finally { await run.close(); }
});

test("单张图片不合格只影响当前一轮，之后的图片照常发送", async () => {
  const tooLarge = new APICallError({ message: "messages.0.content.1.image.source.base64: image exceeds 5 MB maximum", url: "https://model.invalid", requestBodyValues: {}, statusCode: 400 });
  const run = await rejectionRun(tooLarge);
  try {
    const first = await run.agent.runTask("Describe", { attachments: [run.attachment] });
    assert.equal(first.status, "completed", first.error);
    assert.deepEqual(run.imageCounts, [1, 0]);
    await run.agent.runTask("Try this one", { attachments: [run.attachment] });
    assert.ok(run.imageCounts[2]! > 0, "模型能看图，下一轮要重新发送图片");
  } finally { await run.close(); }
});

test("只有明确表示模型不支持图片的错误才在整个会话里记住", () => {
  const remembered = (error: string, status?: number): boolean => {
    const memory = new ImageRejectionMemory();
    memory.requestFailed("m", true, error, status);
    memory.startRun();
    return memory.has("m");
  };
  for (const error of [
    "This model does not support image input", "The model doesn't support images.", "Image input is not supported for this model",
    "Invalid content type. image_url is only supported by certain models.", "unknown variant `image_url`, expected `text`",
    "At most 0 image(s) may be provided in one request.", "glm-text is not a multimodal model", "Vision is not enabled for this model",
    "该模型不支持图片输入", "当前模型暂不支持视觉理解", "图像输入不支持"
  ]) assert.equal(remembered(error, 400), true, error);
  for (const error of [
    "image exceeds 5 MB maximum", "Could not process image", "Too many images in request", "Unsupported image format", "image/heic is not supported",
    "This model does not support images larger than 8000 pixels", "The model does not support more than 20 images", "不支持的图片格式", "模型不支持超过 10MB 的图片",
    "The requested capacity is not provisioned", "API revision is not supported", "invalid parameter"
  ]) assert.equal(remembered(error, 400), false, error);
  assert.equal(remembered("This model does not support image input", 429), false);
});

test("无关错误不触发去图重试", async () => {
  const limited = new APICallError({ message: "image quota exceeded", url: "https://model.invalid", requestBodyValues: {}, statusCode: 429, isRetryable: false });
  const run = await rejectionRun(limited);
  try {
    assert.equal((await run.agent.runTask("Describe", { attachments: [run.attachment] })).status, "failed");
    assert.deepEqual(run.imageCounts, [1]);
  } finally { await run.close(); }
});

test("视觉模型识别失败时给出说明而不是中断对话", async () => {
  const run = await rejectionRun("unused", { eyes: "fails", vision: false });
  try {
    const outcome = await run.agent.runTask("Describe", { attachments: [run.attachment] });
    assert.equal(outcome.status, "completed", outcome.error);
    assert.deepEqual(run.imageCounts, [0]);
    assert.match(run.bodies[0]!, /vision model could not describe it/u);
  } finally { await run.close(); }
});
