import { eventFields, minimal } from "../fixtures/go-contract/session-summary/schema/forms.js";
import { createToolOperationId } from "../../src/tools/types.js";
import type { Random } from "./globCases.js";
import { randomSession } from "./sessionSummaryRandom.js";

type Json = Record<string, unknown>;
const pick = <T>(random: Random, values: readonly T[]): T => values[random(values.length)]!;
const chance = (random: Random, oneIn: number) => random(oneIn) === 0;
const maybe = <T>(random: Random, oneIn: number, value: () => T): T | undefined => chance(random, oneIn) ? value() : undefined;
const minimalOf = (path: string) => JSON.parse(minimal(eventFields.find(field => field.path === path)!)) as Json;
const contextState = minimalOf("event/1<user_message>.contextState");
const checkpoint = minimalOf("event/1<context_checkpoint>");
const change = minimalOf("event/1<tool_execution>.change");
const importSource = minimalOf("event/2.importSource");

const texts = [
  "q", "", "two\nlines", "中文内容", "api_key=sk-abcdefghijklmnopqrstuvwxyz123456", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz", `${"x".repeat(79)}🙂tail`, "word ".repeat(40), "\u2028<&>\u0000"
];
/** 直接写进文件的 JSON 原文：数字写法、键序和重复键都不寻常，文字必须由 TypeScript 从原文得到。 */
const raws = ['1.50', '1e21', '{"b":1,"2":2,"1":{"z":-0,"a":1.0}}', '{"a":1,"a":2}', '[1e0,"\\u0041"]', 'null', '"text"', '""', 'true', '{"token":"secret","path":"a"}', '{"change":{"operation":"update"}}', `${"[".repeat(900)}${"]".repeat(900)}`];
const raw = (random: Random) => `@raw${String(random(raws.length))}@`;

export interface RandomMessages { bytes: Buffer; /** 生成时有意放进去的情形。 */ features: Set<string> }

/**
 * 一份像真实会话的文件：回合、工具步骤、重试分支、检查点、中断和恢复，新旧两种格式混着用，再随机弄乱一部分。
 * 各事件完全独立地随机取时，多数文件的历史不合法，比不出分页的结果。
 */
