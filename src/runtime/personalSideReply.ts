/**
 * 主对话忙的时候先回你一句：像人手上有活时抬头应一声，不用等手上的事做完。
 *
 * 新消息先照常排队（已落盘，丢不了），同时用工具模型写一句短回复：
 * - CHAT：聊天或当场答得上来的问题。回复就是答案，这一问一答在本轮结束后写进会话，不打断手上的事。
 * - WORK / SAME：要动手的事，或者对手上这件事的补充、改主意、叫停。先应一声，再把消息插进正在做的这一轮。
 * - 写不出来时不应声，直接插进正在做的这一轮。
 *
 * 提示词和分类来自 Alma（server-go/internal/personal/texts.go，MIT）。
 */
import { redactSecrets } from "../utils/secrets.js";
import { readPersonalMainPointer } from "./personalMain.js";
import { personalVoicePrompt } from "./personalPolicy.js";
import type { InteractiveRuntimeHandle } from "./InteractiveAgentRuntime.js";

const maxReplyLength = 600;
const maxMessageLength = 2_000;

export interface PersonalSideReply {
  kind: "chat" | "work" | "same";
  reply: string;
}

export function personalSideReplyPrompt(message: string, conversation: string): { system: string; prompt: string } {
  return {
    system: [
      personalVoicePrompt,
      "",
      "[Right now] You are in the middle of something else in this conversation (the conversation below shows what). The user just sent a new message. Answer it now, without tools, the way a person glances up from what they're doing — don't drop the other thing, and don't mention it unless they ask about it.",
      "- The assistant lines are what you said, and the last of them may be what you are saying right now. Read the new message against them first: it is often an answer to your own last question, offer or claim (\"可以\", \"第二个\", \"为什么\"). Never answer it as if you had not said them, contradict them without saying so, or say the same thing again.",
      "- If you can answer from what you know and the conversation (chat, feelings, an opinion, a quick fact, a question about what you are doing), just answer it.",
      "- If it asks you to do something that needs tools or time (look something up, check, change, send, build, fix anything), react to what they actually said, the way a friend would, and say what you'll check — about this thing, in your own words. \"是不是没上传啊？\" → \"有可能，我看下后台那边\"; \"大概多久？\" → \"我看看跑到哪了\". Never a stock line like \"我另外去弄，弄完告诉你\" or \"I'll do this on the side\". Do not pretend to have done it or guess the answer.",
      "- If it asks for, approves or repeats what you are already doing right now (you asked \"要不要我提个 issue？\", they said \"可以\", and now \"提个 issue。\"), it is the same request, not a new one: say in a few words that it is under way (\"在提了\").",
      "- If it changes, corrects, narrows or stops what you are doing right now (\"不对，用 B 方案\", \"别查了\", \"停一下\", \"先别发\"), it is about the turn in progress, not a new job: answer SAME too, in a few words (\"好，改用 B\", \"好，停下\").",
      "",
      "Output format: the first line is exactly CHAT, WORK or SAME (WORK only for the second case, SAME only for the third and fourth). Then, from the next line, your reply text as you would send it. Nothing else."
    ].join("\n"),
    prompt: [
      ...(conversation ? ["The conversation so far (latest last):", conversation, ""] : []),
      "The new message:",
      message.slice(0, maxMessageLength)
    ].join("\n")
  };
}

/** 格式不对、没有正文或太长时返回 undefined。 */
export function parsePersonalSideReply(output: string): PersonalSideReply | undefined {
  const match = /^\s*\**\s*(CHAT|WORK|SAME)\b[\s*:：.-]*([\s\S]*)$/iu.exec(output);
  if (!match) return undefined;
  const reply = match[2]!.trim().replace(/^["“'「『]+/u, "").replace(/["”'」』]+$/u, "").trim();
  if (!reply || reply.length > maxReplyLength) return undefined;
  return { kind: match[1]!.toLowerCase() as PersonalSideReply["kind"], reply };
}

export interface PersonalSideRepliesOptions {
  persistenceRoot(): string;
  /** 用主对话的上下文写一句回复；写不出来时返回 undefined。 */
  write(sessionId: string, message: string): Promise<PersonalSideReply | undefined>;
}

export class PersonalSideReplies {
  private readonly working = new Set<Promise<void>>();

  constructor(private readonly options: PersonalSideRepliesOptions) {}

  hasActiveWork(): boolean {
    return this.working.size > 0;
  }

  /** 只管主对话里纯文字的消息；其它的按原来的方式排队或插话。 */
  async applies(sessionId: string, message: { input?: unknown; attachments?: unknown; promptContext?: unknown }): Promise<boolean> {
    if (typeof message.input !== "string" || !message.input.trim() || message.promptContext) return false;
    if (Array.isArray(message.attachments) && message.attachments.length) return false;
    return await readPersonalMainPointer(this.options.persistenceRoot()).catch(() => undefined) === sessionId;
  }

  /** 消息已经排进队列；写好回复后再决定它去哪。不阻塞发送。 */
  answer(runtime: InteractiveRuntimeHandle, sessionId: string, messageId: string, input: string): void {
    const work = this.reply(runtime, sessionId, messageId, input).catch((error: unknown) => {
      console.warn(`[biny] 忙时的短回复没有发出：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
    });
    this.working.add(work);
    void work.finally(() => this.working.delete(work));
  }

  private async reply(runtime: InteractiveRuntimeHandle, sessionId: string, messageId: string, input: string): Promise<void> {
    const side = await this.options.write(sessionId, input).catch(() => undefined);
    // 写回复时手上的事可能已经做完，消息成了新的一轮；用户也可能把它撤回、改写或自己插进了本轮。
    const snapshot = runtime.getSnapshot();
    const waiting = snapshot.queuedMessages?.find(message => message.messageId === messageId);
    if (snapshot.state.kind !== "runs" || waiting?.content !== input.trim() && waiting?.content !== input) return;
    if (side) runtime.sayAside?.(messageId, side.reply, side.kind === "chat");
    if (side?.kind !== "chat") await runtime.steerQueuedRunMessage?.(messageId);
  }
}
