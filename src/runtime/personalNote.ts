/**
 * 主动说的话除了正文，还可以带三样给界面用的东西：为什么现在说、属于哪一类、可以直接点的回应。
 * 模型把它们写在回复末尾，每样一行，贴进主对话前取下来；写漏或写错时正文照常贴出。
 */
export interface PersonalNoteExtras {
  /** 为什么现在说这个。 */
  why?: string;
  /** 「少说这类」指的是哪一类，几个字。 */
  topic?: string;
  /** 可以直接点的回应，点了就当成你说的话。 */
  replies?: string[];
}

const extraLine = /^\[\[\s*(why|topic|replies)\s*[:：]\s*(.*?)\s*\]\]$/iu;
const limits = { why: 300, topic: 40, reply: 40, replies: 3 };

export function splitPersonalNote(content: string): PersonalNoteExtras & { text: string } {
  const lines = content.trim().split("\n");
  const extras: PersonalNoteExtras = {};
  while (lines.length) {
    const last = lines.at(-1)!.trim();
    const match = extraLine.exec(last);
    if (last && !match) break;
    lines.pop();
    if (!match?.[2]) continue;
    const value = match[2].replace(/\s+/gu, " ");
    const name = match[1]!.toLowerCase();
    if (name === "why") extras.why = value.slice(0, limits.why);
    else if (name === "topic") extras.topic = value.slice(0, limits.topic);
    else {
      const replies = [...new Set(value.split("|").map((reply) => reply.trim()))].filter((reply) => reply && reply.length <= limits.reply).slice(0, limits.replies);
      if (replies.length) extras.replies = replies;
    }
  }
  return { text: lines.join("\n").trim(), ...extras };
}

/** 主动问候和例行任务的收尾要求。 */
export const personalNotePrompt = [
  "- When a check-in or a routine does tell the user something, end the reply with these lines, each on its own line, in the user's language. They are shown as buttons and a \"why now\" note, not as text:",
  "  [[why: <one sentence addressed to the user: what they said, what is due or what changed that makes this worth saying now>]]",
  "  [[topic: <the kind of thing this is, a few words, e.g. 家人的重要日子>]]",
  "  [[replies: <up to three short answers they could tap, in their voice, separated by | >]] — only when the message asks or offers something; leave the line out otherwise."
].join("\n");
