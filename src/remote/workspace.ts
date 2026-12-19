import { z } from "zod";

const tabId = z.string().uuid();
const terminalId = z.string().uuid();
const point = { x: z.number().min(0).max(1), y: z.number().min(0).max(1) };
const size = { cols: z.number().int().min(10).max(400), rows: z.number().int().min(2).max(200) };
const url = z.string().url().max(8192).regex(/^https?:\/\//iu);
export const browserCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("view"), tabId: tabId.optional(), hash: z.string().max(64).optional() }).strict(),
  z.object({ type: z.enum(["take", "release"]) }).strict(),
  z.object({ type: z.literal("new"), url: url.optional() }).strict(),
  z.object({ type: z.literal("navigate"), tabId, url }).strict(),
  z.object({ type: z.enum(["close", "back", "forward", "reload"]), tabId }).strict(),
  z.object({ type: z.literal("click"), tabId, ...point, clicks: z.number().int().min(1).max(2).optional() }).strict(),
  z.object({ type: z.literal("scroll"), tabId, ...point, dx: z.number().int().min(-5000).max(5000), dy: z.number().int().min(-5000).max(5000) }).strict(),
  z.object({ type: z.literal("text"), tabId, text: z.string().min(1).max(8192) }).strict(),
  z.object({ type: z.literal("key"), tabId, key: z.enum(["Enter", "Backspace", "Tab", "Escape"]) }).strict()
]);
export const terminalCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("list") }).strict(),
  z.object({ type: z.literal("create"), ...size }).strict(),
  z.object({ type: z.literal("read"), terminalId, sequence: z.number().int().nonnegative().optional() }).strict(),
  z.object({ type: z.literal("write"), terminalId, data: z.string().min(1).max(16384) }).strict(),
  z.object({ type: z.literal("resize"), terminalId, ...size }).strict(),
  z.object({ type: z.literal("close"), terminalId }).strict()
]);

export type BrowserCommand = z.infer<typeof browserCommand>;
export type TerminalCommand = z.infer<typeof terminalCommand>;
export interface WorkspacePeer {
  browser(command: BrowserCommand): Promise<unknown>;
  terminal(command: TerminalCommand): Promise<unknown>;
  close(): void;
}
