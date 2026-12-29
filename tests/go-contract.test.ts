import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { scanUsageContributions } from "../src/session/usageScan.js";

// 样例格式和比较规则见 fixtures/go-contract/usage-scan/README.txt。
interface ContractCase {
  name: string;
  input: { text: string } | { base64: string };
  expected: unknown;
  /** Go 必须以这个错误码拒绝，expected 仍是 TypeScript 的结果。 */
  goError?: string;
}

const directory = fileURLToPath(new URL("./fixtures/go-contract/usage-scan/", import.meta.url));
const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort()
  .map(file => JSON.parse(readFileSync(path.join(directory, file), "utf8")) as ContractCase);
const bytesOf = ({ input }: ContractCase) => "text" in input ? Buffer.from(input.text, "utf8") : Buffer.from(input.base64, "base64");

/** 深比较，忽略值为 undefined 的键。不递归：样例有近万层嵌套，assert.deepEqual 会栈溢出。 */
function assertSame(actual: unknown, expected: unknown): void {
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
  const shape = (value: unknown) => isObject(value) ? { array: Array.isArray(value), keys: Object.keys(value).filter(key => value[key] !== undefined).sort() } : value;
  for (const queue = [{ actual, expected, at: "" }]; queue.length;) {
    const pair = queue.pop()!;
    assert.deepEqual(shape(pair.actual), shape(pair.expected), pair.at.length > 200 ? `${pair.at.slice(0, 200)}…` : pair.at || undefined);
    if (isObject(pair.actual) && isObject(pair.expected)) {
      for (const key of Object.keys(pair.expected)) queue.push({ actual: pair.actual[key], expected: pair.expected[key], at: pair.at.length > 200 ? pair.at : `${pair.at}/${key}` });
    }
  }
}

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL(`../out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const skip = !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

test("样例目录不为空", () => { assert.ok(cases.length > 0); });

for (const contract of cases) {
  test(`usage-scan TypeScript：${contract.name}`, () => {
    assertSame(scanUsageContributions(bytesOf(contract)), contract.expected);
  });
}

test("usage-scan Go：真实的 biny-server 与样例一致", { skip, timeout: 60_000 }, async context => {
  const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
  const backend = new GoBackend({ settings: { enabled: true, modules: { usageScan: true }, binaryPath } });
  try {
    // usage 里嵌套到整行 9997 至 10000 层：Go 能解析，但响应再深 4 层就无法编码。样例文件放不下，见 generate.ts。
    const tooDeepToEncode = [9_997, 10_000].map((depth): ContractCase => {
      const usage = `{"nested":${"[".repeat(depth - 2)}${"]".repeat(depth - 2)}}`;
      const input = { text: `{"type":"assistant_message","usage":${usage}}\n` };
      return { name: `usage 嵌套使整行深 ${String(depth)} 层`, input, expected: JSON.parse(`{"contributions":[{"usage":[${usage}]}],"invalidLines":0}`), goError: "unsupported_nesting_depth" };
    });
    for (const contract of [...cases, ...tooDeepToEncode]) {
      await context.test(contract.name, async () => {
        const params = { contentBase64: bytesOf(contract).toString("base64") };
        const request = client.request("usage.scan", params, { timeoutMs: 10_000 });
        if (contract.goError === undefined) {
          assertSame(await request, contract.expected);
          return;
        }
        await assert.rejects(request, { name: "GoBackendError", reason: contract.goError });
        const outcome = await backend.run("usageScan", { method: "usage.scan", params: () => params, timeoutMs: 10_000, parse: (result): unknown => result, typescript: () => scanUsageContributions(bytesOf(contract)) });
        assertSame(outcome.value, contract.expected);
        assert.equal(outcome.source === "typescript" ? outcome.fallback?.reason : outcome.source, contract.goError);
      });
    }
  } finally {
    await Promise.all([client.close(), backend.close()]);
  }
});
