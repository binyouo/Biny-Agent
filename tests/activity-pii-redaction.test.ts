import assert from "node:assert/strict";
import { test } from "node:test";
import { invalidCustomRules, redactPII } from "../src/activity/alma/piiRedactor.js";

const redact = async (text: string, ...customRules: string[]): Promise<string> => (await redactPII(text, { customRules })).redacted;

test("hyphenated API keys are redacted whole", async () => {
  // 拼接出来的假密钥，避免被密钥扫描误报。
  for (const prefix of ["sk-ant-api03-", "sk-proj-", "sk-"]) {
    assert.equal(await redact(`key ${prefix}${"Fake0_-".repeat(6)} end`), "key [REDACTED:API_KEY] end", prefix);
  }
  assert.equal(await redact("risk-assessment-for-enterprise-customers"), "risk-assessment-for-enterprise-customers");
});

test("custom rules accept redundant escapes and report what cannot compile", async () => {
  assert.equal(await redact("call 555-1234 now", "\\d{3}\\-\\d{4}"), "call [REDACTED:CUSTOM] now");
  assert.equal(await redact("mail a-b.c@x", "[\\w-.]+@\\w"), "mail [REDACTED:CUSTOM]");
  assert.equal(await redact("姓名：张三 ok", "\\p{Script=Han}+"), "[REDACTED:CUSTOM]：[REDACTED:CUSTOM] ok");
  assert.equal(await redact("a(b", "a(b"), "[REDACTED:CUSTOM]", "写错的正则按原文匹配");
  assert.deepEqual(invalidCustomRules(["\\d{3}\\-\\d{4}", "a(b", "[\\w-.]+", "\\p{Nope}"]), [2, 4]);
});

test("overlapping matches are redacted as one range", async () => {
  assert.equal(await redact("id ABCDEFGH end", "ABCDE", "DEFGH"), "id [REDACTED:CUSTOM] end");
  assert.equal(await redact("ssn 123-45-6789 end", "ssn 123"), "[REDACTED:CUSTOM] end", "自定义规则和内置规则重叠时也不漏尾部");
});

test("a runaway rule neither blocks the host nor leaks the text", async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 20);
  try {
    const result = await redactPII("abcdefghijklmnopqrstuvwxyzabcdefghij", { customRules: ["(\\w+\\s?)+:"] });
    assert.deepEqual(result, { redacted: "[REDACTED:CUSTOM]", hits: { CUSTOM: 1 }, failed: true });
    assert.ok(ticks >= 10, "规则执行期间宿主应当继续响应");
  } finally { clearInterval(timer); }
});
