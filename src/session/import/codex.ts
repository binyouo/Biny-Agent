import type { AgentAssistantMessage } from "../../agent/core/types.js";
import type { SessionEvent, SessionImportSource } from "../recorder.js";
import { createImportedMessageIdentity } from "./identity.js";

interface CodexContentPart { type?: string; text?: string }
interface CodexReasoningSummaryPart { type?: string; text?: string }
interface CodexMessagePayload {
  id?: string;
  parent_id?: string;
  type?: string;
  role?: string;
  content?: CodexContentPart[];
  name?: string;
  call_id?: string;
  arguments?: unknown;
  input?: unknown;
  output?: unknown;
  summary?: CodexReasoningSummaryPart[];
}
interface CodexLine { type?: string; timestamp?: string; payload?: CodexMessagePayload }

export function codexLinesToBinyEvents(lines: readonly unknown[]): SessionEvent[] {
  const events: SessionEvent[] = [];
  const toolNameByCallId = new Map<string, string>();
  const callCounts = new Map<string, number>();
  const resultCounts = new Map<string, number>();
  for (const line of lines) {
    if (!isRecord(line) || line.type !== "response_item" || !isRecord(line.payload)) continue;
    const payload = line.payload;
    if (typeof payload.call_id !== "string" || !payload.call_id) continue;
    const counts = payload.type === "function_call" || payload.type === "custom_tool_call" ? callCounts
      : payload.type === "function_call_output" || payload.type === "custom_tool_call_output" ? resultCounts : undefined;
    if (counts) counts.set(payload.call_id, (counts.get(payload.call_id) ?? 0) + 1);
  }
  const identity = createImportedMessageIdentity();
  const pendingReasoning: Array<{ text: string; time?: string; importSource: SessionImportSource; eventIndex: number }> = [];
  const consumeReasoning = (): string | undefined => {
    const text = pendingReasoning.map((record) => record.text).join("\n");
    pendingReasoning.length = 0;
    return nonEmpty(text);
  };
  const flushReasoning = (): void => {
    const first = pendingReasoning[0];
    if (!first) return;
    const suffix = events.splice(first.eventIndex);
    let cursor = 0;
    for (const { text, time, importSource, eventIndex } of pendingReasoning) {
      while (cursor < eventIndex - first.eventIndex) events.push(suffix[cursor++]!);
      const linked = identity();
      events.push({ type: "agent_message", ...linked, time, importSource,
        message: { role: "assistant", content: [{ type: "reasoning", text }] } });
      events.push({ type: "assistant_message", ...linked, content: "", reasoningContent: text, time, importSource });
    }
    while (cursor < suffix.length) events.push(suffix[cursor++]!);
    pendingReasoning.length = 0;
  };
  for (const [index, line] of lines.entries()) {
    if (!isRecord(line)) continue;
    const codex = line as CodexLine;
    if (codex.type !== "response_item") continue;
    const payload = codex.payload;
    if (!isRecord(payload)) continue;
    const time = typeof codex.timestamp === "string" ? codex.timestamp : undefined;
    const importSource: SessionImportSource = { format: "codex", record: index + 1,
      messageId: payload.type === "message" ? nonEmpty(payload.id) : undefined,
      parentMessageId: payload.type === "message" ? nonEmpty(payload.parent_id) : undefined,
      toolCallId: payload.type === "function_call" || payload.type === "custom_tool_call"
        || payload.type === "function_call_output" || payload.type === "custom_tool_call_output" ? nonEmpty(payload.call_id) : undefined };

    if (payload.type === "reasoning") {
      const text = codexReasoningText(payload);
      if (text) pendingReasoning.push({ text, time, importSource, eventIndex: events.length });
      continue;
    }
    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const name = typeof payload.name === "string" && payload.name ? payload.name : "tool";
      const callId = typeof payload.call_id === "string" ? payload.call_id : undefined;
      if (callId && callCounts.get(callId) === 1 && (resultCounts.get(callId) ?? 0) <= 1) toolNameByCallId.set(callId, name);
      const rawArgs = payload.type === "function_call" ? payload.arguments : payload.input;
      events.push({
        type: "tool_call",
        tool: name,
        args: payload.type === "custom_tool_call" && typeof rawArgs === "string"
          ? { input: rawArgs }
          : codexToolArgs(rawArgs),
        toolCallId: callId,
        auditOnly: !callId || callCounts.get(callId) !== 1 || (resultCounts.get(callId) ?? 0) > 1,
        importSource,
        reasoningContent: consumeReasoning(),
        time
      });
      continue;
    }
    if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      const callId = typeof payload.call_id === "string" ? payload.call_id : undefined;
      events.push({
        type: "tool_result",
        tool: (callId && toolNameByCallId.get(callId)) || "tool",
        result: codexToolOutput(payload.output),
        toolCallId: callId,
        auditOnly: !callId || callCounts.get(callId) !== 1 || (resultCounts.get(callId) ?? 0) > 1,
        importSource,
        time
      });
      continue;
    }
    if (payload.type === "message") {
      if (payload.role === "user") flushReasoning();
      const text = (Array.isArray(payload.content) ? payload.content : [])
        .filter((part): part is CodexContentPart => isRecord(part) && typeof part.text === "string")
        .map((part) => part.text ?? "")
        .join("\n");
      if (!text.trim()) continue;
      if (payload.role === "user") {
        events.push({ type: "user_message", ...identity(), content: text, time, importSource });
      } else if (payload.role === "assistant") {
        const linked = identity();
        const content: AgentAssistantMessage["content"] = [];
        const reasoningContent = consumeReasoning();
        if (reasoningContent) content.push({ type: "reasoning", text: reasoningContent });
        content.push({ type: "text", text });
        events.push({ type: "agent_message", ...linked, time, importSource, message: { role: "assistant", content } });
        events.push({ type: "assistant_message", ...linked, content: text, reasoningContent, time, importSource });
      }
    }
  }
  flushReasoning();
  return events;
}

function codexToolArgs(raw: unknown): unknown {
  if (typeof raw !== "string") return isRecord(raw) ? raw : {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : { input: raw };
  } catch {
    return { input: raw };
  }
}

function codexToolOutput(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return raw;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed) && typeof parsed.output === "string") return parsed.output;
    return parsed;
  } catch {
    return raw;
  }
}

function codexReasoningText(payload: CodexMessagePayload): string {
  if (!Array.isArray(payload.summary)) return "";
  return payload.summary
    .filter((part): part is CodexReasoningSummaryPart => isRecord(part) && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("\n")
    .trim();
}

function nonEmpty(value: unknown): string | undefined { return typeof value === "string" && value.trim() ? value : undefined; }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
