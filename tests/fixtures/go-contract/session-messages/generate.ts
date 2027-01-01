// 用现有 TypeScript 实现生成 session-messages 契约样例。在仓库根目录以普通用户运行：
//   node --import tsx tests/fixtures/go-contract/session-messages/generate.ts
// 会重写本目录的全部 *.json 和 schema/sources.json。说明见 README.txt，输入和 goError 写在 cases-*.ts 里。
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { messageSourceHashes } from "../../../helpers/eventRuleSources.js";
import { evaluateMessages, type MessagesCase, type MessagesCaseInput } from "../../../helpers/sessionMessagesCases.js";
import { withSummaryStorage } from "../../../helpers/sessionSummaryCases.js";
import { changeCases, lineCases, requestCases } from "./cases-file.js";
import { historyCases } from "./cases-history.js";
import { projectionCases } from "./cases-projection.js";
import { treeCases } from "./cases-tree.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
/** TypeScript 给出结果而 Go 拒绝的，除了文件、请求和途中变化，只能是这些。 */
const stricter = new Set(["change-evidence-twice-the-same", "execution-after-discard-default-operation", "last-line-without-newline", "lone-surrogate", "proto-key", "number-notation", "loose-timestamp", "invalid-utf8",
  "nesting-over-limit", "nesting-over-limit-outside-page", "nesting-over-limit-in-unused-field", "order-open-before-page-size", "page-size-over-limit"]);

void (async () => {
  const cases = new Map<string, MessagesCaseInput>();
  for (const group of [lineCases, historyCases, treeCases, projectionCases, requestCases, changeCases]) for (const [name, input] of Object.entries(group)) {
    if (!/^[a-z0-9-]+$/u.test(name) || cases.has(name)) throw new Error(`Bad or duplicate case name: ${name}`);
    cases.set(name, input);
  }
  const contracts: MessagesCase[] = [];
  await withSummaryStorage(async storage => {
    for (const [name, input] of cases) {
      const { expected, output, error, byRule } = await evaluateMessages(storage, input).catch((failure: unknown) => { throw new Error(`${name}: ${(failure as Error).message}`); });
      // size 与文件不符和途中的改动取决于文件系统，规则函数看不到，goError 只有手写的。
      if (!/^(?:change-(?!evidence)|size-)/u.test(name) && input.goError !== byRule) throw new Error(`${name}: goError is ${String(input.goError)}, the rules give ${String(byRule)}`);
      if (error !== undefined && input.goError === undefined) throw new Error(`${name}: TypeScript fails with ${error} but Go is expected to accept`);
      const byContent = !Object.hasOwn(requestCases, name) && !Object.hasOwn(changeCases, name);
      if (byContent && input.goError !== undefined && input.goError !== "unsupported_open_tool_call" && error === undefined && !stricter.has(name)) throw new Error(`${name}: TypeScript accepts what Go refuses with ${input.goError}`);
      contracts.push({ name, ...input, expected: input.goError === undefined || input.change ? expected : undefined, output, error, goError: input.goError });
    }
  });
  for (const file of readdirSync(directory)) if (file.endsWith(".json")) rmSync(path.join(directory, file));
  for (const contract of contracts) writeFileSync(path.join(directory, `${contract.name}.json`), `${formatted(contract)}\n`);
  writeFileSync(path.join(directory, "schema/sources.json"), `${JSON.stringify(messageSourceHashes(), null, 2)}\n`);
  const reasons: Record<string, number> = {};
  for (const { goError } of contracts) reasons[goError ?? "accepted"] = (reasons[goError ?? "accepted"] ?? 0) + 1;
  console.log(`Wrote ${String(contracts.length)} session-messages cases.`, JSON.stringify(reasons));
})().catch((error: unknown) => { console.error(error); process.exitCode = 1; });

/** 每条消息写一行，差异才看得清。 */
function formatted({ expected, ...contract }: MessagesCase): string {
  const messages = expected?.messages.map(message => `      ${JSON.stringify(message)}`).join(",\n");
  return JSON.stringify({ ...contract, expected: expected && { ...expected, messages: "@messages" } }, null, 2).replace('"@messages"', () => messages ? `[\n${messages}\n    ]` : "[]");
}
