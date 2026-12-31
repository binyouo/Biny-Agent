// 用现有 TypeScript 实现生成 read-page 契约样例。在仓库根目录运行：
//   node --import tsx tests/fixtures/go-contract/read-page/generate.ts
// 会重写本目录的全部 *.json。样例说明见 README.txt，输入和 goError 写在 cases-*.ts 里。
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { unmetRequirement, withReadPageCase, type ReadPageCase, type ReadPageCaseInput } from "../../../helpers/readPageCases.js";
import { readPageWithTool, readPageWithTypescript } from "../../../helpers/readPageReference.js";
import { expectedReadPageRefusal } from "../../../helpers/readPageRefusal.js";
import { chunkCases, invalidUtf8Cases } from "./cases-encoding.js";
import { changeCases, fileCases } from "./cases-files.js";
import { hashlineCases, limitCases } from "./cases-limits.js";
import { lineCases } from "./cases-lines.js";

const cases: Record<string, ReadPageCaseInput> = {};
for (const group of [lineCases, chunkCases, invalidUtf8Cases, limitCases, hashlineCases, fileCases, changeCases]) {
  for (const [name, input] of Object.entries(group)) {
    if (!/^[a-z0-9-]+$/u.test(name)) throw new Error(`Case name is not a file name: ${name}`);
    if (Object.hasOwn(cases, name)) throw new Error(`Duplicate case name: ${name}`);
    cases[name] = input;
  }
}

const contracts: ReadPageCase[] = [];
for (const [name, input] of Object.entries(cases)) {
  const unmet = unmetRequirement(input.requires);
  // 预期值取决于文件系统，条件不满足时算不出来。
  if (unmet) throw new Error(`${name}: this system does not meet "${unmet}". Generate on macOS as a regular user.`);
  contracts.push(await withReadPageCase(input, async prepared => {
    const expected = await readPageWithTypescript(prepared, input.params);
    // 途中改过的文件不能再读一遍来比较。
    if (!input.change) {
      const viaTool = await readPageWithTool(prepared, input.params);
      if (viaTool !== undefined && !isDeepStrictEqual(viaTool, expected)) {
        throw new Error(`${name}: the Read tool returns ${JSON.stringify(viaTool).slice(0, 300)}, the page assembly returns ${JSON.stringify(expected).slice(0, 300)}`);
      }
    }
    const refusal = expectedReadPageRefusal({ path: prepared.path, bytes: prepared.bytes, params: input.params, change: input.change, typescript: expected });
    if (refusal !== input.goError) throw new Error(`${name}: goError is ${String(input.goError)}, the refusal rules give ${String(refusal)}`);
    const hashline = Object.hasOwn(hashlineCases, name) ? await readPageWithTool(prepared, input.params, true) : undefined;
    if (Object.hasOwn(hashlineCases, name) && hashline === undefined) throw new Error(`${name}: the Read tool cannot read this path`);
    const { file, path: requested, withoutBase, params, change, requires, goError } = input;
    return { name, file, path: requested, withoutBase, params, change, requires, expected, hashline, goError };
  }));
}

const directory = path.dirname(fileURLToPath(import.meta.url));
for (const file of readdirSync(directory)) if (file.endsWith(".json")) rmSync(path.join(directory, file));
for (const contract of contracts) writeFileSync(path.join(directory, `${contract.name}.json`), `${JSON.stringify(contract, null, 2)}\n`);
const refused = contracts.filter(contract => contract.goError !== undefined);
const failing = contracts.filter(contract => "error" in contract.expected);
console.log(`Wrote ${String(contracts.length)} read-page cases: ${String(refused.length)} refused by Go, ${String(failing.length)} of them fail in TypeScript too.`);
