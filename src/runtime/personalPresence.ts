/**
 * 个人助手头像（Biny 人物）的状态：作息管眼皮和姿势，活动管视线和手上的东西，情绪管眉、嘴和脸颊，三样各自独立、可以叠加。
 * 电脑端算好这三个值再交给桌面侧栏和手机，两端只负责画；触发情绪的原文不离开电脑。
 *
 * 文件不引入 Node 模块，渲染层和主进程都能用。
 */

/** 与 FatigueLevel 同一组取值。 */
export type PersonalVital = "awake" | "tired" | "sleepy" | "sleeping";
export type PersonalMood = "calm" | "content" | "happy" | "excited" | "shy" | "surprised" | "nervous" | "annoyed" | "low" | "upset";
/** 电脑端给出的活动；「在听」（正在输入）和「连不上电脑」只有界面自己知道，由界面补上。 */
export type PersonalActivity = "idle" | "music" | "think" | "speak" | "work" | "wait" | "done" | "fail";

export interface PersonalPresence {
  vital: PersonalVital;
  act: PersonalActivity;
  mood: PersonalMood;
}

export const restingPresence: PersonalPresence = { vital: "awake", act: "idle", mood: "calm" };

/** 吃惊是一瞬间的事：过了这段时间按分值落回去，不顶着同一张脸两小时。 */
export const surprisedMs = 20_000;
/** 闲到这么久就自己听一会儿歌，听完歇一阵再听。 */
export const musicIdleMs = 10 * 60_000;
export const musicPlayMs = 8 * 60_000;
const musicCycleMs = 30 * 60_000;

// 情绪分析写的是自由文本。英文按词首匹配，避免 slow 认成 low、unhappy 认成 happy；中文前面带否定字的不算。
const moodWords: ReadonlyArray<readonly [PersonalMood, RegExp]> = [
  ["upset", /\b(?:sad|upset|heartbroken|grief|cry(?:ing)?\b|depress|lonely)|难过|伤心|想哭|沮丧|孤独|委屈/u],
  ["annoyed", /\b(?:angry|annoy|irritat|grump|furious|frustrat)|生气|烦躁|烦|恼火|不爽|无语/u],
  ["nervous", /\b(?:nervous|anxious|worr|stress|uneasy|scared|afraid)|紧张|担心|焦虑|不安|害怕/u],
  ["surprised", /\b(?:surpris|shock|stunned|astonish)|错愕|惊讶|吃惊|震惊|震撼|愣/u],
  ["shy", /\b(?:shy|bashful|fluster|embarrass|awkward)|害羞|尴尬|不好意思/u],
  ["excited", /\b(?:excit|thrill|elated|ecstatic)|兴奋|激动/u],
  ["happy", /\b(?:happy|joy|cheerful|playful|delight)|开心|高兴|快乐/u],
  ["content", /\b(?:content|warm|proud|relax|cozy)|满足|踏实|放松|欣慰/u],
  ["calm", /\b(?:calm|neutral|peace|thoughtful|curious)|平静|安静|好奇/u],
  ["low", /\b(?:low\b|down\b|bored|disappoint)|低落|失落|失望|无聊/u]
];
const negated = /\b(?:not|isn't|no longer)\s+\w+|[不没未](?=难过|伤心|生气|烦|紧张|担心|焦虑|害怕|惊讶|吃惊|害羞|尴尬|兴奋|激动|开心|高兴|快乐|满足|踏实|放松|失望|平静|安静|好奇)[一-鿿]{1,2}/gu;

function moodByValence(valence: number, energy: number): PersonalMood {
  if (valence >= 8) return energy >= 7 ? "excited" : "happy";
  if (valence >= 7) return "content";
  if (valence >= 5) return "calm";
  return valence >= 3 ? "low" : "upset";
}

/** 情绪词认得出就按词，认不出按分值。`ageMs` 缺省表示这份情绪已经衰减到默认值，只看分值。 */
export function personalMood(state: { mood: string; valence: number; energy: number }, ageMs: number | undefined): PersonalMood {
  const byValue = moodByValence(state.valence, state.energy);
  if (ageMs === undefined) return byValue;
  const text = state.mood.toLowerCase().replace(negated, " ");
  const word = moodWords.find(([, pattern]) => pattern.test(text))?.[0];
  return word === undefined || (word === "surprised" && ageMs > surprisedMs) ? byValue : word;
}

/** 没活干、醒着、安静了 10 分钟以后，每半小时听 8 分钟。 */
export function listeningToMusic(vital: PersonalVital, idleMs: number): boolean {
  if (vital === "sleepy" || vital === "sleeping" || !(idleMs >= musicIdleMs)) return false;
  return (idleMs - musicIdleMs) % musicCycleMs < musicPlayMs;
}

const vitalText: Record<PersonalVital, string> = { awake: "醒着", tired: "有点累", sleepy: "犯困", sleeping: "睡着" };
const activityText: Record<PersonalActivity | "listen", string> = {
  idle: "待着", listen: "在听", music: "听歌", think: "在想", speak: "在说", work: "在干活", wait: "等你", done: "做完了", fail: "没做成"
};

/** 头像旁的一句状态；醒着又没事时为空。 */
export function personalPresenceText({ vital, act }: { vital: PersonalVital; act: PersonalActivity | "listen" }): string {
  const parts = [vital === "awake" ? "" : vitalText[vital], act === "idle" ? "" : vital === "sleeping" && act === "work" ? "后台在跑" : activityText[act]];
  return parts.filter(Boolean).join(" · ");
}
