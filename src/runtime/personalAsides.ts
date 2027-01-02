/** 个人助手在主对话之外的小问答：忙时先回一句、判断有没有答应马上去做的事、性格成长。都不写进会话消息。 */
import type { AgentModel } from "../agent/core/types.js";
import type { AgentConfig } from "../config/schema.js";
import type { SessionEvent } from "../session/recorder.js";
import { publicAssistantMessage } from "../session/publicMessage.js";
import { redactSecrets } from "../utils/secrets.js";
import { personalConversationLines } from "./personalConversation.js";
import { parsePersonalPromise, personalPromiseJudgePrompt } from "./personalPolicy.js";
import { parsePersonalSideReply, personalSideReplyPrompt, type PersonalSideReply } from "./personalSideReply.js";

export interface AsideQuestion {
  systemPrompt: string;
  prompt: string;
  timeoutMs: number;
  maxOutputTokens: number;
  signal?: AbortSignal;
  /** 是否把用量和请求指标记到会话上。 */
  recordUsage: boolean;
}

/** 会话为旁路问答提供的能力，由 AgentSession 实现。 */
export interface AsideSession {
  asideModel(kind: "tool" | "chat"): AgentModel | undefined;
  askAside(model: AgentModel, question: AsideQuestion): Promise<string>;
  /** 已落盘的会话事件，以及正在说、还没落盘的那段回复。 */
  conversationSoFar(): Promise<{ events: readonly SessionEvent[]; liveReply: string }>;
  savedConfig(): Promise<AgentConfig>;
}

/**
 * 主对话回复的最后一句是不是答应了马上要用工具做的事；是的话返回那件事。没有工具模型或判断失败时当作没有。
 * 只看回复末尾一小段。
 */
export async function personalPromiseInReply(session: AsideSession, reply: string, signal?: AbortSignal): Promise<string | undefined> {
  const model = session.asideModel("tool");
  const text = redactSecrets(publicAssistantMessage(reply)).trim();
  if (!model || !text) return undefined;
  try {
    return parsePersonalPromise(await session.askAside(model, {
      systemPrompt: personalPromiseJudgePrompt, prompt: text.slice(-400), signal, timeoutMs: 20_000, maxOutputTokens: 120, recordUsage: false
    }));
  } catch {
    return undefined;
  }
}

/** 性格成长问一次工具模型；「拟人陪伴」关着或没有工具模型时返回 undefined。 */
export async function personalSoulGrowthAnswer(session: AsideSession, systemPrompt: string, prompt: string): Promise<string | undefined> {
  const model = session.asideModel("tool");
  if (!model || !(await session.savedConfig()).chat.companionEnabled) return undefined;
  return await session.askAside(model, { systemPrompt, prompt, timeoutMs: 120_000, maxOutputTokens: 400, recordUsage: true });
}

/** 主对话忙时对新消息先回一句：先问工具模型，写不出来再问当前模型。不碰正在跑的这一轮。 */
export async function writePersonalSideReply(session: AsideSession, message: string): Promise<PersonalSideReply | undefined> {
  const { events, liveReply } = await session.conversationSoFar();
  const lines = personalConversationLines(events, { messages: 40, characters: 12_000, perMessage: 800 });
  const live = redactSecrets(publicAssistantMessage(liveReply)).trim();
  if (live) lines.push(`you (saying this right now): ${live.slice(-800)}`);
  const { system, prompt } = personalSideReplyPrompt(message, lines.join("\n"));
  for (const [model, timeoutMs] of [[session.asideModel("tool"), 10_000], [session.asideModel("chat"), 20_000]] as const) {
    if (!model) continue;
    try {
      const side = parsePersonalSideReply(await session.askAside(model, { systemPrompt: system, prompt, timeoutMs, maxOutputTokens: 400, recordUsage: true }));
      if (side) return side;
    } catch {
      // 这个模型不可用或超时，换下一个。
    }
  }
  return undefined;
}