export function randomMessages(random: Random): RandomMessages {
  const features = new Set<string>();
  // 少数直接用摘要的生成器：每个字段的各种写法、逐行的破坏和文件结尾。
  if (chance(random, 12)) { features.add("schema noise"); return { bytes: randomSession(random).bytes, features }; }
  const events: Json[] = [];
  let count = 0;
  const id = (prefix: string) => `${prefix}${String(count += 1)}`;
  const indexed = !chance(random, 6);
  const users: { id: string; parent?: string; slot: string }[] = [];
  let leaf: string | undefined;
  let run = 0;
  const push = (event: Json) => { events.push({ ...event, run: `r${String(run)}` }); };
  const link = (own: string | undefined, slot?: string): Json => {
    if (!indexed || own === undefined) return {};
    const result = { messageId: own, parentMessageId: leaf, slotId: slot ?? maybe(random, 2, () => own) };
    leaf = own;
    return result;
  };

  const step = (style: "canonical" | "flat" | "imported") => {
    const calls = Array.from({ length: pick(random, [1, 1, 2, 3]) }, () => ({ id: id("c"), tool: pick(random, ["Read", "Write"]), outcome: pick(random, ["plain", "plain", "plain", "plain", "discarded", "recovered"]) }));
    const source = style === "imported" ? { importSource } : {};
    const canonical = () => {
      push({ type: "agent_message", ...link(id("m")), message: { role: "assistant", content: [
        ...chance(random, 2) ? [{ type: "text", text: pick(random, texts) }] : [], ...chance(random, 4) ? [{ text: "think", type: "reasoning", providerMetadata: { b: 1, a: 2 } }] : [],
        ...calls.map(call => ({ name: call.tool, extra: 1, id: call.id, type: "toolCall", arguments: { n: raw(random) } }))
      ] } });
    };
    const tail = style === "canonical" && chance(random, 5);
    const early = style === "canonical" && !tail && chance(random, 2);
    if (tail) { features.add("tail"); if (chance(random, 2)) push({ type: "agent_message", ...link(id("m")), message: { role: "assistant", content: [{ type: "text", text: "before tail" }] } }); }
    if (early) canonical();
    for (const [index, call] of calls.entries()) push({
      type: "tool_call", tool: call.tool, args: chance(random, 8) ? undefined : raw(random), toolCallId: call.id, sequence: maybe(random, 2, () => index), ...source,
      assistantContent: maybe(random, 4, () => pick(random, texts)), reasoningBlocks: maybe(random, 5, () => [{ text: pick(random, ["", "r"]), providerOptions: maybe(random, 2, () => ({ x: 1 })) }])
    });
    const late: Json[] = [];
    for (const call of chance(random, 4) ? [...calls].reverse() : calls) {
      const operationId = `op-${call.id}`;
      const execution = (state: string, more: Json = {}) => { push({ type: "tool_execution", tool: call.tool, toolCallId: call.id, sequence: 0, operationId, state, ...more }); };
      if (style !== "imported" && chance(random, 2)) {
        execution("running");
        if (chance(random, 3)) { features.add("change"); execution("side_effect_committed", { change: { ...change, operation: "update", path: "a", destinationPath: undefined }, fileChangeIsResult: maybe(random, 2, () => true) }); }
        execution(pick(random, ["succeeded", "failed"]));
      }
      const result: Json = { type: "tool_result", tool: call.tool, toolCallId: call.id, result: chance(random, 10) ? undefined : raw(random), executionStatus: maybe(random, 2, () => pick(random, ["succeeded", "failed", "cancelled"])), ...source };
      if (call.outcome === "discarded") Object.assign(result, { result: { status: "skipped" }, executionStatus: "cancelled" });
      if (call.outcome === "recovered") { result.recovered = true; late.push(result); if (chance(random, 12)) late.push({ ...result, auditOnly: true }); }
      else if (style !== "canonical" || !chance(random, 6)) push(result);
      else late.push(result);
    }
    if (style === "canonical" && !early && !tail) canonical();
    if (style === "canonical" && !tail) for (const call of calls) {
      if (call.outcome === "plain" && !chance(random, 3)) push({ type: "agent_message", ...link(id("m")), message: { role: "toolResult", toolCallId: call.id, toolName: call.tool, content: [{ type: "text", text: pick(random, texts) }, ...chance(random, 6) ? [{ type: "image", data: "AA", mimeType: "image/png" }] : []], details: raw(random), isError: false } });
    }
    if (chance(random, 4)) push({ type: "assistant_message", content: pick(random, texts), ...indexed && chance(random, 2) ? { messageId: leaf } : {} });
    return late;
  };

  const turn = (retried?: (typeof users)[number]) => {
    run += 1;
    const style = pick(random, ["canonical", "canonical", "canonical", "flat", "flat", "imported"] as const);
    features.add(style);
    if (retried && chance(random, 2)) leaf = retried.id;
    else {
      if (retried) leaf = retried.parent;
      const own = id("u");
      const slot = retried?.slot ?? own;
      if (indexed) users.push({ id: own, parent: leaf, slot });
      push({
        type: "user_message", content: pick(random, texts), ...link(own, slot), metadata: maybe(random, 5, () => ({ emotionSnapshot: "calm", sentAtTimeZone: "UTC" })),
        attachments: maybe(random, 6, () => { features.add("attachments"); return [{ name: "a", mimeType: "text/plain", path: "a.txt", size: 1 }]; }),
        contextState: maybe(random, 8, () => { features.add("contextState"); return contextState; }), ...style === "imported" ? { importSource } : {}
      });
      if (retried) push({ type: "message_version_selected", slotId: slot, messageId: own });
    }
    if (chance(random, 8)) push({ type: "user_message", content: "queued", auditOnly: true, metadata: { queuedDelivery: "queue" } });
    const late: Json[] = [];
    for (let steps = pick(random, [0, 1, 1, 2, 3]); steps > 0; steps -= 1) late.push(...step(chance(random, 10) ? pick(random, ["canonical", "flat"] as const) : style));
    if (chance(random, 7)) push({ type: "turn_interrupted", reason: "interrupted", content: pick(random, ["stopped", ""]) });
    const flush = () => { for (const result of late.splice(0)) push(result); };
    if (chance(random, 2)) flush();
    if (style === "canonical" && !chance(random, 4)) {
      const own = id("m");
      push({ type: "agent_message", ...link(own, retried && `answer-${retried.slot}`), message: { role: "assistant", content: chance(random, 12) ? [] : [{ type: "text", text: pick(random, texts) }], stopReason: "stop" } });
      if (chance(random, 2)) push({ type: "assistant_message", content: pick(random, texts), messageId: indexed ? own : undefined });
      if (indexed && chance(random, 6)) push({ type: "message_metadata", messageId: own, metadata: { reaction: "x" } });
    } else if (style !== "canonical") push({ type: "assistant_message", content: pick(random, texts), messageId: maybe(random, 3, () => id("a")), reasoningBlocks: maybe(random, 4, () => [{ text: "why", providerOptions: { p: 1 } }]), contextState: maybe(random, 10, () => contextState) });
    flush();
    if (chance(random, 6)) { features.add("checkpoint"); push({ ...checkpoint, firstKeptMessageId: indexed ? maybe(random, 2, () => pick(random, users).id) : undefined, firstKeptMessageIndex: random(6), compactedMessages: random(5) }); }
    if (chance(random, 5)) push(pick(random, [{ type: "turn_status", status: "completed", stopReason: "stop", steps: 1 }, { type: "error", message: "m" }]));
  };

  for (let turns = pick(random, [0, 1, 2, 3, 4, 6, 9]); turns > 0; turns -= 1) {
    const retried = users.length > 0 && chance(random, 4) ? pick(random, users) : undefined;
    if (retried) features.add("retry");
    turn(retried);
  }
  if (indexed && users.length && chance(random, 5)) for (let times = 1 + random(3); times > 0; times -= 1) { const user = pick(random, users); push({ type: "message_version_selected", slotId: chance(random, 6) ? "elsewhere" : user.slot, messageId: chance(random, 10) ? "gone" : user.id }); }
  if (events.length && chance(random, 3)) for (let times = pick(random, [1, 1, 2, 4]); times > 0 && events.length; times -= 1) { const how = pick(random, Object.keys(mutations)); mutations[how]!(random, events); features.add(`mutation ${how}`); }

  const numbered = pick(random, ["none", "all", "all", "later"]);
  const from = numbered === "none" ? Infinity : numbered === "all" ? 0 : random(events.length + 1);
  features.add(`runtime ${numbered}`);
  let sequence = pick(random, [0, 0, 41]);
  const lines = events.map(({ run: runId, ...event }, index) => {
    if (index >= from) {
      sequence += chance(random, 1_500) ? pick(random, [0, 2]) : 1;
      event.runtime = { eventId: `e${String(chance(random, 3_000) ? 1 : sequence)}`, eventSeq: Math.max(1, sequence), ...chance(random, 40) ? {} : { runId, turnId: `t-${String(runId)}` } };
    }
    const text = JSON.stringify(event).replaceAll(/"@raw(\d+)@"/gu, (_match, index: string) => raws[Number(index)]!);
    return `${chance(random, 30) ? "\n" : ""}${chance(random, 30) ? " " : ""}${text}${chance(random, 30) ? "\r" : ""}\n`;
  });
  return { bytes: Buffer.from(lines.join("")), features };
}

