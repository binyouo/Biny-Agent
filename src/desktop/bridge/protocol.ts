import { z } from "zod";
import { agentCapabilitySelectionSchema } from "../../agent/capabilitySelection.js";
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

export const bridgeOperations = {
  "hello": z.object({ protocol: z.number().int(), client: z.string().max(120).optional() }),
  "bootstrap": z.object({}).default({}),
  "ping": z.object({}).default({}),
  "shutdown": z.object({}).default({}),
  // 桌面接口按名称调用，参数顺序与 DesktopApi 相同，由同一份处理函数校验。
  "desktop": z.object({ method: z.string().refine((value): value is keyof typeof desktopIpc => Object.hasOwn(desktopIpc, value), "未知的桌面接口。"), args: z.array(z.unknown()).max(12).default([]) }),
  "window.reply": z.object({ id, result: z.unknown().optional(), error: z.string().max(4_000).optional() }),
  "window.appearance": z.object({ dark: z.boolean() }),
  "session.open": session.extend({ paged: z.boolean().optional() }),
  "session.close": session,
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
  "render.diagram": z.union([
    z.object({ language: z.enum(["mermaid", "infographic"]), code: z.string().trim().min(1).max(64_000), dark: z.boolean() }),
    z.object({ language: z.literal("math"), dark: z.boolean(), formulas: z.array(z.object({
      tex: z.string().min(1).max(4096), size: z.number().min(6).max(96), display: z.boolean()
    })).min(1).max(32) })
  ]),
  "highlight": z.object({ code: z.string().max(1_000_000), language: z.string().max(60).optional(), path: z.string().max(4_000).optional() }),
  "send": project.extend({
    sessionId: id.optional(), text: prompt, attachments: z.array(attachment).max(20).default([]),
    messageId: id, delivery: z.enum(["steer", "queue"]).optional(), expectedRunId: id.optional(),
    memory: chatPersonalizationSchema.optional(), capabilities: agentCapabilitySelectionSchema.optional(), fastMode: z.boolean().optional()
  }),
  "send.verify": project.extend({ sessionId: id.optional(), messageId: id }),
  "run.stop": session.extend({ runId: id }),
  "run.resume": session,
  "run.retry": session.extend({ messageId: id, requestKey: id }),
  "run.edit": session.extend({ messageId: id, text: prompt, attachments: z.array(attachment).max(20).default([]), requestKey: id }),
  "permission.resolve": session.extend({
    requestId: id, decision: z.enum(["once", "always", "deny"]), message: z.string().max(500).optional(), confirmation: z.string().max(16).optional()
  }),
  "question.answer": session.extend({ runId: id, toolCallId: id, response: userInputResponseSchema }),
  "composer.catalog": project,
  "attachment.add": project.extend({ path: z.string().min(1).max(4_000), name: z.string().max(240).optional(), consume: z.boolean().optional() }),
  "attachment.thumbnail": project.extend({ path: z.string().min(1).max(2_000) }),
  "draft.save": z.object({ key: z.string().min(1).max(1_100), draft: draft.optional() }),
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
  code: "invalid_request" | "unknown_operation" | "protocol_mismatch" | "overloaded" | "outcome_unknown" | "writer_conflict" | "failed";
  message: string;
}
