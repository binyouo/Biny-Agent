// session-messages 样例的输入，第三部分：已恢复结果的排序和投影（README 第六节第 1、4、5、6 步）。
import type { MessagesCaseInput } from "../../../helpers/sessionMessagesCases.js";
import { agent, audit, call, error, execution, flat, importSource, interrupted, of, part, recovered, reply, result, skipped, status, text, user } from "./events.js";

const hi = user("hi");
const checkpoint = '{"type":"context_checkpoint","reason":"manual","summary":"s","firstKeptMessageIndex":2,"tokensBefore":1,"compactedMessages":2,"createdAt":"2026-01-01T00:00:00.000Z"}';

export const projectionCases: Record<string, MessagesCaseInput> = {
  "flat-turn": of(hi, call("1", { assistantContent: "let me look" }), execution("1"), result("1"), flat("answer"), status),
  "flat-calls-in-one-message": of(hi, call("1"), call("2"), call("3"), result("2"), result("1"), result("3")),
  "flat-last-text-and-reasoning-win": of(hi, call("1", { assistantContent: "one", reasoningBlocks: [{ text: "r1", providerOptions: { x: 1 } }] }), call("2", { assistantContent: "" }), call("3", { reasoningBlocks: [] }), result("1"), result("2"), result("3")),
  "flat-two-steps": of(hi, call("1"), result("1"), call("2"), result("2")),
  "flat-call-repeats-while-waiting": of(hi, call("1"), call("2"), result("1"), call("3"), result("2"), result("3")),
  "flat-other-event-flushes-calls": of(hi, call("1"), error, call("2"), result("1"), result("2")),
  "flat-audit-event-does-not-flush": of(hi, call("1"), { ...user("queued"), ...audit }, call("2"), result("1"), result("2")),
  "flat-same-call-twice": of(hi, call("1"), call("1", { args: 2 }), result("1")),
  "flat-user-message-ends-calls": of(hi, call("1"), user("next"), call("2"), result("2"), result("1")),
  "flat-assistant-message-ends-calls": of(hi, call("1"), flat("a"), result("1")),
  "flat-empty-assistant-message": of(hi, call("1"), flat(""), call("2"), result("1"), result("2")),
  "flat-reasoning-only": of(hi, flat("", { reasoningBlocks: [{ text: "why", providerOptions: {} }] })),
  "flat-reasoning-without-options": of(hi, flat("", { reasoningBlocks: [{ text: "why" }, { text: "", providerOptions: { x: 1 } }] })),
  "flat-result-without-call": of(hi, result("1"), flat("a")),
  "interrupted-turn": of(hi, call("1"), result("1"), interrupted(""), flat("after")),
  "audit-only-messages": of({ ...hi, ...audit }, flat("a", audit), call("1", audit), result("1", audit), flat("b")),
  "explicit-false-flags": of({ ...hi, auditOnly: false }, call("1", { auditOnly: false }), result("1", { auditOnly: false, recovered: false })),
  "checkpoint-and-context-do-not-matter": of(hi, flat("a"), user("b"), checkpoint, flat("c")),

  "canonical-turn": of(hi, call("1"), execution("1"), result("1"), agent(["look", part("1")]), reply("1"), agent(["done"]), flat("done")),
  "canonical-before-audit-copies": of(hi, agent([part("1")]), call("1"), result("1"), reply("1"), flat("copy")),
  "canonical-empty-message-is-dropped": of(hi, agent([]), flat("copy")),
  "canonical-tool-result-may-be-empty": of(hi, '{"type":"agent_message","message":{"role":"toolResult","toolCallId":"1","toolName":"Read","content":[]}}'),
  "canonical-ends-at-user-message": of(hi, agent(["a"]), flat("copy"), user("next"), flat("kept")),
  "canonical-ends-at-interruption": of(hi, agent(["a"]), interrupted(), flat("kept")),
  "canonical-waiting-calls-end-at-flat-message-after-user": of(hi, agent(["a"]), call("1"), result("1"), user("next"), call("2"), result("2")),
  "completed-step-result": of(hi, agent([part("1"), part("2")]), result("2"), result("1"), agent(["done"])),
  "completed-step-last-result-wins": of(hi, agent([part("1")]), result("1", { result: "old" }), result("1", { result: "new", executionStatus: "failed" })),
  "completed-step-other-tool": of(hi, agent([part("1", "Write")]), result("1")),
  "completed-step-audit-result": of(hi, agent([part("1")]), result("1", audit)),
  "completed-step-result-before-message": of(hi, call("1"), result("1"), agent([part("1")])),
  "completed-step-same-call-in-two-messages": of(hi, agent([part("1")]), result("1"), agent([part("1")])),
  "tail-after-canonical-step": of(hi, agent([part("1")]), reply("1"), call("2"), result("2")),
  "tail-after-text-only-message": of(hi, agent(["text"]), call("2"), result("2")),
  "tail-ends-at-user-message": of(hi, agent([part("1")]), reply("1"), call("2"), result("2"), user("next"), result("2")),
  "tail-covered-by-next-message": of(hi, agent([part("1")]), reply("1"), call("2"), result("2"), agent(["text"])),
  "tail-audit-and-imported-calls": of(hi, agent([part("1")]), reply("1"), call("2", audit), call("3", importSource), result("3", importSource), call("4"), result("4")),
  "tail-front-on-inactive-branch": of(user("q", "u"), agent(["kept"], "m0", "u"), agent([part("1")], "m1", "gone"), reply("1", "m2", "m1"), call("2"), result("2"), agent(["end"], "m3", "m0")),
  "imported-calls-in-canonical-turn": of(hi, agent(["a"]), call("1", importSource), result("1", importSource), flat("copy", importSource)),
  "imported-result-only": of(hi, agent(["a"]), call("1"), result("1", importSource)),

  "discarded-flat-call": of(hi, call("1"), call("2"), skipped("1"), result("2")),
  "discarded-only-call": of(hi, call("1"), skipped("1"), flat("a")),
  "discarded-canonical-part": of(hi, agent(["a", part("1"), part("2"), "b", part("1")]), skipped("1"), reply("1"), reply("2")),
  "discarded-every-part": of(hi, agent([part("1")]), reply("1"), skipped("1")),
  "discarded-completed-result-remains": of(hi, agent([part("1")]), skipped("1")),
  "discarded-by-audit-result": of(hi, call("1"), skipped("1", audit), result("1")),
  "discarded-needs-both-markers": of(hi, call("1"), skipped("1", { executionStatus: "failed" }), call("2"), result("2", { executionStatus: "cancelled", result: { status: ["skipped"] } }), call("3"), result("3", { executionStatus: "cancelled", result: ["skipped"] })),
  "discarded-duplicate-status-key": of(hi, call("1"), '{"type":"tool_result","tool":"Read","toolCallId":"1","executionStatus":"cancelled","result":{"status":"x","st\\u0061tus":"skipped"}}'),
  "discarded-result-before-call": of(hi, skipped("1"), call("1"), result("1")),

  "recovered-moves-after-call": of(hi, call("1"), flat("a"), user("next"), result("1", recovered)),
  "recovered-several-keep-file-order": of(hi, call("1"), call("2"), user("next"), result("2", recovered), result("1", recovered)),
  "recovered-last-call-wins": of(hi, call("1"), result("1"), user("b"), call("1"), user("c"), result("1", recovered)),
  "recovered-audit-call-has-a-place": of(hi, call("1"), flat("a"), call("1", audit), user("next"), result("1", recovered)),
  "recovered-after-canonical-message": of(hi, agent([part("1")]), user("next"), result("1", recovered), flat("a")),
  "recovered-before-canonical-message": of(hi, call("1"), agent([part("2")]), reply("2"), result("1", recovered)),
  "recovered-tool-result-message-is-no-boundary": of(hi, call("1"), reply("9"), user("next"), result("1", recovered)),
  "recovered-audit-message-is-no-boundary": of(hi, call("1"), flat("a", audit), { ...user("b"), ...audit }, status, user("next"), result("1", recovered)),
  "recovered-interruption-is-no-boundary": of(hi, call("1"), interrupted(), user("next"), result("1", recovered)),
  "recovered-without-call-goes-last": of(hi, result("1", recovered), flat("a")),
  "recovered-in-canonical-turn-is-kept": of(hi, agent(["a"]), call("1"), result("1", recovered)),
  "recovered-audit-result-is-dropped": of(hi, call("1"), result("1", { ...recovered, ...audit }), flat("a")),
  "recovered-discarded": of(hi, call("1"), user("next"), skipped("1", recovered)),

  // 文字都由 TypeScript 从原文得到：数字写法、键序、重复键、脱敏和截断与逐行读取时相同。
  "text-from-original-lines": of(
    '{"content":"api_key=synthetic-example-value","type":"user_message"}', '{"type":"tool_call","tool":"Read","toolCallId":"1","args":{"b":1.50,"2":1e21,"1":-0,"token":"x","b":2.0}}',
    '{"type":"tool_result","tool":"Read","toolCallId":"1","result":{"z":1.0,"10":[1e-7],"9":"\\u00e9"}}', '{"type":"agent_message","message":{"content":[{"extra":1,"text":"t","type":"text"}],"role":"assistant"}}'
  ),
  "text-result-is-missing-or-null": of(hi, call("1", { args: undefined }), result("1", { result: undefined }), call("2", { args: null }), result("2", { result: null }), call("3", { args: [1] }), result("3", { result: false })),
  "text-parts-of-every-type": of(hi, agent([{ type: "reasoning", text: "r", providerMetadata: { b: 1, a: 2 } }, text("t"), { ...part("1"), invalid: true }]), '{"type":"agent_message","message":{"role":"toolResult","toolCallId":"1","toolName":"Read","content":[{"type":"image","data":"AA","mimeType":"image/png"},{"type":"text","text":"t"}]}}')
};
