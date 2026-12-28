/**
 * Telegram 出站回复：先和「这条消息处理完了」一起落盘，再发送。
 *
 * 一条回复拆成若干部分（图片、分段文字），发出每一部分前记下「正在发」，送达后划掉。确定没送出的部分留着重试，
 * 不重跑 Agent；结果不明的（超时、断线、发到一半退出）不重发，免得对方收到两遍，只在主人私聊里补一句说明。
 */
import { redactSecrets } from "../utils/secrets.js";
import { splitTelegramText, TelegramRequestError, type TelegramBotApi, type TelegramReply } from "./telegram.js";

const captionLimit = 1_024;
/** 确定没送出时的重试间隔：从 5 秒起逐次加倍，最长 5 分钟；Telegram 要求等更久时听它的。 */
const retryBaseMs = 5_000;
const retryMaxMs = 5 * 60_000;
const uncertainNoticeSuffix = ":uncertain";
const uncertainNotice = "上一条回复可能没有完整送达。没看到的话跟我说一声，我再发一遍。";

export interface TelegramReplyTarget {
  id: string;
  chatId: number;
  threadId?: number;
  ownerPrivate?: boolean;
}

/** 把 Agent 的输出拆成要发的部分；没有可发的内容时返回 undefined。 */
export function createTelegramReply(target: TelegramReplyTarget, output: string): TelegramReply | undefined {
  const imagePattern = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+[^)]*)?\s*\)/gu;
  const images = [...output.matchAll(imagePattern)].flatMap(match => match[1] ?? match[2] ?? []);
  const text = splitTelegramText(output.replaceAll(imagePattern, "").trim()).filter(part => part.trim());
  if (!images.length && !text.length) return undefined;
  return { ...target, images, text, failures: 0 };
}

/**
 * 发完一条回复剩下的部分。正常返回表示这条已经了结；确定没送出时抛出 unsent 错误，剩余部分留在 reply 里；
 * 停止桥接时抛出停止原因。save 在每一部分发出前落盘。
 */
export async function sendTelegramReply(
  api: Pick<TelegramBotApi, "sendMessage" | "sendPhoto" | "sendOwnerSelfiePhoto">,
  reply: TelegramReply,
  save: () => Promise<void>,
  signal: AbortSignal,
  onProblem?: (message: string) => void
): Promise<void> {
  while (reply.images.length || reply.text.length) {
    const image = reply.images[0];
    const only = reply.text.length === 1 ? reply.text[0] : undefined;
    const caption = image !== undefined && !reply.captionDone && only !== undefined && only.length <= captionLimit ? only : undefined;
    const finishPart = (): void => {
      delete reply.sending;
      if (image === undefined) { reply.text.shift(); return; }
      reply.images.shift();
      reply.captionDone = true;
      if (caption !== undefined) reply.text = [];
    };
    if (reply.sending) {
      finishPart();
      reply.uncertain = true;
      continue;
    }
    signal.throwIfAborted();
    reply.sending = true;
    await save();
    try {
      if (image === undefined) await api.sendMessage(reply.chatId, reply.text[0]!, signal, reply.threadId);
      else if (reply.ownerPrivate) await api.sendOwnerSelfiePhoto(reply.chatId, reply.chatId, image, caption, signal);
      else await api.sendPhoto(reply.chatId, image, caption, signal, reply.threadId);
    } catch (error) {
      // 停止时请求可能已经送到：保持「正在发」，下次启动按结果不明处理。
      signal.throwIfAborted();
      const delivery = error instanceof TelegramRequestError ? error.delivery : "rejected";
      onProblem?.(redactSecrets(error instanceof Error ? error.message : String(error)));
      if (delivery === "unknown") continue;
      delete reply.sending;
      if (delivery === "unsent") throw error;
      if (image === undefined) { reply.text = []; continue; }
      // 这张图发不了（不是 Biny 生成的、文件没了、格式不对）：跳过，文字单独发。
      reply.images.shift();
      reply.captionDone = true;
      if (!reply.images.length && !reply.photoSent && !reply.uncertain && !reply.text.length) reply.text = ["图片暂时无法发送。"];
      continue;
    }
    finishPart();
    if (image !== undefined) reply.photoSent = true;
  }
}

/** 按顺序发送待投递的回复。同一个聊天前一条还没送出时，后面的等它；别的聊天照常。 */
export async function deliverTelegramReplies(options: {
  state: { outbox?: TelegramReply[] };
  api: TelegramBotApi;
  save: () => Promise<void>;
  signal: AbortSignal;
  now: () => number;
  onStatus?: (message: string) => void;
}): Promise<void> {
  const { state, save, signal, now } = options;
  const blocked = new Set<string>();
  // 发送途中会补进说明，按下标走能一并发出。
  for (let index = 0; index < (state.outbox?.length ?? 0) && !signal.aborted;) {
    const reply = state.outbox![index]!;
    const conversation = `${String(reply.chatId)}:${String(reply.threadId ?? "")}`;
    if (blocked.has(conversation) || (reply.retryAt ?? 0) > now()) {
      blocked.add(conversation);
      index += 1;
      continue;
    }
    try {
      await sendTelegramReply(options.api, reply, save, signal, message => options.onStatus?.(`reply ${reply.id} delivery failed: ${message}`));
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof TelegramRequestError)) throw error;
      reply.failures += 1;
      reply.retryAt = now() + Math.max(error.retryAfterMs ?? 0, Math.min(retryMaxMs, retryBaseMs * 2 ** (reply.failures - 1)));
      await save();
      blocked.add(conversation);
      index += 1;
      continue;
    }
    const explain = reply.uncertain && reply.ownerPrivate && !reply.id.endsWith(uncertainNoticeSuffix)
      ? createTelegramReply({ id: `${reply.id}${uncertainNoticeSuffix}`, chatId: reply.chatId, threadId: reply.threadId, ownerPrivate: true }, uncertainNotice) : undefined;
    if (reply.uncertain) options.onStatus?.(`reply ${reply.id} may not have been delivered in full; it was not sent again`);
    state.outbox!.splice(index, 1, ...(explain ? [explain] : []));
    if (!state.outbox!.length) delete state.outbox;
    await save();
  }
}

/** 离最近一次重试还有多少秒；没有等着重试的回复时为 undefined。排在它们后面的跟着一起发，不单独算。 */
export function secondsUntilTelegramRetry(outbox: TelegramReply[] | undefined, now: number): number | undefined {
  const retries = outbox?.flatMap(reply => reply.retryAt ?? []) ?? [];
  return retries.length ? Math.max(1, Math.ceil((Math.min(...retries) - now) / 1_000)) : undefined;
}
