// search-projection 样例的输入，第四部分：contextState 的校验，以及时间写法的拒绝。
import type { SessionContextState } from "../../../../src/session/metadata.js";
import { assistant, lines, nested, raw, user, type CaseInput } from "./cases-lines.js";
import { buildState, contextStateFields, formsOf, hash, objectWith, refusedTimes, stateWith, strictTimes, timePaths, type ContextStateField } from "./context-state/forms.js";

const u = (extra: string) => `{"type":"user_message","content":"user"${extra ? `,${extra}` : ""}}`;
const a = (extra: string) => `{"type":"assistant_message","content":"assistant"${extra ? `,${extra}` : ""}}`;
/** 正文写明是哪个字段的第几种写法，对不上时从结果就能看出来。 */
const message = (content: string, state: string | undefined, index = 0) =>
  `{"type":"${index % 2 ? "user_message" : "assistant_message"}","content":${JSON.stringify(content)}${state === undefined ? "" : `,"contextState":${state}`}}`;
const minimal = stateWith("", buildState((field, whole) => field.optional ? undefined : whole()))!;
/** 时间不在严格写法里的 contextState。 */
export const looseTime = stateWith("lastCompactedAt", '"2026-01-01T00:00:00Z"')!;
const slug = (path: string) => (path || "root").replaceAll("[]", "").replaceAll(".", "-").replace(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`);

/** 一个对象的全部直接字段（连同字符串数组的元素）一组，合法的和不合法的分开。 */
const groups = new Map<string, ContextStateField[]>();
for (const field of contextStateFields) {
  const container = field.path.replace(/\[\]$/u, "");
  const parent = field.path === "" ? "" : container.includes(".") ? container.slice(0, container.lastIndexOf(".")) : "";
  groups.set(parent, [...groups.get(parent) ?? [], field]);
}
const fieldForms: Record<string, CaseInput> = {};
for (const [parent, fields] of groups) {
  for (const kind of ["valid", "invalid"] as const) {
    fieldForms[`context-state-fields-${slug(parent)}-${kind}`] = lines(...fields.flatMap(field =>
      formsOf(field)[kind].map((value, index) => message(`${field.path || "contextState"} ${kind} ${String(index)}`, stateWith(field.path, value), index))));
  }
}

const time = strictTimes[0]!;
const strings = ["first", ""];
/** 与 ContextMemory 写入的形状相同，每个字段都有。类型在这里核对。 */
const complete: Required<SessionContextState> = {
  budget: {
    maxTokens: 200_000, usedTokens: 1_234.5, omitted: strings, autoCompacted: true, source: "provider", measuredAt: time, modelAlias: "model", contextWindowIsFallback: false, cacheHitRate: 0.75,
    breakdown: { messages: 1, mcpTools: 2, systemTools: 3, skills: 4, systemPrompt: 5, other: 6.5 }, components: [{ id: "history", requestedTokens: 10, usedTokens: 5, disposition: "trimmed" }],
    contextWindow: 200_000, effectiveContextWindow: 190_000, effectiveContextWindowPercent: 95, contextReserveTokens: 1, autoCompactTokenLimit: 2, maxOutputTokens: 3, requestedTokens: 4, estimatedTokens: 5,
    providerInputTokens: 6, reserveTokens: 7, outputReserveTokens: 8, reasoningReserveTokens: 9, toolSchemaReserveTokens: 10, systemPromptReserveTokens: 11, protocolSafetyMarginTokens: 12
  },
  compactedMessages: 3, summary: "summary", lastCompactedAt: time,
  checkpoint: {
    summary: "summary", firstKeptMessageId: "m1", firstKeptMessageIndex: 3, tokensBefore: 100, compactedMessages: 3, createdAt: time, formatVersion: 1,
    state: {
      goal: strings, constraints: [], done: [], inProgress: [], blocked: [], decisions: [], errorsAndFixes: [], userMessages: [], nextSteps: [], criticalContext: [], promises: strings, waitingOn: strings
    },
    evidence: [{ field: "waitingOn", itemIndex: 1, references: [{ kind: "tool_result", role: "toolResult", messageId: "m1", messageIndex: 0, toolCallId: "t", tool: "Bash", archivePath: "a", checkpointCreatedAt: time }] }],
    parentCreatedAt: time, coveredMessageCount: 3, tokensAfter: 50, summaryProvider: "p", summaryModel: "m", summaryPromptVersion: 2
  },
  usageAnchor: { fixedFingerprint: hash, messageFingerprints: [hash, hash], inputTokens: 12.5, measuredAt: time },
  compactionFailure: { inputFingerprint: hash, kind: "no_savings", failedAt: 1_767_225_600_000, retryAfter: 1_767_225_660_000 },
  promptEpoch: 2, promptEpochReason: "compaction", promptEpochCreatedAt: time, promptProvider: "p", promptModel: "m", toolSchemaHash: "any text",
  personalization: { personality: "plain", configVersion: 1, instructionsHash: "any text" }
};

const failure = (failedAt: string, retryAfter: string) => stateWith("compactionFailure", objectWith("compactionFailure", ({ path }) =>
  path.endsWith("failedAt") ? failedAt : path.endsWith("retryAfter") ? retryAfter : path.endsWith("kind") ? '"no_savings"' : JSON.stringify(hash)));
const failures = (...pairs: [string, string][]) => lines(...pairs.map(([failedAt, retryAfter], index) => message(`failedAt ${failedAt} retryAfter ${retryAfter}`, failure(failedAt, retryAfter), index)));

/** 用 extra 在对象末尾再写一次已有的键。 */
const repeated = (state: string, extra: string) => `${state.slice(0, -1)},${extra}}`;
const anchor = (measuredAt: string) => `{"fixedFingerprint":"${hash}","messageFingerprints":[],"inputTokens":0,${measuredAt}}`;

/** Go 必须接受，结果与 TypeScript 相同。名字以 -valid 结尾的每行都产生结果，以 -invalid 结尾的都不产生，由 generate.ts 核对。 */
export const contextStateCases: Record<string, CaseInput> = {
  ...fieldForms,
  "context-state-complete-valid": lines(user("every field", { contextState: complete }), assistant("every field", { contextState: complete }), message("every field from the list", buildState((_field, whole) => whole()))),
  "context-state-retry-after-valid": failures(["5", "5"], ["5", "6"], ["0", "-0"], ["-0", "0"], ["1.0", "1"], ["9007199254740991", "9007199254740990.6"], ["0", "9007199254740991"]),
  "context-state-retry-after-invalid": failures(["6", "5"], ["1", "0"], ["1", "-0"], ["9007199254740991", "9007199254740990"], ["9007199254740991", "0"]),
  // 整行恰好 9996 层：未知的键里嵌套再深也不影响校验。
  "context-state-deep-unknown-key-valid": lines(message("in the state", repeated(minimal, `"extra":${nested(9_994)}`)), message("in the budget", stateWith("budget", `{"maxTokens":0,"usedTokens":0,"omitted":[],"autoCompacted":false,"extra":${nested(9_993)}}`))),
  // 恰好 100 个数字字符，指数的绝对值恰好 999：仍在 Go 接受的写法里。
  "context-state-number-at-limit-valid": lines(...[`1${"0".repeat(99)}e-99`, `1.${"0".repeat(99)}`, `0.${"0".repeat(98)}1e99`, "0E+999", "1e+0000001"].map((value, index) => message(value, stateWith("compactedMessages", value), index)), message("1e-999", stateWith("budget.maxTokens", "1e-999"))),
  "context-state-number-at-limit-invalid": lines(...[`1${"0".repeat(99)}`, `0.${"0".repeat(98)}1`, "1e999", "-1e-300"].map((value, index) => message(value, stateWith("compactedMessages", value), index))),
  "context-state-on-user-message": lines(user("before"), u(`"contextState":${minimal}`)),
  "context-state-on-assistant-message": lines(a(`"contextState":${minimal}`)),
  "context-state-null": lines(u('"contextState":null')),
  "context-state-invalid": lines(a('"contextState":{}')),
  "context-state-skips-only-its-line": lines(user("before"), a('"contextState":{}'), u('"contextState":[]'), assistant("after")),
  "context-state-escaped-key": lines(raw`{"type":"user_message","content":"user","context\u0053tate":1}`, raw`{"type":"user_message","content":"escaped inner key","contextState":` + `${minimal.replace("maxTokens", raw`max\u0054okens`)}}`),
  "context-state-on-invalid-message": lines('{"type":"user_message","contextState":null}', `{"type":"user_message","contextState":${minimal}}`, u(`"contextState":${minimal},"time":1`)),
  "context-state-on-receipt": lines(u('"auditOnly":true,"metadata":{"queuedDelivery":"steer"},"contextState":null'), u(`"auditOnly":true,"metadata":{"queuedDelivery":"steer"},"contextState":${minimal}`)),
  "context-state-on-empty-message": lines('{"type":"assistant_message","content":"","contextState":null}', `{"type":"assistant_message","content":" ","contextState":${minimal}}`),
  "context-state-type-by-last-key": lines('{"type":"tool_result","tool":"t","contextState":1,"type":"user_message","content":"user"}', `{"type":"user_message","content":"user","contextState":${looseTime},"type":"tool_result","tool":"t"}`),
  "context-state-duplicate-key": lines(u('"contextState":1,"contextState":null'), u(`"contextState":1,"contextState":${minimal}`), u(`"contextState":${minimal},"contextState":1`), u(`"contextState":${looseTime},"contextState":${minimal}`)),
  "context-state-duplicate-inner-keys": lines(
    message("last count is valid", repeated(minimal, '"compactedMessages":-1,"compactedMessages":2')), message("last count is invalid", repeated(minimal, '"compactedMessages":-1')),
    message("budget is replaced, not merged", repeated(minimal, '"budget":{"maxTokens":1}')), message("last time is strict", repeated(looseTime, `"lastCompactedAt":"${time}"`)),
    message("last time is a number", repeated(looseTime, '"lastCompactedAt":1')), message("overwritten anchor", repeated(minimal, `"usageAnchor":${anchor('"measuredAt":"1"')},"usageAnchor":${anchor(`"measuredAt":"${time}"`)}`))
  ),
  // 不是六个位置的地方不看时间写法：evidence 里的字符串、未知的键、大小写不同的键、不是对象的上层、别的事件。
  "context-state-time-near-misses": lines(
    message("evidence time is any string", stateWith("checkpoint.evidence[].references[].checkpointCreatedAt", '"1"')), message("unknown keys", repeated(minimal, '"measuredAt":"1","createdAt":"1","LastCompactedAt":"1","extra":{"measuredAt":"1"}')),
    message("parent is an array", repeated(minimal, `"usageAnchor":[${anchor('"measuredAt":"1"')}]`)), message("state is an array", `[${looseTime}]`), message("state is a string", '"2026-01-01"'),
    `{"type":"tool_result","tool":"t","contextState":${looseTime}}`, `{"contextState":${looseTime}}`, u(`"metadata":{"contextState":${looseTime}}`), `${u(`"contextState":${looseTime}`)},`, assistant("event time is not checked", { time: "1" })
  )
};

/** 六个时间位置上是字符串，但不在严格写法里：Go 整批拒绝，错误码 unsupported_timestamp_format。 */
export const refusedContextStates: Record<string, CaseInput> = {
  ...Object.fromEntries(timePaths.map(path => [`context-state-time-at-${slug(path)}`, lines(user("before"), message(path, stateWith(path, '"2026-01-01T00:00:00Z"')))])),
  ...Object.fromEntries(Object.entries(refusedTimes).map(([name, value], index) => [`context-state-time-${name}`, lines(message(name, stateWith(timePaths[index % timePaths.length]!, JSON.stringify(value)), index))])),
  // 与这条消息的其余部分是否合法、会不会产生结果无关。
  "context-state-time-in-invalid-state": lines(a('"contextState":{"lastCompactedAt":"1"}')),
  "context-state-time-in-invalid-parent": lines(a('"contextState":{"budget":null,"checkpoint":{"createdAt":"1"}}')),
  "context-state-time-on-invalid-message": lines(`{"type":"user_message","contextState":${looseTime}}`),
  "context-state-time-on-receipt": lines(u(`"auditOnly":true,"metadata":{"queuedDelivery":"steer"},"contextState":${looseTime}`)),
  "context-state-time-on-empty-message": lines(`{"type":"assistant_message","content":"","contextState":${looseTime}}`),
  "context-state-time-by-last-type": lines(`{"type":"tool_result","tool":"t","contextState":${looseTime},"type":"user_message","content":"user"}`),
  "context-state-time-by-last-key": lines(message("last time is loose", repeated(stateWith("lastCompactedAt", JSON.stringify(time))!, '"lastCompactedAt":"1"'))),
  "context-state-time-escaped-key": lines(message("escaped key", looseTime.replace("lastCompactedAt", raw`last\u0043ompactedAt`)))
};

/** 前四种拒绝按原文判断，contextState 里面也一样。 */
export const refusedInsideContextState = {
  surrogate: lines(a(raw`"contextState":{"summary":"\ud800","lastCompactedAt":"1"}`)),
  proto: lines(a('"contextState":{"budget":{"__proto__":1},"lastCompactedAt":"1"}')),
  number: lines(a('"contextState":{"compactedMessages":0e1000,"lastCompactedAt":"1"}'))
};
