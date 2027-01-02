import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { GoBackendError } from "../src/runtime/goBackend/protocol.js";
import { seededRandom } from "./helpers/globCases.js";
import type { ReadPageResult } from "./helpers/readPageCases.js";
import { randomReadPage, randomReadPageShape } from "./helpers/readPageRandom.js";
import { describeReadPage, readPageWithTypescript } from "./helpers/readPageReference.js";
import { expectedReadPageRefusal } from "./helpers/readPageRefusal.js";

const seeds = [20_261_231, 7, 123_456_789];
const batches = 1_500;

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL(`../out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const skip = process.platform === "win32" ? "read.page 在 Windows 上不发请求"
  : !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

// 生成器退化成只出一两类输入时，差分通过也说明不了什么。
test("随机文件覆盖各类输入", { skip: process.platform === "win32" }, () => {
  const random = seededRandom(seeds[0]!);
  const seen = new Map<string, number>();
  const count = (name: string, hit: boolean) => { if (hit) seen.set(name, (seen.get(name) ?? 0) + 1); };
  for (let index = 0; index < batches; index += 1) {
    const shape = randomReadPageShape(random);
    const { bytes, startLine, lineCount } = randomReadPage(random, shape);
    const refusal = expectedReadPageRefusal({ path: "/file.txt", bytes, params: { startLine, lineCount }, typescript: { content: "", lines: 0, hasMore: false } });
    count(shape, true);
    count(refusal ?? "accepted", true);
    count("empty file", bytes.length === 0);
    count("crlf", bytes.includes("\r\n"));
    count("bare cr at end", bytes.at(-1) === 0x0d);
    count("no final newline", bytes.length > 0 && bytes.at(-1) !== 0x0a);
    count("byte order mark", bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
    count("multibyte", bytes.includes(Buffer.from("中")) || bytes.includes(Buffer.from("\u{1f600}")));
    count("over 64 KiB", bytes.length > 64 * 1024);
    count("start after first line", startLine > 1);
  }
  const expected = ["small", "invalid", "chunk", "line", "page", "accepted", "unsupported_text_encoding", "unsupported_line_length", "unsupported_page_size",
    "empty file", "crlf", "bare cr at end", "no final newline", "byte order mark", "multibyte", "over 64 KiB", "start after first line"];
  assert.deepEqual(expected.filter(name => (seen.get(name) ?? 0) < 5), [], JSON.stringify(Object.fromEntries(seen)));
  assert.ok(seen.get("accepted")! > batches / 3, JSON.stringify(Object.fromEntries(seen)));
});

for (const seed of seeds) {
  // 种子固定，所以失败可以重现。
  test(`随机文件（种子 ${String(seed)}）：真实的 biny-server 与 TypeScript 一致`, { skip, timeout: 300_000 }, async context => {
    const random = seededRandom(seed);
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "biny-read-page-diff-")));
    const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
    const differences: unknown[] = [];
    let accepted = 0;
    let refused = 0;
    try {
      for (let index = 0; index < batches; index += 1) {
        const { bytes, startLine, lineCount } = randomReadPage(random);
        const file = path.join(base, "file.txt");
        writeFileSync(file, bytes);
        const params = { startLine, lineCount };
        const typescript = await readPageWithTypescript({ base, path: file, bytes }, params);
        const refusal = expectedReadPageRefusal({ path: file, bytes, params, typescript });
        const expected = refusal ?? JSON.stringify(typescript);
        let actual: string;
        try {
          const result = await client.request("read.page", { path: file, ...params }, { timeoutMs: 10_000 }) as ReadPageResult;
          assert.deepEqual(Object.keys(result).sort(), ["content", "hasMore", "lines"]);
          actual = JSON.stringify(describeReadPage(result));
          accepted += 1;
        } catch (error) {
          if (!(error instanceof GoBackendError)) throw error;
          actual = error.reason;
          refused += 1;
        }
        // 只报告是第几批，不把内容写进失败信息；用同一个种子可以重现。
        if (actual !== expected) differences.push({ batch: index, bytes: bytes.length, startLine, lineCount, go: actual.startsWith("{") ? "result" : actual, typescript: expected.startsWith("{") ? "result" : expected });
      }
    } finally {
      await client.close();
      rmSync(base, { recursive: true, force: true });
    }
    context.diagnostic(`read-page differential: ${JSON.stringify({ seed, batches, accepted, refused, differences: differences.length })}`);
    assert.deepEqual(differences.slice(0, 20), [], `${String(differences.length)} 批不一致，共 ${String(batches)} 批`);
  });
}
