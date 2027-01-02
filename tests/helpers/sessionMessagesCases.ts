import { open } from "node:fs/promises";
import { readSessionMessages, sessionMessagesPage } from "../../src/session/inspection.js";
import { readLocatedMessages } from "../../src/session/locatedMessages.js";
import { contentBytes } from "./readPageCases.js";
import { expectedMessagesRefusal, replayBytes } from "./sessionMessagesCompare.js";
import { locateSessionMessages, type LocatedPage, type MessagesPage } from "./sessionMessagesReference.js";
import type { SummaryCaseInput, SummaryParams, SummaryStorage, SummaryText } from "./sessionSummaryCases.js";
import { expectedSummaryBindingRefusal, expectedSummaryRequestRefusal } from "./sessionSummaryRefusal.js";
import { shortError, shortText } from "./sessionSummaryReference.js";

/** 样例格式见 fixtures/go-contract/session-messages/README.txt 第七节。 */
export interface MessagesCaseInput extends Omit<SummaryCaseInput, "variants"> {
  /** 代替 content：每一项加 LF。 */
  lines?: string[];
}

export interface MessagesCase extends MessagesCaseInput {
  name: string;
  expected?: LocatedPage;
  /** TypeScript 同一页 --full 的 JSON 原文。Go 不看。 */
  output?: SummaryText;
  error?: string;
}

export const defaultPage: MessagesPage = { offset: 0, limit: 200, fromEnd: false };
export const messagesBytes = (contract: MessagesCaseInput) => contract.lines ? Buffer.from(contract.lines.map(line => `${line}\n`).join("")) : contentBytes(contract.content ?? []);
export const messagesRequest = (contract: MessagesCaseInput) => ({ file: contract.file, params: { ...defaultPage, ...contract.params } });

/** 三个页的参数都合格时的页。 */
function pageOf(params: unknown): MessagesPage | undefined {
  const { offset, limit, fromEnd } = params as Record<string, unknown>;
  return Number.isSafeInteger(offset) && (offset as number) >= 0 && Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= 200 && typeof fromEnd === "boolean"
    ? { offset: offset as number, limit: limit as number, fromEnd } : undefined;
}

/** 只看请求就能判断的原因，README 第一节和第四节第 1 条。 */
export function expectedMessagesRequestRefusal(params: unknown): string | undefined {
  return pageOf(params) ? expectedSummaryRequestRefusal(params) : "invalid_request";
}

export interface MessagesOutcome extends Pick<MessagesCase, "expected" | "output" | "error"> { byRule?: string }

/**
 * TypeScript 现在的实现经过真正的会话存储读这一页，以及按规则得到的拒绝码。
 * 规则接受时，参考实现给出的来源行要能拼出完全相同的一页，否则抛出。
 */
export async function evaluateMessages(storage: SummaryStorage, contract: MessagesCaseInput): Promise<MessagesOutcome> {
  const bytes = messagesBytes(contract);
  return await storage.withFile(messagesRequest(contract), bytes, async ({ session, file, params }) => {
    const page = pageOf(params);
    const named = (json: string) => json.replace(`"sessionId":"${session}"`, () => '"sessionId":"s"');
    let output: string | undefined;
    let error: string | undefined;
    if (page) {
      try { output = named(JSON.stringify(await readSessionMessages(storage.workspace, session, { ...page, full: true }))); } catch (failure) { error = shortError(failure).replaceAll(storage.base, () => "{base}"); }
    }
    const byRequest = expectedMessagesRequestRefusal(params);
    const binding = byRequest === undefined && contract.change === undefined ? expectedSummaryBindingRefusal(params as SummaryParams) : undefined;
    const answer = locateSessionMessages(bytes, page ?? defaultPage);
    const reference = "goError" in answer ? answer.goError : undefined;
    const byContent = expectedMessagesRefusal(bytes, replayBytes(bytes)) ?? (reference === "unsupported_page_size" ? reference : undefined);
    if (byContent !== reference) throw new Error(`The reference gives ${String(reference)}, the full replay gives ${String(byContent)}`);
    const located = "located" in answer ? answer.located : undefined;
    const byRule = byRequest ?? binding ?? byContent;
    if (located && page && output !== undefined) {
      const handle = await open(file);
      try {
        const assembled = named(JSON.stringify(sessionMessagesPage(session, { ...page, full: true }, { total: located.total, messages: await readLocatedMessages(handle, bytes.length, located.messages) })));
        if (assembled !== output) throw new Error(`The source lines give ${assembled.slice(0, 300)}, readSessionMessages gives ${output.slice(0, 300)}`);
      } finally {
        await handle.close();
      }
    }
    return { expected: byRule === undefined ? located : undefined, output: output === undefined ? undefined : shortText(output), error, byRule };
  });
}
