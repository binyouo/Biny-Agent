import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { GoBackendError } from "../src/runtime/goBackend/protocol.js";
import { projectSessionSearchBatch } from "../src/session/searchProjection.js";
import { seededRandom } from "./helpers/globCases.js";
import { contextStateSchema } from "../src/session/contextSchema.js";
import { hasLooseTime } from "./helpers/contextStateCases.js";
import { canonicalJson, expectedGoRefusal, longLineBatches, randomSearchBatch } from "./helpers/searchProjectionCases.js";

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
    const bytes = randomSearchBatch(random, longLineBatches.get(index));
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
    // 数字写法的范围：指数的绝对值 999 和 1000 以上，指数之前恰好 100 个和超过 100 个数字字符。
    const numbers = [...text.matchAll(/"(eventSeq|record|size|n)":\[?(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/gu)].map(([, key, token]) => {
      const [, whole, fraction, exponent] = /^-?(\d+)(?:\.(\d+))?(?:[eE][+-]?0*(\d*))?$/u.exec(token!)!;
      return { validated: key !== "n", whole: whole!.length, fraction: fraction?.length ?? 0, exponent: exponent ?? "" };
    });
    count("exponent 999", numbers.some(number => number.exponent === "999"));
    count("exponent 1000 or more", numbers.some(number => number.exponent.length > 3));
    count("exponent 100000 or more", numbers.some(number => number.exponent.length > 5));
    count("exactly 100 digits", numbers.some(number => number.whole + number.fraction === 100));
    count("exactly 100 integer digits", numbers.some(number => number.whole === 100 && number.fraction === 0));
    count("exactly 100 digits with a fraction", numbers.some(number => number.whole + number.fraction === 100 && number.fraction > 0));
    count("more than 100 digits", numbers.some(number => number.whole + number.fraction > 100));
    count("more than 800 integer digits", numbers.some(number => number.whole > 800));
    count("long fraction", numbers.some(number => number.fraction > 100));
    count("out of range number in a validated field", numbers.some(number => number.validated && (number.whole + number.fraction > 100 || number.exponent.length > 3)));
    count("out of range number in an unknown key", numbers.some(number => !number.validated && (number.whole + number.fraction > 100 || number.exponent.length > 3)));
    count("row beside a long in-range number", rows.length > 0 && refusal === undefined && numbers.some(number => number.validated && number.whole + number.fraction >= 99));
    count("rounding tie with 100 integer digits", /"(?:eventSeq|record|size)":(?:4503599627370497[459]|450359962737049[68]|9007199254740993)\d{82,84}[eE]/u.test(text));
    count("rounding tie with more than 800 integer digits", /"(?:eventSeq|record|size)":(?:4503599627370497[459]|450359962737049[68]|9007199254740993)\d{783,}[eE]/u.test(text));
    count("vertical tab or form feed around a line", /(?:^|\n)[\u000b\u000c]|[\u000b\u000c]\r?\n/u.test(text));
    count("en quad to hair space around a line", /(?:^|\n)[\u2000-\u200a]|[\u2000-\u200a]\r?\n/u.test(text));
    count("unicode space between tokens", /[:,][\u000b\u000c\u2000-\u200a]|[\u000b\u000c\u2000-\u200a][:,]/u.test(text));
    count("en quad to hair space in a row", rows.some(row => /[\u2000-\u200a]/u.test(row.content)));
    count("capital sharp s", rows.some(row => row.content.includes("\u1e9e")));
    count("angstrom or ohm sign", rows.some(row => /[\u212b\u2126]/u.test(row.content)));
    count("titlecase digraph", rows.some(row => row.content.includes("\u01c5")));
    count("cased supplementary letter", rows.some(row => /[\u{10400}-\u{1044f}\u{1e900}-\u{1e943}\u{118a0}-\u{118df}\u{16e40}-\u{16e7f}\u{10c80}-\u{10cb2}]/u.test(row.content)));
    const messages = text.split("\n").slice(0, -1).flatMap((line, at) => {
      try {
        const value = JSON.parse(line) as { type?: unknown; contextState?: unknown } | null;
        return value?.contextState !== undefined && (value.type === "user_message" || value.type === "assistant_message") ? [{ line: at + 1, type: value.type, valid: contextStateSchema.safeParse(value.contextState).success, loose: hasLooseTime(value.contextState) }] : [];
      } catch { return []; }
    });
    const produced = new Set(rows.map(row => row.line));
    count("row with a contextState", refusal === undefined && messages.some(({ line }) => produced.has(line)));
    count("user row with a contextState", refusal === undefined && messages.some(({ line, type }) => type === "user_message" && produced.has(line)));
    count("invalid contextState in an accepted batch", refusal === undefined && messages.some(({ valid }) => !valid));
    count("invalid contextState beside a row", refusal === undefined && rows.length > 0 && messages.some(({ valid }) => !valid));
    count("loose time that TypeScript accepts", messages.some(({ loose, valid }) => loose && valid));
    count("loose time that TypeScript rejects", messages.some(({ loose, valid }) => loose && !valid));
    count("key repeated three times", /"(type|content|messageId|time|runtime|metadata)":.*"\1":.*"\1":/u.test(text));
    let lineCount = 0;
    for (let at = bytes.indexOf(0x0a); at !== -1 && lineCount < 128; at = bytes.indexOf(0x0a, at + 1)) lineCount += 1;
    count("128 lines or more", lineCount >= 128);
    count("256 KiB or more", bytes.length >= 256 * 1024);
    count("1 MiB or more", bytes.length >= 1024 * 1024);
    assert.ok(bytes.length <= 4 * 1024 * 1024, `batch ${String(index)} is larger than the delegated limit`);
  }
  const expected = [
    "exponent 999", "exponent 1000 or more", "exponent 100000 or more", "exactly 100 digits", "exactly 100 integer digits", "exactly 100 digits with a fraction", "more than 100 digits",
    "more than 800 integer digits", "long fraction", "out of range number in a validated field", "out of range number in an unknown key", "row beside a long in-range number", "unsupported_number_notation",
    "rounding tie with 100 integer digits", "rounding tie with more than 800 integer digits",
    "vertical tab or form feed around a line", "en quad to hair space around a line", "unicode space between tokens", "en quad to hair space in a row", "capital sharp s", "angstrom or ohm sign",
    "titlecase digraph", "cased supplementary letter", "key repeated three times", "128 lines or more", "256 KiB or more",
    "empty batch", "no rows", "rows", "many rows", "accepted", "accepted with rows", "unsupported_lone_surrogate", "unsupported_nesting_depth", "unsupported_proto_key", "unsupported_timestamp_format",
    "skipped line between rows", "incomplete last line", "crlf", "byte order mark", "invalid utf-8", "user row", "assistant row", "row without messageId", "row with empty messageId", "row with time",
    "row without tokens", "han tokens", "kana tokens", "dotted capital i", "kelvin sign", "final sigma", "supplementary plane", "long content", "duplicate key", "escaped key", "queued receipt",
    "row with a contextState", "user row with a contextState", "invalid contextState in an accepted batch", "invalid contextState beside a row",
    "loose time that TypeScript accepts", "loose time that TypeScript rejects",
    "think tag in row", "code fence", "notification tag", "number notation"
  ];
  assert.deepEqual(expected.filter(name => (seen.get(name) ?? 0) < 5), [], JSON.stringify(Object.fromEntries(seen)));
  // 很大的批只放几个，差分才不会明显变慢。
  assert.ok((seen.get("1 MiB or more") ?? 0) >= 2, JSON.stringify(Object.fromEntries(seen)));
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
    const queue = Array.from({ length: batches }, (_value, index) => ({ index, bytes: randomSearchBatch(random, longLineBatches.get(index)) }));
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
