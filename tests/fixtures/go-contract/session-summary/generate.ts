// 用现有 TypeScript 实现生成 session-summary 契约样例。在仓库根目录以普通用户运行：
//   node --import tsx tests/fixtures/go-contract/session-summary/generate.ts
// 会重写本目录的全部 *.json、schema/fields.json、schema/rules.json 和 schema/summary.json。样例说明见 README.txt，输入和 goError 写在 cases-*.ts 里。
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { sessionEventSchema } from "../../../../src/session/events.js";
import { describeSchema } from "../../../helpers/contextStateSchema.js";
import { eventRuleHashes, summarySourceHashes } from "../../../helpers/eventRuleSources.js";
import { expectedSummaryBindingRefusal, expectedSummaryRefusal, expectedSummaryRequestRefusal } from "../../../helpers/sessionSummaryRefusal.js";
import { typescriptSummary } from "../../../helpers/sessionSummaryReference.js";
import { summaryFiles, withSummaryStorage, type SummaryCase, type SummaryCaseInput, type SummaryExpected, type SummaryParams, type SummaryVariant } from "../../../helpers/sessionSummaryCases.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
// forms.ts 读这份清单来生成写法，所以先写清单，再加载样例输入。
const manifest = path.join(directory, "schema/fields.json");
const described = `${JSON.stringify(describeSchema(sessionEventSchema, "event"), null, 2)}\n`;
let stored = "";
try { stored = readFileSync(manifest, "utf8"); } catch { /* 第一次生成 */ }
if (stored !== described) writeFileSync(manifest, described);
writeFileSync(path.join(directory, "schema/rules.json"), `${JSON.stringify(eventRuleHashes().hashes, null, 2)}\n`);
writeFileSync(path.join(directory, "schema/summary.json"), `${JSON.stringify(summarySourceHashes(), null, 2)}\n`);

void (async () => {
  const { lineCases } = await import("./cases-lines.js");
  const { eventCases } = await import("./cases-events.js");
  const { textCases } = await import("./cases-text.js");
  const { changeCases, fileCases, refusedCases, requestCases } = await import("./cases-refused.js");
  const cases: Record<string, SummaryCaseInput> = {};
  for (const group of [lineCases, eventCases, textCases, refusedCases, requestCases, fileCases, changeCases]) {
    for (const [name, input] of Object.entries(group)) {
      if (!/^[a-z0-9-]+$/u.test(name)) throw new Error(`Case name is not a file name: ${name}`);
      if (Object.hasOwn(cases, name)) throw new Error(`Duplicate case name: ${name}`);
      cases[name] = input;
    }
  }

  /** 下面两类是 TypeScript 给出摘要而 Go 拒绝的字段写法，其余的拒绝必须对应 TypeScript 的报错。 */
  const stricter = new Set(["unsupported_timestamp_format", "unsupported_invalid_event"]);
  const contracts: SummaryCase[] = [];
  await withSummaryStorage(async storage => {
    for (const [name, input] of Object.entries(cases)) {
      const results: (SummaryExpected & { variant?: number })[] = [];
      for (const { bytes, variant } of summaryFiles(input)) {
        await storage.withFile(input, bytes, async ({ session, file, params }) => {
          const typescript = await typescriptSummary(storage.workspace, session, file, bytes);
          const byRequest = expectedSummaryRequestRefusal(params);
          const binding = byRequest === undefined && input.change === undefined ? expectedSummaryBindingRefusal(params as SummaryParams) : undefined;
          const byRule = byRequest ?? binding ?? expectedSummaryRefusal(bytes);
          // 大小与文件不符和途中的改动取决于文件系统，规则函数看不到，goError 只有手写的。
          const handwritten = /^(?:change|size)-/u.test(name) && input.goError !== byRule;
          if (variant === undefined && !handwritten && input.goError !== byRule) throw new Error(`${name}: goError is ${String(input.goError)}, the refusal rules give ${String(byRule)}`);
          const goError = variant === undefined ? input.goError : byRule;
          if (typescript.error !== undefined && goError === undefined) throw new Error(`${name}: TypeScript fails with ${typescript.error} but Go is expected to accept`);
          if (variant !== undefined && goError !== undefined && typescript.error === undefined && !stricter.has(goError)) throw new Error(`${name}: unexpected ${goError}`);
          results.push({ ...typescript, goError, variant });
        });
      }
      const { variants, ...rest } = input;
      if (!variants) {
        const { expected, turnStatus, error, goError } = results[0]!;
        contracts.push({ name, ...rest, expected, turnStatus, error, goError });
        continue;
      }
      const shared = results.find(result => result.expected)?.expected;
      const lines = results.map(({ expected, turnStatus, error, goError, variant }): SummaryVariant =>
        ({ line: variants.lines[variant!]!.line, expected: isDeepStrictEqual(expected, shared) ? undefined : expected, turnStatus, error, goError }));
      contracts.push({ name, ...rest, variants: { ...variants, lines }, expected: shared });
    }
  });

  for (const file of readdirSync(directory)) if (file.endsWith(".json")) rmSync(path.join(directory, file));
  for (const contract of contracts) {
    const { variants, ...rest } = contract;
    // 一行写一种写法，差异才看得清。
    const text = JSON.stringify(variants ? { ...rest, variants: { ...variants, lines: "@lines" } } : rest, null, 2);
    writeFileSync(path.join(directory, `${contract.name}.json`), `${text.replace('"@lines"', () => `[\n${variants!.lines.map(line => `      ${JSON.stringify(line)}`).join(",\n")}\n    ]`)}\n`);
  }
  const all = contracts.flatMap(contract => contract.variants?.lines ?? [contract]);
  const reasons: Record<string, number> = {};
  for (const { goError } of all) if (goError) reasons[goError] = (reasons[goError] ?? 0) + 1;
  const refused = all.filter(({ goError }) => goError !== undefined);
  console.log(`Wrote ${String(contracts.length)} session-summary cases with ${String(all.length)} session files: ${String(refused.length)} refused by Go, ${String(refused.filter(({ error }) => error === undefined).length)} of them accepted by TypeScript.`);
  console.log(JSON.stringify(reasons, null, 2));
})().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
