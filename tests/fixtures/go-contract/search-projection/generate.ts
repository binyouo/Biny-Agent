// 用现有 TypeScript 实现生成 search-projection 契约样例。在仓库根目录运行：
//   node --import tsx tests/fixtures/go-contract/search-projection/generate.ts
// 会重写本目录的全部 *.json。样例说明见 README.txt，输入写在 cases-*.ts 里。
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectSessionSearchBatch } from "../../../../src/session/searchProjection.js";
import { contextStateCases } from "./cases-context-state.js";
import { fieldCases } from "./cases-fields.js";
import { lineCases, type CaseInput } from "./cases-lines.js";
import { acceptedNearRefusals, goErrors, refusedCases } from "./cases-refused.js";
import { publicMessageCases, tokenCases } from "./cases-text.js";

const cases: Record<string, CaseInput> = {};
for (const group of [lineCases, fieldCases, tokenCases, publicMessageCases, contextStateCases, acceptedNearRefusals, refusedCases]) {
  for (const [name, input] of Object.entries(group)) {
    if (!/^[a-z0-9-]+$/u.test(name)) throw new Error(`Case name is not a file name: ${name}`);
    if (Object.hasOwn(cases, name)) throw new Error(`Duplicate case name: ${name}`);
    cases[name] = input;
  }
}
for (const name of Object.keys(goErrors)) if (!Object.hasOwn(cases, name)) throw new Error(`goErrors names an unknown case: ${name}`);
for (const name of Object.keys(refusedCases)) if (!Object.hasOwn(goErrors, name)) throw new Error(`Refused case has no error code: ${name}`);

const directory = path.dirname(fileURLToPath(import.meta.url));
for (const file of readdirSync(directory)) if (file.endsWith(".json")) rmSync(path.join(directory, file));
let rows = 0;
for (const [name, input] of Object.entries(cases)) {
  const expected = projectSessionSearchBatch("text" in input ? Buffer.from(input.text, "utf8") : Buffer.from(input.base64, "base64"));
  rows += expected.rows.length;
  // 按字段成组的样例：写法归错了类，expected 仍然会照着实现生成，所以在这里核对。
  const kind = /^context-state-.*-(valid|invalid)$/u.exec(name)?.[1];
  const wanted = kind === "valid" && "text" in input ? input.text.split("\n").length - 1 : 0;
  if (kind && expected.rows.length !== wanted) throw new Error(`${name}: expected ${String(wanted)} rows, got ${String(expected.rows.length)}: ${expected.rows.map(row => row.content).join(", ")}`);
  writeFileSync(path.join(directory, `${name}.json`), `${JSON.stringify({ name, input, expected, goError: goErrors[name] }, null, 2)}\n`);
}
console.log(`Wrote ${String(Object.keys(cases).length)} search-projection cases with ${String(rows)} rows, ${String(Object.keys(goErrors).length)} refused by Go.`);
