// session-summary 样例的输入，第二部分：13 种事件每个字段的写法、两个跨字段的规则、时间写法。
// 每种写法单独成一份会话文件：一行不合法就整份拒绝，写在一起看不出是哪一行。
import type { SummaryCaseInput } from "../../../helpers/sessionSummaryCases.js";
import { refusedTimes, strictTimes } from "../search-projection/context-state/forms.js";
import { assistant, user } from "./cases-lines.js";
import { eventFields, eventTypes, eventWith, fieldsOfType, formsOf, importSourceFields, isTimeRule, minimal, writeObject, type EventField } from "./schema/forms.js";

const imported = '"importSource":{"format":"codex","record":1}';
/** 有快速路径的五种事件：带 importSource 时改走 zod，两条路都要核对。 */
const fastTypes = ["user_message", "assistant_message", "tool_call", "tool_result", "turn_status"];

const variants = (type: string, lines: string[]): SummaryCaseInput => ({
  variants: {
    // 用户消息放在最前面，它自己的 content 才会成为首条消息。
    before: type === "user_message" ? "" : `${user("hi")}\n`,
    after: type === "assistant_message" ? "" : `${assistant("answer")}\n`,
    lines: [...new Set(lines)].map(line => ({ line }))
  }
});
const withImportSource = (line: string) => `${line.slice(0, -1)},${imported}}`;
const written = (fields: EventField[], on?: string) => fields.flatMap(field => formsOf(field).map(value => eventWith(field.path, value, on)));

export const eventCases: Record<string, SummaryCaseInput> = {};
for (const type of eventTypes) {
  const name = type.replaceAll("_", "-");
  // contextState 的字段在 user_message 上全部展开，assistant_message 用的是同一个 schema，只展开它自己。
  const fields = fieldsOfType(type).filter(({ path }) => type !== "assistant_message" || !path.includes(".contextState."));
  const own = fields.filter(({ path }) => !path.includes(".contextState."));
  const whole = writeObject(`event/1<${type}>`, new Map(own.filter(({ path, optional }) => optional && !/[.[<{]/u.test(path.slice(`event/1<${type}>.`.length))).map(field => [field.path, minimal(field)])));
  eventCases[`fields-${name}`] = variants(type, [minimal(eventFields.find(({ path }) => path === `event/1<${type}>`)!), whole, ...written(own)]);
  if (fastTypes.includes(type)) eventCases[`fields-${name}-with-import-source`] = variants(type, written(own).map(withImportSource));
}
eventCases["fields-context-state"] = variants("user_message", written(fieldsOfType("user_message").filter(({ path }) => path.includes(".contextState."))));
eventCases["fields-import-source"] = variants("turn_status", [...written(importSourceFields), ...written(importSourceFields, "tool_execution"), ...["null", "{}", "[]", '"x"'].map(value => eventWith("event/2.importSource", value, "error"))]);

const change = (fields: object) => JSON.stringify({ type: "tool_execution", tool: "Edit", toolCallId: "c", sequence: 1, operationId: "o", state: "succeeded", change: { operation: "update", path: "a", committed: true, diff: "", ...fields } });
eventCases["rule-file-change-destination"] = variants("tool_execution", [
  ...["create", "update", "delete", "move"].flatMap(operation => [change({ operation }), change({ operation, destinationPath: "b" })]),
  change({ operation: "move", destinationPath: "" }), change({ operation: "move", destinationPath: null }), change({ unknown: 1 }), change({ constructor: 1 })
]);

const optimization = (beforeTokens: number | string, afterTokens: number | string, savedTokens: number | string) =>
  `{"type":"tool_result","tool":"t","optimization":{"id":"i","kind":"rtk","estimator":"utf8/3","beforeTokens":${String(beforeTokens)},"afterTokens":${String(afterTokens)},"savedTokens":${String(savedTokens)},"toolCalls":0}}`;
eventCases["rule-optimization-difference"] = variants("tool_result", [
  optimization(10, 4, 6), optimization(10, 4, 5), optimization(4, 10, -6), optimization(0, 0, "-0"), optimization(0, 0, 0), optimization(10, 4, "6.0"),
  optimization("9007199254740991", 0, "9007199254740991"), optimization(0, "9007199254740991", "-9007199254740991"), optimization("9007199254740991", "9007199254740991", 0)
]);

const failure = (failedAt: string, retryAfter: string) => eventWith("event/1<user_message>.contextState.compactionFailure", `{"inputFingerprint":"${"a".repeat(64)}","kind":"no_savings","failedAt":${failedAt},"retryAfter":${retryAfter}}`);
eventCases["rule-retry-after-failed-at"] = variants("user_message", [failure("1", "1"), failure("1", "2"), failure("2", "1"), failure("0", "-0"), failure("1.0", "1e0")]);

// 六处加两处时间，只认严格写法。
const timeFields = eventFields.filter(field => isTimeRule(field) && !field.path.includes("<assistant_message>"));
eventCases["times-strict"] = variants("error", timeFields.flatMap(({ path }) => strictTimes.map(value => eventWith(path, JSON.stringify(value)))));
eventCases["times-loose"] = variants("error", timeFields.flatMap(({ path }) => Object.values(refusedTimes).map(value => eventWith(path, JSON.stringify(value)))));
const checkpoint = (extra: string) => `${minimal(eventFields.find(({ path }) => path === "event/1<context_checkpoint>")!).slice(0, -1)},${extra}}`;
eventCases["times-not-validated"] = variants("error", [
  // 不是 user_message 和 assistant_message 上的 contextState 是未知键。
  '{"type":"error","message":"m","contextState":{"lastCompactedAt":"1"},"createdAt":"1"}',
  '{"type":"user_message","content":"x","createdAt":"1","metadata":{"contextState":{"lastCompactedAt":"1"}}}',
  checkpoint('"evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"message","checkpointCreatedAt":"1"}]}]'), checkpoint('"lastCompactedAt":"1","time":"1"'),
  // 被后面的重复键覆盖掉的时间不算。
  checkpoint('"parentCreatedAt":"1","parentCreatedAt":"2026-01-01T00:00:00.000Z"'),
  '{"type":"model_request","metrics":{"requestId":"","provider":"","modelId":"","startedAt":"1","durationMs":0,"attempts":[],"eventCount":0,"requestContext":{"promptEpochCreatedAt":"1"}}}'
]);
