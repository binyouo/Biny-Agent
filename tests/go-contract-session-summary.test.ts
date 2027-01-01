import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { GoBackendError } from "../src/runtime/goBackend/protocol.js";
import { sessionEventSchema } from "../src/session/events.js";
import { describeSchema } from "./helpers/contextStateSchema.js";
import { deviceText, expectedOf, summaryFiles, withSummaryStorage, type SummaryCase, type SummaryFacts } from "./helpers/sessionSummaryCases.js";
import { expectedSummaryRefusal, expectedSummaryRequestRefusal } from "./helpers/sessionSummaryRefusal.js";
import { shortFacts, typescriptSummary } from "./helpers/sessionSummaryReference.js";

const directory = new URL("./fixtures/go-contract/session-summary/", import.meta.url);
const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort().map(file => JSON.parse(readFileSync(new URL(file, directory), "utf8")) as SummaryCase);
const manifestText = readFileSync(new URL("schema/fields.json", directory), "utf8");
const skip = process.platform === "win32" && "会话目录的权限和文件形态按 POSIX 准备";

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL("../out/native/biny-server", import.meta.url));
const skipGo = skip || !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

test("会话事件的字段、枚举和限制与契约清单一致", () => {
  assert.deepEqual(describeSchema(sessionEventSchema, "event"), JSON.parse(manifestText),
    "sessionEventSchema 与契约清单不同。请同步 Go 的校验、session-summary/schema/fields.json、README.txt 和样例，并提高 session.summary 的修订号");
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
            const byRule = expectedSummaryRequestRefusal(params) ?? expectedSummaryRefusal(bytes);
            // 打开、绑定、大小不符和途中的改动取决于文件系统，规则函数看不到。
            if (/^(?:file|change|size|directory|binding)-/u.test(contract.name) && byRule !== goError) assert.match(goError!, /^unsupported_file_(?:access|binding|change|size|tail)$/u);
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
