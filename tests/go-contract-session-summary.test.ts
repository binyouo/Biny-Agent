import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { GoBackendError, goBackendMethodRevisions } from "../src/runtime/goBackend/protocol.js";
import { sessionEventSchema } from "../src/session/events.js";
import { describeSchema } from "./helpers/contextStateSchema.js";
import { eventRuleHashes, ruleSource, summarySourceHashes, type RuleSourceFile, type SummarySourceFile } from "./helpers/eventRuleSources.js";
import { deviceText, expectedOf, summaryFiles, withSummaryStorage, type SummaryCase, type SummaryFacts, type SummaryParams } from "./helpers/sessionSummaryCases.js";
import { expectedSummaryBindingRefusal, expectedSummaryRefusal, expectedSummaryRequestRefusal } from "./helpers/sessionSummaryRefusal.js";
import { shortFacts, typescriptSummary } from "./helpers/sessionSummaryReference.js";

const directory = new URL("./fixtures/go-contract/session-summary/", import.meta.url);
const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort().map(file => JSON.parse(readFileSync(new URL(file, directory), "utf8")) as SummaryCase);
const manifestText = readFileSync(new URL("schema/fields.json", directory), "utf8");
const rulesText = readFileSync(new URL("schema/rules.json", directory), "utf8");
const skip = process.platform === "win32" && "会话目录的权限和文件形态按 POSIX 准备";

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL("../out/native/biny-server", import.meta.url));
const skipGo = skip || !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

test("会话事件的字段、枚举和限制与契约清单一致", () => {
  assert.deepEqual(describeSchema(sessionEventSchema, "event"), JSON.parse(manifestText),
    "sessionEventSchema 与契约清单不同。请同步 Go 的校验、session-summary/schema/fields.json、README.txt 和样例，并提高 session.summary 的修订号");
});

test("规则函数和手写校验的源码与登记的哈希一致，schema 里的每个规则都登记了", () => {
  const { hashes, schemaRules } = eventRuleHashes();
  assert.deepEqual(hashes, JSON.parse(rulesText),
    "会话事件的校验函数改了。行为有变化时同步 Go 的校验、样例和 README.txt，并提高 session.summary（涉及两种消息时还有 search.project）的修订号；然后运行 generate.ts");
  const rules = new Set<unknown>();
  describeSchema(sessionEventSchema, "event", rules);
  assert.equal(schemaRules, rules.size, "sessionEventSchema 里有规则函数不在 eventRuleSources.ts 的文件里");
});

test("字段清单或校验函数改动时必须提高修订号", () => {
  const digest = (fields: Record<string, string>, rules: Record<string, string>) => createHash("sha256").update(JSON.stringify([fields, rules])).digest("hex");
  const only = (record: Record<string, string>, keep: (key: string) => boolean) => Object.fromEntries(Object.entries(record).filter(([key]) => keep(key)));
  const fields = JSON.parse(manifestText) as Record<string, string>;
  const rules = JSON.parse(rulesText) as Record<string, string>;
  /** 每个修订号对应的内容。行为改变时加一项，不改已有的项。 */
  const summary: Record<number, string> = { 1: "1500ca12c0560ad9da4923f39775424158f35c7c3eec218754efbac9767ee01f" };
  assert.equal(digest(fields, rules), summary[goBackendMethodRevisions["session.summary"]!], "校验变了而 session.summary 的修订号没有变：旧的 biny-server 会被当成支持新规则");
  // search.project 只关心两种消息：别的事件不论是否合格都没有索引行。
  const search: Record<number, string> = { 2: "a2ffa18fb4a2441f000834a9baeb1f6e6f00d3444f0109d1345c475106a75048" };
  assert.equal(digest(
    only(fields, key => /^event(?:$|\/1$|\/2|\/1<(?:user|assistant)_message>)/u.test(key)), only(rules, key => !/^src\/(?:tools\/|session\/toolOptimization)/u.test(key))
  ), search[goBackendMethodRevisions["search.project"]!], "两种消息的校验变了而 search.project 的修订号没有变");
});

test("逐行解析、汇总和消息清理的源码与登记的哈希一致", () => {
  assert.deepEqual(summarySourceHashes(), JSON.parse(readFileSync(new URL("schema/summary.json", directory), "utf8")),
    "TS 这里变了，Go 的 session.summary 要同步核对：有差异的函数是 Go 照着实现的。行为有变化时同步 Go、样例和 README.txt，并提高 session.summary（涉及助手消息的清理时还有 search.project）的修订号；然后运行 generate.ts");
});

