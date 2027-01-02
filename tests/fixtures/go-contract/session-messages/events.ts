// session-messages 样例的事件写法。只有输入，预期由 generate.ts 得到。
import type { MessagesCaseInput } from "../../../helpers/sessionMessagesCases.js";

export type Event = Record<string, unknown>;
export const history = "unsupported_invalid_history";
export const open = "unsupported_open_tool_call";

const link = (id?: string, parent?: string, slot?: string) => ({ messageId: id, parentMessageId: parent, slotId: slot });
export const user = (content: string, id?: string, parent?: string, slot?: string): Event => ({ type: "user_message", content, ...link(id, parent, slot) });
export const flat = (content: string, more: Event = {}): Event => ({ type: "assistant_message", content, ...more });
export const text = (value: string): Event => ({ type: "text", text: value });
export const part = (id: string, name = "Read"): Event => ({ type: "toolCall", id, name, arguments: { path: id } });
/** canonical 助手消息。parts 里的字符串是文字。 */
export const agent = (parts: (string | Event)[], id?: string, parent?: string, slot?: string): Event =>
  ({ type: "agent_message", ...link(id, parent, slot), message: { role: "assistant", content: parts.map(item => typeof item === "string" ? text(item) : item) } });
export const reply = (callId: string, id?: string, parent?: string): Event =>
  ({ type: "agent_message", ...link(id, parent), message: { role: "toolResult", toolCallId: callId, toolName: "Read", content: [text(`canonical ${callId}`)], isError: false } });
export const call = (toolCallId: string | undefined, more: Event = {}): Event => ({ type: "tool_call", tool: "Read", args: { path: toolCallId }, toolCallId, ...more });
export const result = (toolCallId: string | undefined, more: Event = {}): Event => ({ type: "tool_result", tool: "Read", toolCallId, result: `result ${String(toolCallId)}`, ...more });
export const skipped = (toolCallId: string, more: Event = {}): Event => result(toolCallId, { result: { status: "skipped" }, executionStatus: "cancelled", ...more });
export const execution = (toolCallId: string, more: Event = {}): Event => ({ type: "tool_execution", tool: "Read", toolCallId, sequence: 0, operationId: `op-${toolCallId}`, state: "succeeded", ...more });
export const change = { operation: "update", path: "a", committed: true, diff: "d" };
export const committed = (toolCallId: string, more: Event = {}): Event => execution(toolCallId, { state: "side_effect_committed", change, ...more });
export const select = (slotId: string, messageId: string): Event => ({ type: "message_version_selected", slotId, messageId });
export const interrupted = (content = "stopped"): Event => ({ type: "turn_interrupted", reason: "interrupted", content });
export const error: Event = { type: "error", message: "m" };
export const status: Event = { type: "turn_status", status: "completed", stopReason: "stop", steps: 1 };
export const audit = { auditOnly: true };
export const recovered = { recovered: true };
export const importSource = { importSource: { format: "codex", record: 1 } };

/** 从 first 起连续编号，都属于运行 run。 */
export const numbered = (events: Event[], first = 1, run = "r"): Event[] =>
  events.map((event, index) => ({ ...event, runtime: { eventId: `e${String(first + index)}`, eventSeq: first + index, runId: run, turnId: `t-${run}` } }));
/** 一个事件自己的 runtime。 */
export const at = (event: Event, eventSeq: number, more: Event = {}): Event => ({ ...event, runtime: { eventId: `e${String(eventSeq)}`, eventSeq, ...more } });

export const write = (events: (Event | string)[]) => events.map(event => typeof event === "string" ? event : JSON.stringify(event));
/** 接受的会话。 */
export const of = (...events: (Event | string)[]): MessagesCaseInput => ({ lines: write(events) });
export const refused = (goError: string, ...events: (Event | string)[]): MessagesCaseInput => ({ lines: write(events), goError });