const indexes = (events: readonly Json[], keep: (event: Json) => boolean) => events.flatMap((event, index) => keep(event) ? [index] : []);
const isMessage = ({ type }: Json) => type === "user_message" || type === "agent_message";

/** 弄乱一份会话。结果可能仍然合法，是否该拒绝由完整回放判断。 */
const mutations: Record<string, (random: Random, events: Json[]) => void> = {
  drop: (random, events) => { events.splice(random(events.length), 1); },
  swap: (random, events) => { const at = random(events.length); events.splice(random(events.length), 0, ...events.splice(at, 1)); },
  repeat: (random, events) => { events.splice(random(events.length + 1), 0, { ...pick(random, events) }); },
  truncate: (random, events) => { events.splice(1 + random(events.length)); },
  audit: (random, events) => { const event = pick(random, events); if (event.type === "tool_call" || event.type === "tool_result" || event.type === "user_message" || event.type === "assistant_message") event.auditOnly = true; },
  auditWithoutId: (random, events) => { const at = indexes(events, ({ type }) => type === "tool_call" || type === "tool_result"); if (at.length) { const event = events[pick(random, at)]!; delete event.toolCallId; if (!chance(random, 4)) event.auditOnly = true; } },
  tool: (random, events) => { const at = indexes(events, ({ tool }) => tool !== undefined); if (at.length) events[pick(random, at)]!.tool = "Other"; },
  operation: (random, events) => { const at = indexes(events, ({ type }) => type === "tool_execution" || type === "tool_result"); if (at.length) events[pick(random, at)]!.operationId = pick(random, ["op-x", ""]); },
  callId: (random, events) => { const at = indexes(events, ({ toolCallId }) => toolCallId !== undefined); if (at.length) events[pick(random, at)]!.toolCallId = pick(random, ["c1", "c2", "", "constructor"]); },
  messageId: (random, events) => { const at = indexes(events, isMessage); if (at.length) events[pick(random, at)]!.messageId = events[pick(random, at)]!.messageId; },
  noMessageId: (random, events) => { const at = indexes(events, isMessage); if (at.length) events[pick(random, at)]!.messageId = pick(random, [undefined, ""]); },
  parent: (random, events) => { const at = indexes(events, isMessage); if (at.length) events[pick(random, at)]!.parentMessageId = pick(random, [events[pick(random, at)]!.messageId, events[at.at(-1)!]!.messageId, "gone", undefined]); },
  slot: (random, events) => { const at = indexes(events, isMessage); if (at.length) events[pick(random, at)]!.slotId = pick(random, ["", "u1", "elsewhere"]); },
  recovered: (random, events) => { const at = indexes(events, ({ type }) => type === "tool_result"); if (at.length) events[pick(random, at)]!.recovered = true; },
  imported: (random, events) => { pick(random, events).importSource = importSource; },
  change: (random, events) => { const at = indexes(events, ({ change: own }) => own !== undefined); if (at.length) { const index = pick(random, at); events.splice(index, 0, { ...events[index]! }); } },
  changeState: (random, events) => { const at = indexes(events, ({ change: own }) => own !== undefined); if (at.length) events[pick(random, at)]!.state = "succeeded"; },
  executionAfterDiscard: (random, events) => { const at = indexes(events, ({ executionStatus, recovered }) => executionStatus === "cancelled" && !recovered); if (at.length) { const index = pick(random, at); const { tool, toolCallId, run } = events[index]!; events.splice(index + 1, 0, { type: "tool_execution", tool, toolCallId, run, sequence: 0, operationId: pick(random, [`op-${String(toolCallId)}`, createToolOperationId("replay", String(toolCallId))]), state: "cancelled" }); } }
};
export const mutationNames = Object.keys(mutations);