test("逐行解析里加规则、汇总和两种消息的清理改动都能看出来；注释和空白不算", () => {
  const original = summarySourceHashes();
  const changed = (file: SummarySourceFile, ...edits: [from: string, to: string][]) => summarySourceHashes(target => {
    let text = ruleSource(target);
    if (target !== file) return text;
    for (const [from, to] of edits) {
      assert.ok(text.includes(from), from);
      text = text.replaceAll(from, () => to);
    }
    return text;
  });
  const events = "src/session/events.ts";
  const messages = "src/session/publicMessage.ts";
  const parsed = "    const event = validateSessionEvent(parsed, lineNumber);\n";
  const skipped = 'event.metadata?.queuedDelivery === "steer" || event.metadata?.queuedDelivery === "queue"';
  for (const [name, file, ...edits] of [
    ["解析里的新规则", events, [parsed, `${parsed}    if (event.time === "") throw new Error("empty time");\n`]],
    ["新的用户包裹", messages, ["  const firstAttemptMarker =", '  if (content.startsWith("<wrapped>")) return content.slice(9);\n  const firstAttemptMarker =']],
    ["新的助手标签", messages, ["  content = stripReasoningEnvelope(content);", '  content = stripReasoningEnvelope(content).replaceAll("<biny_note>", "");']],
    ["汇总里的排队回执", events, [`    && !(event.auditOnly && (${skipped})));`, "    && !event.auditOnly);"]],
    ["两处的排队回执", events, [skipped, 'event.metadata?.queuedDelivery === "steer"']],
    ["行长的上限", "src/session/limits.ts", ["maxSessionEventLineBytes = 16 * 1024 * 1024 - 1", "maxSessionEventLineBytes = 16 * 1024 * 1024"]]
  ] as [string, SummarySourceFile, ...[string, string][]][]) assert.notDeepEqual(changed(file, ...edits), original, name);
  assert.deepEqual(changed("src/session/limits.ts", ["sessionReadChunkBytes = 64 * 1024", "sessionReadChunkBytes = 32 * 1024"]), original);
  assert.deepEqual(changed(events, [parsed, `    // 注释\n  ${parsed}`]), original);
});

