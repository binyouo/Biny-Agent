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
const scanWithTypeScript = (contract: ContractCase): unknown => JSON.parse(JSON.stringify(scanUsageContributions(bytesOf(contract))));

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL(`../out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const skip = !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

test("样例目录不为空", () => { assert.ok(cases.length > 0); });

for (const contract of cases) {
  test(`usage-scan TypeScript：${contract.name}`, () => {
    assert.deepEqual(scanWithTypeScript(contract), contract.expected);
  });
}

test("usage-scan Go：真实的 biny-server 与样例一致", { skip, timeout: 60_000 }, async context => {
  const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
  const backend = new GoBackend({ settings: { enabled: true, modules: { usageScan: true }, binaryPath } });
  try {
    for (const contract of cases) {
      await context.test(contract.name, async () => {
        const params = { contentBase64: bytesOf(contract).toString("base64") };
        const request = client.request("usage.scan", params, { timeoutMs: 10_000 });
        if (contract.goError === undefined) {
          assert.deepEqual(await request, contract.expected);
          return;
        }
        await assert.rejects(request, { name: "GoBackendError", reason: contract.goError });
        const outcome = await backend.run("usageScan", { method: "usage.scan", params: () => params, timeoutMs: 10_000, parse: result => result, typescript: () => scanWithTypeScript(contract) });
        assert.deepEqual(outcome.value, contract.expected);
        assert.equal(outcome.source === "typescript" ? outcome.fallback?.reason : outcome.source, contract.goError);
      });
    }
  } finally {
    await Promise.all([client.close(), backend.close()]);
  }
});
