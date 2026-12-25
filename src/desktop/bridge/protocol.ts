import path from "node:path";
import { z } from "zod";
import { agentCapabilitySelectionSchema } from "../../agent/capabilitySelection.js";
import { deliveryOptionsSchema } from "../../git/autoDelivery.js";
import { userInputResponseSchema } from "../../runtime/userInput.js";
import { chatPersonalizationSchema } from "../electron/main/settingsSaveInputSchema.js";
import { bridgeDesktopIpc as desktopIpc } from "./nativeIpc.js";

/** 两端必须一致；不一致时界面提示重新安装，不猜测字段含义。 */
export const bridgeProtocolVersion = 2;

const id = z.string().min(1).max(512);
const project = z.object({ projectId: id });
const session = project.extend({ sessionId: id });
// 历史记录中的调用编号可能只在当前回合内唯一。
const item = session.extend({ itemId: id, turn: id.optional(), task: id.optional(), attemptId: id.optional() });
const attachment = z.object({ name: z.string().max(240), path: z.string().max(2_000), mimeType: z.string().max(200), size: z.number().int().nonnegative() });
const prompt = z.string().min(1).max(1_000_000);
const draft = z.object({ text: z.string().max(1_000_000), attachments: z.array(attachment).max(20).default([]) });
const provider = z.object({
  providerType: z.string().min(1).max(60),
  providerAlias: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/u, "服务名只能包含字母、数字、点、横线和下划线。"),
  protocol: z.enum(["anthropic", "openai-compatible"]).optional(),
  baseUrl: z.string().trim().url("端点必须是完整的网址。").refine((value) => /^https?:/u.test(value), "端点必须以 http 或 https 开头。").optional(),
  model: z.string().trim().min(1, "请填写模型 ID。").max(200),
  displayName: z.string().trim().max(120).optional(),
  apiKey: z.string().trim().max(16_000).regex(/^[\x21-\x7e]*$/u, "密钥只能包含英文字符和符号，请检查是否多复制了内容。").optional()
});

const remoteWindow = z.string().regex(/^[A-Za-z0-9-]{1,64}$/u);

export type BridgeViewWindow = "main" | "quick";
const viewWindow = z.enum(["main", "quick"]).default("main");

