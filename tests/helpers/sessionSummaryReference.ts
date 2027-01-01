import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { parseSessionEvents, readSessionSummary, type SessionEvent, type SessionSummary } from "../../src/session/events.js";
import { publicAssistantMessage, publicUserMessage } from "../../src/session/publicMessage.js";
import { isQueuedMessageReceipt } from "../../src/session/queuedMessages.js";
import type { SummaryExpected, SummaryFacts, SummaryText } from "./sessionSummaryCases.js";

const longText = 4096;

/** 超过 4096 字节的文字换成字节数和 SHA-256，样例文件才放得下。 */
export function shortText(text: string): SummaryText {
  const bytes = Buffer.from(text, "utf8");
  return bytes.length > longText ? { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } : text;
}

export const shortFacts = (facts: SummaryFacts<string>): SummaryFacts => ({ ...facts, firstUserMessage: shortText(facts.firstUserMessage), lastAssistantMessage: shortText(facts.lastAssistantMessage) });

/**
 * 一份会话文件的各项结果：逐行用产品的 parseSessionEvents 解析，再按 readSessionSummarySnapshot 的规则取值。
 * 只用于 TypeScript 不报错的文件，调用方要再与 readSessionSummary 核对。
 * turnStatus 在取用时才序列化：嵌套近万层的事件在 Node 22 上会让 JSON.stringify 栈溢出，只看 facts 的测试不受影响。
 */
export function summaryFacts(bytes: Buffer): { facts: SummaryFacts<string>; readonly turnStatus?: string } {
  const facts: SummaryFacts<string> = { hasUserMessage: false, firstUserMessage: "", lastAssistantMessage: "", lastTurnStatus: null, eventCount: 0, firstTime: null, lastTime: null };
  let turnStatus: SessionEvent | undefined;
  for (let offset = 0, line = 1; offset < bytes.length; line += 1) {
    const newline = bytes.indexOf(0x0a, offset);
    const end = newline === -1 ? bytes.length : newline;
    const [event] = parseSessionEvents(bytes.toString("utf8", offset, newline === -1 ? end : end + 1));
    if (event) {
      facts.eventCount += 1;
      facts.firstTime ??= event.time ?? null;
      facts.lastTime = event.time ?? facts.lastTime;
      if (!facts.hasUserMessage && event.type === "user_message" && !isQueuedMessageReceipt(event)) {
        facts.hasUserMessage = true;
        facts.firstUserMessage = publicUserMessage(event.content);
      }
      if (event.type === "assistant_message" && event.content) facts.lastAssistantMessage = publicAssistantMessage(event.content);
      if (event.type === "turn_status") {
        facts.lastTurnStatus = { line, offset, length: end - offset };
        turnStatus = event;
      }
    }
    offset = end + 1;
  }
  return { facts, get turnStatus() { return JSON.stringify(turnStatus) as string | undefined; } };
}

/** 由各项结果拼出摘要，与 TypeScript 的摘要比较。时间的兜底取自文件。 */
export function summaryFromFacts(file: string, fileName: string, { facts, turnStatus }: { facts: SummaryFacts<string>; turnStatus?: string }): SessionSummary | undefined {
  if (!facts.hasUserMessage) return undefined;
  const { birthtime, mtime } = statSync(file);
  return {
    fileName, firstUserMessage: facts.firstUserMessage, lastAssistantMessage: facts.lastAssistantMessage,
    lastTurnStatus: turnStatus === undefined ? undefined : JSON.parse(turnStatus) as SessionSummary["lastTurnStatus"],
    eventCount: facts.eventCount, createdAt: facts.firstTime ?? birthtime.toISOString(), updatedAt: facts.lastTime ?? mtime.toISOString()
  };
}

/** 报错文字只留到行号：后面的内容来自 V8 和 zod，不同版本不一样。系统调用失败只留错误码。 */
export function shortError(error: unknown): string {
  const { code, message } = error as { code?: string; message: string };
  if (code !== undefined) return code;
  return /^(?:Invalid JSONL event|Invalid session event|Invalid runtime event metadata|Session event line)(?: at line)? \d+/u.exec(message)?.[0]
    ?? message.split("\n")[0]!.replaceAll(/s-\d+/gu, "{session}");
}

/** TypeScript 现在的实现对这份会话文件的结果：经过真正的会话存储读一遍，并与 summaryFacts 核对。 */
export async function typescriptSummary(workspace: string, session: string, file: string, bytes: Buffer): Promise<SummaryExpected> {
  let summary: SessionSummary | undefined;
  try {
    summary = await readSessionSummary(workspace, session);
  } catch (error) {
    return { error: shortError(error) };
  }
  const own = summaryFacts(bytes);
  const rebuilt = JSON.stringify(summaryFromFacts(file, `${session}.jsonl`, own));
  if (rebuilt !== JSON.stringify(summary)) throw new Error(`The reference gives ${String(rebuilt).slice(0, 300)}, readSessionSummary gives ${String(JSON.stringify(summary)).slice(0, 300)}`);
  return { expected: shortFacts(own.facts), turnStatus: own.turnStatus };
}
