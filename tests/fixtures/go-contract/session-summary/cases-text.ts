// session-summary 样例的输入，第三部分：首条用户消息和末条助手消息的文字清理（publicMessage.ts）。
import type { SummaryCaseInput } from "../../../helpers/sessionSummaryCases.js";
import { publicMessageCases } from "../search-projection/cases-text.js";
import { user } from "./cases-lines.js";

const users = (...contents: string[]): SummaryCaseInput => ({ variants: { before: "", after: "", lines: contents.map(content => ({ line: user(content) })) } });
const marker = "\n\nThis is a verifier-driven task.";
const continuation = "Continue the same project-level task autonomously.";
const objective = "\n\nOriginal objective: ";
const feedback = "\n\nPrevious attempt feedback:";
/** trim 去掉和不去掉的字符。 */
const spaces = [" \t\r\n\u000b\u000c", "\u00a0\ufeff\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000", "\u0085", "\u200b", "\u180e", "\u0000", "\u001f"];

export const textCases: Record<string, SummaryCaseInput> = {
  "user-text-plain": users("plain", "  kept spaces  ", "<think>kept</think> x", "a<biny_notification>kept</biny_notification>", "</skill>", ...spaces),
  "user-text-skill": users(
    '<skill name="review">body</skill>\n\ndo it', '<skill name="review">body</skill>', '<skill name="review">body</skill> \n\t', '<skill name="review">no end', '<skill name="">body</skill>x', '<skill name="a" path="b">body</skill>x', '<skill path="b" name="a">body</skill>x',
    '<skill path="b"name="a">body</skill>x', '<skill data-name="a">body</skill>x', '<skill xname="a">body</skill>x', '<skill éname="a">body</skill>x', '<skill _name="a">body</skill>x', '<skill name="a" name="b">body</skill>x', '<skill name="a>b">body</skill>x', '<skill n=">" name="a">body</skill>x',
    '<skill\nname="multi\nline">body</skill>x', '<skillname="a">body</skill>x', '<skills name="a">body</skill>x', '<skill-x name="a">body</skill>x', '<skillé name="a">body</skill>x', ' <skill name="a">body</skill>x', '<Skill name="a">body</Skill>x', "<skill name='a'>body</skill>x",
    '<skill name="技能 🙂">body</skill>\n继续', '<skill name="a">one</skill>two</skill>three', '<skill name="a"></skill>x', `<skill name="a">b</skill>x${marker}`, '<skill name="a"', '<skill name="a" x="</skill>">b</skill>x',
    ...spaces.map(space => `<skill name="a">b</skill>${space}x${space}`)
  ),
  "user-text-verifier": users(`objective${marker} rest`, `objective \n\t${marker}`, marker, `${marker}again${marker}`, `a${marker}b${marker}`, "objective\nThis is a verifier-driven task.", `a${marker.slice(0, -1)}`, `${continuation}${objective}x${feedback}y${marker}`, ...spaces.map(space => `${space}a${space}${marker}`)),
  "user-text-continuation": users(
    `${continuation}${objective}the task${feedback} failed`, `${continuation} more${objective} the task \n${feedback}`, `${continuation}${objective}${feedback}`, continuation, `${continuation}${objective}no feedback`, `${continuation}${feedback}no objective`, `${continuation}${feedback}a${objective}b`,
    `${continuation}${feedback}a${objective}b${feedback}c`, `${continuation}${objective}a${objective}b${feedback}c`, `${continuation}${objective}a${feedback}b${feedback}c`, ` ${continuation}${objective}a${feedback}`, `${continuation.toLowerCase()}${objective}a${feedback}`,
    `${continuation}${objective.trimEnd()}${feedback}x`, ...spaces.map(space => `${continuation}${objective}${space}a${space}${feedback}`)
  ),
  "user-text-not-truncated": users("👨‍👩‍👧".repeat(3_000), `<skill name="${"n".repeat(5_000)}">b</skill>x`)
};

// 助手文字的清理与 search-projection 的样例相同，那边清理后没有正文的消息不产生行，这里照样是结果。
for (const [name, input] of Object.entries(publicMessageCases)) {
  if (!("text" in input)) throw new Error(`${name} is not text`);
  textCases[name.replace(/^public-/u, "text-")] = { variants: { before: `${user("hi")}\n`, after: "", lines: input.text.split("\n").filter(Boolean).map(line => ({ line })) } };
}
