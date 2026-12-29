import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { scanUsageContributions } from "../src/session/usageScan.js";

// 样例格式和比较规则见 fixtures/go-contract/usage-scan/README.txt。
interface ContractCase {
  name: string;
  input: { text: string } | { base64: string };
  expected: unknown;
}

const directory = fileURLToPath(new URL("./fixtures/go-contract/usage-scan/", import.meta.url));
const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort()
  .map(file => JSON.parse(readFileSync(path.join(directory, file), "utf8")) as ContractCase);
const bytesOf = ({ input }: ContractCase) => "text" in input ? Buffer.from(input.text, "utf8") : Buffer.from(input.base64, "base64");

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL(`../out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const skip = !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

test("样例目录不为空", () => { assert.ok(cases.length > 0); });

for (const contract of cases) {
  test(`usage-scan TypeScript：${contract.name}`, () => {
    assert.deepEqual(JSON.parse(JSON.stringify(scanUsageContributions(bytesOf(contract)))), contract.expected);
  });
}

test("usage-scan Go：真实的 biny-server 与样例一致", { skip, timeout: 60_000 }, async context => {
  const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
  try {
    for (const contract of cases) {
      await context.test(contract.name, async () => {
        const actual = await client.request("usage.scan", { contentBase64: bytesOf(contract).toString("base64") }, { timeoutMs: 10_000 });
        // Go 字符串不能保存单独的代理项，只在这个样例里把它按 U+FFFD 比较。
        const expected = contract.name === "lone-surrogate" ? JSON.parse(JSON.stringify(contract.expected).replace(/\\ud800/gu, "\ufffd")) as unknown : contract.expected;
        assert.deepEqual(actual, expected);
      });
    }
  } finally {
    await client.close();
  }
});
