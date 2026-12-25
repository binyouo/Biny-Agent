import { z } from "zod";

export const relayUrlSchema = z.string().url().max(4096).refine((value) => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}, "浏览器仅支持不含凭据的 HTTP(S) 地址。");

/** 和扩展约定的通信版本。扩展报上来的不是这个版本时，要先重新加载才能用。 */
export const relayProtocolVersion = 3;

const browserId = z.string().uuid().optional();
const tabId = z.number().int().nonnegative().optional();
/** 不写 browserId 用会话上次用的浏览器，不写 tabId 用会话当前的标签。 */
export const relayTargetSchema = z.object({ browserId, tabId }).strict();
const ref = z.string().trim().min(1).max(2000);
export const relayBinarySchema = z.object({ mimeType: z.string().max(120), data: z.string().max(12 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/) });
export const relaySchemas = {
  status: z.object({}).strict(),
  tabs: z.object({ browserId }).strict(),
  open: z.object({ browserId, url: relayUrlSchema, show: z.boolean().optional() }).strict(),
  select: z.object({ browserId, tabId: z.number().int().nonnegative() }).strict(),
  close: relayTargetSchema,
  read: relayTargetSchema.extend({ mode: z.enum(["page", "text"]).optional(), ref: ref.optional(), interactive: z.boolean().optional(), maxCharacters: z.number().int().min(1000).max(100000).optional() }),
  evaluate: relayTargetSchema.extend({ code: z.string().trim().min(1).max(10000), ref: ref.optional() }),
  navigate: relayTargetSchema.extend({ url: relayUrlSchema }),
  back: relayTargetSchema,
  forward: relayTargetSchema,
  reload: relayTargetSchema,
  /** element 是元素显示的名称。编号看不出点的是什么，审批靠它识别付款一类的按钮。 */
  click: relayTargetSchema.extend({ ref, element: z.string().max(300).optional(), button: z.enum(["left", "right", "middle"]).optional(), double: z.boolean().optional(), modifiers: z.array(z.enum(["Alt", "Control", "Meta", "Shift"])).max(4).optional() }),
  hover: relayTargetSchema.extend({ ref }),
  fill: relayTargetSchema.extend({ ref, value: z.string().max(50000), append: z.boolean().optional(), submit: z.boolean().optional() }),
  press: relayTargetSchema.extend({ key: z.string().trim().min(1).max(60), ref: ref.optional() }),
  choose: relayTargetSchema.extend({ ref, values: z.array(z.string().max(1000)).min(1).max(50) }),
  drag: relayTargetSchema.extend({ from: ref, to: ref }),
  screenshot: relayTargetSchema.extend({ ref: ref.optional(), fullPage: z.boolean().optional(), width: z.number().int().min(1).max(7680).optional(), height: z.number().int().min(1).max(7680).optional(), mobile: z.boolean().optional() }),
  scroll: relayTargetSchema.extend({ ref: ref.optional(), direction: z.enum(["up", "down", "left", "right"]).optional(), amount: z.number().int().min(1).max(10000).optional() }),
  wait: relayTargetSchema.extend({ text: z.string().min(1).max(1000).optional(), textGone: z.string().min(1).max(1000).optional(), url: z.string().min(1).max(4096).optional(), selector: z.string().trim().min(1).max(2000).optional(), seconds: z.number().min(0.1).max(60).optional(), timeoutSeconds: z.number().min(1).max(60).optional() }),
  upload: relayTargetSchema.extend({ ref, files: z.array(z.object({ name: z.string().min(1).max(200).regex(/^[^/\\\x00]+$/), mimeType: z.string().max(120), data: relayBinarySchema.shape.data })).min(1).max(10) }),
  download: relayTargetSchema.extend({ url: relayUrlSchema }),
  console: relayTargetSchema.extend({ level: z.enum(["all", "errors", "network"]).optional(), limit: z.number().int().min(1).max(300).optional() }),
  dialog: relayTargetSchema.extend({ accept: z.boolean(), text: z.string().max(10000).optional() })
};
export type RelayMethod = keyof typeof relaySchemas;

/**
 * ready 已连接；not_installed 从没连接过；away 连接过，现在不在（浏览器没开、扩展被停用）；
 * outdated 连着的是旧版扩展；off 用户断开了连接。
 */
export const relayStateSchema = z.enum(["ready", "not_installed", "away", "outdated", "off"]);
export const relayStatusSchema = z.object({
  running: z.boolean(), connected: z.boolean(),
  browsers: z.array(z.object({ browserId: z.string().uuid(), browserName: z.string().trim().min(1).max(80) })).max(8),
  state: relayStateSchema.optional()
}).refine((value) => value.connected === (value.browsers.length > 0) && (!value.connected || value.running), "连接状态不完整。");
export type RelayStatus = z.infer<typeof relayStatusSchema>;
export type RelayState = z.infer<typeof relayStateSchema>;

export const relayTabSchema = z.object({
  id: z.number().int().nonnegative(), windowId: z.number().int(), url: relayUrlSchema, title: z.string().max(4096), active: z.boolean(),
  /** user 是用户自己的标签，self 是本会话开的，agent 是别的会话开的。 */
  owner: z.enum(["user", "self", "agent"]), current: z.boolean().optional(), group: z.string().max(200).optional()
});
/** 扩展执行一次操作后的回答。 */
export const relayAnswerSchema = z.object({
  ok: z.boolean(), text: z.string().max(400_000), code: z.string().max(60).optional(),
  tabId: z.number().int().nonnegative().optional(), url: z.string().max(65_536).optional(), title: z.string().max(65_536).optional(),
  mimeType: relayBinarySchema.shape.mimeType.optional(), data: relayBinarySchema.shape.data.optional()
});

/** 会改变网页或发出数据的操作。中途断开时不知道有没有生效，不能重试。 */
export function isRelayMutation(method: RelayMethod): boolean {
  return !["status", "tabs", "read", "screenshot", "wait", "console"].includes(method);
}

export class BrowserRelayError extends Error {
  constructor(readonly code: "unavailable" | "invalid" | "busy" | "unknown", message: string) { super(message); this.name = "BrowserRelayError"; }
}
