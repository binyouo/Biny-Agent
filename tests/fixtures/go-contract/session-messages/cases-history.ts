// session-messages 样例的输入，第一部分：运行编号、工具配对和每次调用的结局（README 第五节）。
import { createToolOperationId } from "../../../../src/tools/types.js";
import type { MessagesCaseInput } from "../../../helpers/sessionMessagesCases.js";
import { agent, at, audit, call, change, committed, error, execution, flat, history, numbered, of, open, part, recovered, refused, reply, result, skipped, user } from "./events.js";

const hi = user("hi");

export const historyCases: Record<string, MessagesCaseInput> = {
  "runtime-starts-anywhere": of(...numbered([hi, flat("a")], 41)),
  "runtime-skips-events-without-it": of(hi, at(flat("a"), 3), error, at(user("b"), 4), flat("c")),
  "runtime-gap": refused(history, at(hi, 1), at(flat("a"), 3)),
  "runtime-repeated-sequence": refused(history, at(hi, 1), { ...flat("a"), runtime: { eventId: "other", eventSeq: 1 } }),
  "runtime-decreasing": refused(history, at(hi, 2), at(flat("a"), 1)),
  "runtime-duplicate-event-id": refused(history, at(hi, 1), { ...flat("a"), runtime: { eventId: "e1", eventSeq: 2 } }),
  "runtime-sequence-is-rounded": of('{"type":"user_message","content":"a","runtime":{"eventId":"a","eventSeq":9007199254740989.9}}', '{"type":"user_message","content":"b","runtime":{"eventId":"b","eventSeq":9.007199254740991e15}}'),
  "runtime-duplicate-key-last-wins": of(at(hi, 1), '{"runtime":{"eventId":"e1","eventSeq":1},"type":"error","message":"m","runtime":{"eventId":"e2","eventSeq":2}}'),

  "call-without-id": refused(history, hi, call(undefined), result(undefined)),
  "call-with-empty-id": refused(history, hi, call(""), result("")),
  "result-without-id": refused(history, hi, result(undefined)),
  "audit-call-and-result-without-id": of(hi, call(undefined, audit), result(undefined, audit), flat("a")),
  "audit-recovered-result-without-id": of(hi, call("1"), result("1"), result(undefined, { ...audit, ...recovered }), flat("a")),
  "canonical-call-with-empty-id": refused(history, hi, agent([part("")]), reply("")),
  "execution-with-empty-id": refused(history, hi, execution("")),

  "pair-numbered": of(...numbered([hi, call("1"), execution("1"), result("1", { operationId: "op-1" }), flat("a")])),
  "pair-duplicate-call": refused(history, ...numbered([hi, call("1"), call("1"), result("1")])),
  "pair-duplicate-audit-call": refused(history, ...numbered([hi, call("1"), call("1", audit), result("1")])),
  "pair-duplicate-call-without-runtime": of(hi, call("1"), call("1"), result("1")),
  "pair-plain-call-then-numbered": of(hi, call("1"), ...numbered([call("1"), result("1")])),
  "pair-plain-call-after-numbered-result": of(...numbered([hi, result("1")]), call("1"), result("1")),
  "pair-plain-calls-first-tool-wins": refused(history, call("1", { tool: "Write" }), call("1"), ...numbered([result("1")])),
  "pair-result-without-call": refused(history, ...numbered([hi, result("1")])),
  "pair-audit-result-without-call": refused(history, ...numbered([hi, result("1", audit)])),
  "pair-result-before-call": refused(history, ...numbered([hi, result("1"), call("1")])),
  "pair-result-other-tool": refused(history, ...numbered([hi, call("1"), result("1", { tool: "Write" })])),
  "pair-result-other-tool-without-runtime": of(hi, call("1"), result("1", { tool: "Write" })),
  "pair-duplicate-result": refused(history, ...numbered([hi, call("1"), result("1"), result("1")])),
  "pair-duplicate-result-without-runtime": of(hi, call("1"), result("1"), result("1")),
  "pair-second-result-without-runtime": of(...numbered([hi, call("1"), result("1")]), result("1")),
  "pair-result-other-operation": refused(history, ...numbered([hi, call("1"), execution("1"), result("1", { operationId: "other" })])),
  "pair-result-empty-operation": refused(history, ...numbered([hi, call("1"), execution("1"), result("1", { operationId: "" })])),
  "pair-execution-without-call": refused(history, ...numbered([hi, execution("1")])),
  "pair-canonical-call-does-not-register": refused(history, ...numbered([hi, agent([part("1")]), execution("1"), result("1")])),
  "pair-execution-other-tool": refused(history, ...numbered([hi, call("1"), execution("1", { tool: "Write" }), result("1")])),
  "pair-execution-other-operation": refused(history, ...numbered([hi, call("1"), execution("1"), execution("1", { operationId: "other" }), result("1")])),
  "pair-execution-other-turn": refused(history, at(call("1"), 1, { turnId: "a" }), at(execution("1"), 2, { turnId: "b" }), at(result("1"), 3)),
  "pair-execution-without-turn": refused(history, at(call("1"), 1, { turnId: "a" }), at(execution("1"), 2), at(result("1"), 3)),
  "pair-call-without-turn": of(at(call("1"), 1), at(execution("1"), 2, { turnId: "b" }), at(result("1"), 3, { turnId: "c" })),
  "pair-result-other-turn": of(at(call("1"), 1, { turnId: "a" }), at(result("1"), 2, { turnId: "b" })),

  "open-call": refused(open, hi, call("1")),
  "open-canonical-call": refused(open, hi, agent([part("1")])),
  "open-one-of-two": refused(open, hi, call("1"), call("2"), result("1")),
  "open-execution-without-call": refused(open, hi, execution("1")),
  "open-on-inactive-branch": refused(open, user("a", "u1"), agent([part("1")], "m1", "u1"), user("b", "u2")),
  "open-outside-page": { ...refused(open, hi, call("1"), user("b")), params: { offset: 0, limit: 1 } },
  "open-result-before-call": refused(open, hi, result("1"), call("1")),
  "closed-by-canonical-result": of(hi, call("1"), reply("1")),
  "closed-by-audit-result": of(hi, call("1"), result("1", audit), flat("a")),
  "closed-audit-call-needs-no-result": of(hi, call("1", audit), flat("a")),
  "history-before-open": refused(history, ...numbered([hi, call("1"), call("2"), call("2")])),

  "change-evidence": of(hi, call("1"), committed("1"), result("1")),
  "change-evidence-without-call": refused(history, hi, committed("1"), call("1"), result("1")),
  "change-evidence-other-state": refused(history, hi, call("1"), committed("1", { state: "succeeded" }), result("1")),
  "change-evidence-conflicting": refused(history, hi, call("1"), committed("1"), committed("1", { change: { ...change, diff: "other" } }), result("1")),
  // TypeScript 比较内容，接受；Go 不比较。
  "change-evidence-twice-the-same": refused(history, hi, call("1"), committed("1"), committed("1"), result("1")),
  "execution-operations-differ-without-runtime": refused(history, hi, call("1"), execution("1"), execution("1", { operationId: "" }), result("1")),
  "execution-after-discard": refused(history, hi, call("1"), skipped("1"), execution("1")),
  "execution-after-discard-seen-before": of(hi, call("1"), execution("1"), skipped("1"), execution("1")),
  // TypeScript 的默认编号恰好相同，接受；Go 不计算它。
  "execution-after-discard-default-operation": refused(history, hi, call("1"), skipped("1"), execution("1", { operationId: createToolOperationId("replay", "1") })),
  "execution-after-result": of(hi, call("1"), result("1"), execution("1"))
};