export const bridgeOperations = {
  "hello": z.object({ protocol: z.number().int(), client: z.string().max(120).optional() }),
  "bootstrap": z.object({}).default({}),
  "ping": z.object({}).default({}),
  /** 主窗口已关闭，应用可能仍在后台运行。 */
  "window.closed": z.object({}).default({}),
  /** 退出前暂停正在运行的任务，进度保留在会话里。 */
  "tasks.pause": z.object({}).default({}),
  "shutdown": z.object({}).default({}),
  // 桌面接口按名称调用，参数顺序与 DesktopApi 相同，由同一份处理函数校验。
  "desktop": z.object({ method: z.string().refine((value): value is keyof typeof desktopIpc => Object.hasOwn(desktopIpc, value), "未知的桌面接口。"), args: z.array(z.unknown()).max(12).default([]) }),
  "window.reply": z.object({ id, result: z.unknown().optional(), error: z.string().max(4_000).optional() }),
  "window.appearance": z.object({ dark: z.boolean() }),
  // window 指明由哪个窗口打开。每个窗口同时只看一个会话，省略时是主窗口。
  "session.open": session.extend({ paged: z.boolean().optional(), window: viewWindow }),
  "session.close": session.extend({ window: viewWindow }),
  // 从终端接着看会话：把目录登记为项目，再由界面照常打开会话。
  "session.handoff": z.object({ path: z.string().min(1).max(4_000).refine((value) => path.isAbsolute(value), "需要绝对路径。"), sessionId: id }),
  "session.resync": session,
  "session.earlier": session.extend({ target: id.optional() }),
  // task 指明条目在哪个子代理的记录里，省略时是主时间线。
  "activity.summary": session.extend({ anchor: id }),
  "item.detail": item,
  "item.widget": item.extend({ dark: z.boolean() }),
  "render.pattern": z.object({ code: z.string().min(1).max(64_000), dark: z.boolean() }),
  "item.images": item,
  "item.output": item,
  "task.read": session.extend({ taskRunId: id, summary: z.boolean().optional(), attemptId: id.optional(), name: z.string().max(200), revision: z.string().max(100).optional() }),
  "turn.text": session.extend({ turn: id, side: z.enum(["user", "assistant"]), format: z.enum(["markdown", "plain"]) }),
  "change.read": session.extend({ path: z.string().min(1).max(4000), revision: id, offset: z.number().int().nonnegative() }),
  "turn.trace": session.extend({ turn: id }),
  "message.version": session.extend({ messageId: id, direction: z.enum(["prev", "next"]) }),
  "message.react": session.extend({ messageId: id, emoji: z.string().min(1).max(32), remove: z.boolean() }),
  // 用当前规则在本机试测一段文字，内容不保存也不外发。省略文字时只返回样例。
  "privacy.preview": z.object({ text: z.string().max(20_000).default("") }),
  "render.diagram": z.union([
    // network 只在用户点按加载图标后为真。
    z.object({ language: z.enum(["mermaid", "infographic"]), code: z.string().trim().min(1).max(64_000), dark: z.boolean(), network: z.boolean().optional() }),
    z.object({ language: z.literal("math"), dark: z.boolean(), formulas: z.array(z.object({
      tex: z.string().min(1).max(4096), size: z.number().min(6).max(96), display: z.boolean()
    })).min(1).max(32) })
  ]),
  "highlight": z.object({ code: z.string().max(1_000_000), language: z.string().max(60).optional(), path: z.string().max(4_000).optional() }),
  "send": project.extend({
    sessionId: id.optional(), text: prompt, attachments: z.array(attachment).max(20).default([]),
    messageId: id, delivery: z.enum(["steer", "queue"]).optional(), expectedRunId: id.optional(),
    memory: chatPersonalizationSchema.optional(), capabilities: agentCapabilitySelectionSchema.optional(), fastMode: z.boolean().optional(),
    // 新任务在独立工作树里执行。由发送请求说明，不依赖后台记住的草稿。
    isolated: z.boolean().default(false),
    // 快速对话新建会话时还没有视图可查，由界面说明来自哪个窗口。
    window: viewWindow,
    // 快速对话附带的前台应用内容，只进入这一轮的提示。
    promptContext: z.string().max(30_000).optional()
  }),
  "send.verify": project.extend({ sessionId: id.optional(), messageId: id }),
  "run.stop": session.extend({ runId: id }),
  "run.resume": session,
  "run.retry": session.extend({ messageId: id, requestKey: id, fastMode: z.boolean().optional() }),
  "run.edit": session.extend({
    messageId: id, text: prompt, attachments: z.array(attachment).max(20).default([]), requestKey: id,
    capabilities: agentCapabilitySelectionSchema.optional(), fastMode: z.boolean().optional()
  }),
  "permission.resolve": session.extend({
    requestId: id, decision: z.enum(["once", "always", "deny"]), message: z.string().max(500).optional(), confirmation: z.string().max(16).optional()
  }),
  "question.answer": session.extend({ runId: id, toolCallId: id, response: userInputResponseSchema }),
  "composer.catalog": project,
  // 本地改动读得快，PR 要访问网络，分成两次读取，互不等待。
  "git.changes": project.extend({ sessionId: id.optional() }),
  "git.pull": project.extend({ sessionId: id.optional() }),
  "worktree.read": session,
  "delivery.read": session,
  "delivery.start": session.extend({ options: deliveryOptionsSchema }),
  "delivery.update": session.extend({ options: deliveryOptionsSchema }),
  "delivery.stop": session,
  "attachment.add": project.extend({ path: z.string().min(1).max(4_000), name: z.string().max(240).optional(), consume: z.boolean().optional() }),
  "attachment.thumbnail": project.extend({ path: z.string().min(1).max(2_000) }),
  "draft.save": z.object({ key: z.string().min(1).max(1_100), draft: draft.optional() }),
  // 远程窗口的连接留在适配器里。会话操作沿用 session.open、send 等，项目编号写成 remote:<窗口>:<主机上的项目>。
  "remote.connect": z.object({ window: remoteWindow, link: z.string().min(1).max(4_000) }),
  "remote.disconnect": z.object({ window: remoteWindow }),
  "remote.request": z.object({ window: remoteWindow, input: z.discriminatedUnion("method", [
    z.object({ method: z.literal("projects") }),
    z.object({ method: z.literal("sessions"), projectId: id, cursor: z.string().max(2_048).optional() }),
    z.object({ method: z.literal("create"), projectId: id })
  ]) }),
  // 电脑画面的请求按到达顺序逐条发出，不等前一条的回复；带 key 的回复和失败原因以事件送回。
  "remote.screen": z.object({ window: remoteWindow, requests: z.array(z.object({
    key: z.number().int().optional(), input: z.object({ method: z.string().startsWith("screen.") }).loose()
  })).min(1).max(512) }),
  "remote.page": z.object({}).default({}),
  "provider.list": project,
  "provider.test": project.extend({ provider }),
  "provider.save": project.extend({ provider }),
  "provider.remove": project.extend({ providerAlias: id })
} as const;

export type BridgeOperation = keyof typeof bridgeOperations;
export type BridgeInput<Operation extends BridgeOperation> = z.infer<(typeof bridgeOperations)[Operation]>;
export type BridgeProviderInput = z.infer<typeof provider>;
export type BridgeDraft = z.infer<typeof draft>;

export const bridgeRequestSchema = z.object({
  id: z.number().int().positive(),
  op: z.string().max(60),
  params: z.unknown().optional()
});

export interface BridgeFailure {
  code: "invalid_request" | "unknown_operation" | "protocol_mismatch" | "overloaded" | "outcome_unknown" | "writer_conflict" | "not_found" | "failed";
  message: string;
}
