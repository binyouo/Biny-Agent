import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { GoBackendError } from "../src/runtime/goBackend/protocol.js";
import { projectSessionSearchBatch } from "../src/session/searchProjection.js";
import { seededRandom } from "./helpers/globCases.js";
import { canonicalJson, expectedGoRefusal, randomSearchBatch } from "./helpers/searchProjectionCases.js";

const seed = 20_261_231;
const batches = 4_000;

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL(`../out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const skip = !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

test("拒绝判定与样例的 goError 一致", () => {
  const directory = fileURLToPath(new URL("./fixtures/go-contract/search-projection/", import.meta.url));
  const files = readdirSync(directory).filter(file => file.endsWith(".json"));
  assert.ok(files.length > 0);
  for (const file of files) {
    const { input, goError } = JSON.parse(readFileSync(path.join(directory, file), "utf8")) as { input: { text: string } | { base64: string }; goError?: string };
    const bytes = "text" in input ? Buffer.from(input.text, "utf8") : Buffer.from(input.base64, "base64");
    assert.equal(expectedGoRefusal(bytes), goError, file);
  }
});

// 生成器退化成只出一两类输入时，差分通过也说明不了什么。
test("随机会话行覆盖各类输入", () => {
  const random = seededRandom(seed);
  const seen = new Map<string, number>();
  const count = (name: string, hit: boolean) => { if (hit) seen.set(name, (seen.get(name) ?? 0) + 1); };
  for (let index = 0; index < batches; index += 1) {
    const bytes = randomSearchBatch(random);
    const text = bytes.toString("utf8");
    const { rows } = projectSessionSearchBatch(bytes);
    const refusal = expectedGoRefusal(bytes);
    count("empty batch", bytes.length === 0);
    count("no rows", bytes.length > 0 && rows.length === 0);
    count("rows", rows.length > 0);
    count("many rows", rows.length >= 5);
    count("accepted with rows", refusal === undefined && rows.length > 0);
    count(refusal ?? "accepted", true);
    count("skipped line between rows", rows.some((row, at) => at > 0 && row.line > rows[at - 1]!.line + 1));
    count("incomplete last line", bytes.length > 0 && bytes.at(-1) !== 0x0a);
    count("crlf", text.includes("\r\n"));
    count("byte order mark", text.includes("\ufeff"));
    count("invalid utf-8", text.includes("\ufffd") && !bytes.includes(Buffer.from("\ufffd")));
    count("user row", rows.some(row => row.role === "user"));
    count("assistant row", rows.some(row => row.role === "assistant"));
    count("row without messageId", rows.some(row => row.messageId === undefined));
    count("row with empty messageId", rows.some(row => row.messageId === ""));
    count("row with time", rows.some(row => row.time !== undefined));
    count("row without tokens", rows.some(row => row.tokens === ""));
    count("han tokens", rows.some(row => /[\u4e00-\u9fff]{2}/u.test(row.tokens)));
    count("kana tokens", rows.some(row => /[\u3040-\u30ff]/u.test(row.tokens)));
    count("dotted capital i", rows.some(row => row.content.includes("İ")));
    count("kelvin sign", rows.some(row => row.content.includes("\u212a")));
    count("final sigma", rows.some(row => row.content.includes("Σ")));
    count("supplementary plane", rows.some(row => /[\u{10000}-\u{10ffff}]/u.test(row.content)));
    count("long content", rows.some(row => row.content.length > 2_000));
    count("duplicate key", /"content":.*"content":|"type":.*"type":/u.test(text));
    count("escaped key", /"(?:\\u00[67][0-9a-f]|[a-z])*\\u00[0-9a-f]{2}[^"]*":/iu.test(text));
    count("queued receipt", /"auditOnly":true/u.test(text) && /"queuedDelivery":"(?:steer|queue)"/u.test(text));
    count("think tag in row", rows.some(row => row.role === "user" && row.content.includes("<think>")));
    count("code fence", rows.some(row => /```|~~~/u.test(row.content)));
    count("notification tag", text.includes("<biny_notification>"));
    count("number notation", /"(?:eventSeq|record|size)":(?:1e0|100e-2|0\.9999999999999999999|9007199254740991\.4)/u.test(text));
  }
  const expected = [
    "empty batch", "no rows", "rows", "many rows", "accepted", "accepted with rows", "unsupported_lone_surrogate", "unsupported_nesting_depth", "unsupported_proto_key", "unsupported_message_field",
    "skipped line between rows", "incomplete last line", "crlf", "byte order mark", "invalid utf-8", "user row", "assistant row", "row without messageId", "row with empty messageId", "row with time",
    "row without tokens", "han tokens", "kana tokens", "dotted capital i", "kelvin sign", "final sigma", "supplementary plane", "long content", "duplicate key", "escaped key", "queued receipt",
    "think tag in row", "code fence", "notification tag", "number notation"
  ];
  assert.deepEqual(expected.filter(name => (seen.get(name) ?? 0) < 5), [], JSON.stringify(Object.fromEntries(seen)));
  // 至少三分之一的批要走到 Go 的计算并产生行，否则差分只是在比较拒绝和空结果。
  assert.ok(seen.get("accepted with rows")! > batches / 3, JSON.stringify(Object.fromEntries(seen)));
});

// 样例只能覆盖想得到的组合。种子固定，所以失败可以重现。
test("随机会话行：真实的 biny-server 与 TypeScript 一致", { skip, timeout: 120_000 }, async () => {
  const random = seededRandom(seed);
  const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
  const differences: unknown[] = [];
  let refused = 0;
  try {
    const queue = Array.from({ length: batches }, (_value, index) => ({ index, bytes: randomSearchBatch(random) }));
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let item = queue.pop(); item !== undefined; item = queue.pop()) {
        const { index, bytes } = item;
        const expected = expectedGoRefusal(bytes) ?? canonicalJson(projectSessionSearchBatch(bytes));
        let actual: string;
        try {
          actual = canonicalJson(await client.request("search.project", { contentBase64: bytes.toString("base64") }, { timeoutMs: 10_000 }));
        } catch (error) {
          if (!(error instanceof GoBackendError)) throw error;
          actual = error.reason;
          refused += 1;
        }
        // 只报告是第几批，不把内容写进失败信息；用同一个种子可以重现。
        if (actual !== expected) differences.push({ batch: index, bytes: bytes.length, go: actual.startsWith("{") ? "result" : actual, typescript: expected.startsWith("{") ? "result" : expected });
      }
    }));
  } finally {
    await client.close();
  }
  assert.deepEqual(differences.slice(0, 20), [], `${String(differences.length)} 批不一致，共 ${String(batches)} 批，Go 拒绝 ${String(refused)} 批`);
});