// Go 的校验是照着这个版本的 zod 的行为写的，例如整数、严格对象和可选字段怎样判断。
test("zod 的版本没有变", () => {
  const { version } = createRequire(import.meta.url)("zod/package.json") as { version: string };
  const { dependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
  assert.deepEqual([version, dependencies.zod], ["4.6.7", "4.6.7"],
    "zod 的版本变了。Go 的 session.summary 和 search.project 照着 zod 4.6.7 的行为校验，升级后要重新核对 Go 一侧的规则：重新生成样例看有没有差异，带真实的 biny-server 跑 go-contract，再改这里的版本");
});

test("规则函数的内容变了而报错文字没变、外层加了规则、快速路径放宽，都能看出来；注释和空白不算", () => {
  const original = eventRuleHashes();
  const changed = (file: RuleSourceFile, from: string, to: string) => {
    const text = ruleSource(file);
    assert.equal(text.split(from).length, 2, from);
    return eventRuleHashes(target => target === file ? text.replace(from, () => to) : ruleSource(target));
  };
  const events = "src/session/events.ts";
  const context = "src/session/contextSchema.ts";
  for (const [file, from, to] of [
    [context, "value.retryAfter >= value.failedAt", "value.retryAfter > value.failedAt"], [context, "Number.isFinite(Date.parse(value))", "!Number.isNaN(Date.parse(value))"],
    ["src/session/toolOptimization.ts", "value.beforeTokens - value.afterTokens", "value.beforeTokens"], ["src/tools/file/fileChange.ts", 'change.operation === "move"', 'change.operation === "create"'],
    ["src/session/runtimeEvent.ts", "(candidate.eventSeq as number) < 1", "(candidate.eventSeq as number) < 0"],
    [events, "Number.isInteger(value.steps)", "Number.isSafeInteger(value.steps)"], [events, 'new Set(["completed", "incomplete"', 'new Set(["done", "completed", "incomplete"'],
    [events, "value === undefined || isPlainRecord(value)", "value === undefined || value === null || isPlainRecord(value)"], [events, "const fast = fastValidateSessionEvent(value);", "const fast = value as SessionEvent;"]
  ] as const) assert.notDeepEqual(changed(file, from, to).hashes, original.hashes, from);
  const outer = ".and(z.object({ importSource: sessionImportSourceSchema.optional() }).passthrough());";
  assert.equal(changed(events, outer, outer.replace(/;$/u, '.refine(() => true, "rule");')).schemaRules, original.schemaRules + 1);
  assert.notDeepEqual(describeSchema(sessionEventSchema.refine(() => true, "rule"), "event"), describeSchema(sessionEventSchema, "event"));
  assert.throws(() => changed(events, outer, outer.replace(/;$/u, ".refine(rule);")), /直接写成函数/u);
  assert.deepEqual(changed(events, "  const fast = fastValidateSessionEvent(value);", "  // 注释\n    const fast =   fastValidateSessionEvent(value);").hashes, original.hashes);
});

// 样例的 size 写在请求里，文件本身放不下，所以判定函数自己的上限在这里核对。
test("判定函数的文件大小上限是 128 MiB，并且先于最后一行的判断", () => {
  const limit = 128 * 1024 * 1024;
  const bytes = Buffer.alloc(limit + 1, "x");
  assert.equal(expectedSummaryRefusal(bytes), "unsupported_file_size");
  assert.equal(expectedSummaryRefusal(bytes.subarray(0, limit)), "unsupported_file_tail");
});

test("session-summary 样例：TypeScript 的结果与 expected 一致，goError 与拒绝规则一致", { skip, timeout: 120_000 }, async context => {
  assert.ok(cases.length > 0);
  await withSummaryStorage(async storage => {
    for (const contract of cases) {
      const unmet = contract.requires?.includes("unprivileged") && process.getuid?.() === 0;
      await context.test(contract.name, { skip: unmet }, async () => {
        for (const { bytes, variant } of summaryFiles(contract)) {
          const { expected, turnStatus, error, goError } = expectedOf(contract, variant);
          const where = variant === undefined ? undefined : contract.variants!.lines[variant]!.line.slice(0, 300);
          await storage.withFile(contract, bytes, async ({ session, file, params }) => {
            const actual = await typescriptSummary(storage.workspace, session, file, bytes);
            assert.deepEqual({ expected: actual.expected, turnStatus: actual.turnStatus, error: actual.error }, { expected, turnStatus, error }, where);
            // TypeScript 报错的文件 Go 都必须拒绝。
            if (error !== undefined) assert.notEqual(goError, undefined, where);
            const byRequest = expectedSummaryRequestRefusal(params);
            const binding = byRequest === undefined && contract.change === undefined ? expectedSummaryBindingRefusal(params as SummaryParams) : undefined;
            // 超过上限的 size 在请求里，文件本身没有那么大。size 与文件不符和途中的改动取决于文件系统，规则函数看不到。
            const byRule = byRequest ?? binding ?? expectedSummaryRefusal(bytes);
            if (/^(?:change|size)-/u.test(contract.name) && byRule !== goError) assert.match(goError!, /^unsupported_file_(?:access|binding|change|size|tail)$/u);
            else assert.equal(byRule, goError, where);
          });
        }
      });
    }
  });
});

test("session-summary Go：真实的 biny-server 与样例一致", { skip: skipGo, timeout: 120_000 }, async context => {
  const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
  try {
    await withSummaryStorage(async storage => {
      for (const contract of cases) {
        const unmet = contract.requires?.includes("unprivileged") && process.getuid?.() === 0;
        // 读的途中改文件的动作插不进真实的二进制，由 Go 的单元测试核对。
        await context.test(contract.name, { skip: unmet || contract.change !== undefined }, async () => {
          for (const { bytes, variant } of summaryFiles(contract)) {
            const { expected, goError } = expectedOf(contract, variant);
            const where = variant === undefined ? undefined : contract.variants!.lines[variant]!.line.slice(0, 300);
            await storage.withFile(contract, bytes, async ({ file, params }) => {
              const reply = await client.request("session.summary", params as Record<string, unknown>, { timeoutMs: 10_000 }).catch((error: unknown) => {
                if (error instanceof GoBackendError) return error;
                throw error;
              });
              if (goError !== undefined) { assert.equal(reply instanceof GoBackendError ? reply.reason : "accepted", goError, where); return; }
              if (reply instanceof GoBackendError) assert.fail(`${reply.reason} ${where ?? ""}`);
              const { file: identity, ...facts } = reply as SummaryFacts<string> & { file: unknown };
              const { dev, ino, size, mtimeNs, ctimeNs } = lstatSync(file, { bigint: true });
              assert.deepEqual(identity, { dev: deviceText(dev), ino: String(ino), size: String(size), mtimeNs: String(mtimeNs), ctimeNs: String(ctimeNs) }, where);
              assert.deepEqual(shortFacts(facts), expected, where);
            });
          }
        });
      }
    });
  } finally {
    await client.close();
  }
});
