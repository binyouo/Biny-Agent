import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { createGoPageReader } from "../src/runtime/goBackend/readPage.js";
import { createReadFileTool } from "../src/tools/file/readFile.js";
import type { ReadPageProvider } from "../src/tools/types.js";
import { resolveWorkspacePath } from "../src/workspace/resolvePath.js";
import { unmetRequirement, withReadPageCase, type ReadPageCase } from "./helpers/readPageCases.js";

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL(`../out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const skip = process.platform === "win32" ? "read.page 在 Windows 上不发请求"
  : !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

type Outcome = { result: unknown } | { error: { name: string; message: string; code: unknown } };

/** 真正的 Read 工具给模型的东西：结果对象，或者报错的名字、文案和 code。 */
async function read(root: string, relative: string, params: { startLine: number; lineCount: number }, hashline: boolean, readPage?: ReadPageProvider): Promise<Outcome> {
  try {
    const execution = await createReadFileTool({ workspaceRoot: root, ignore: [], readPage }, hashline).resolveExecution({ path: relative, ...params });
    if ("isError" in execution) throw new Error(execution.errorMessage);
    return { result: await execution.execute({ toolCallId: "read", operationId: "read" }) };
  } catch (error) {
    const { name, message, code } = error as Error & { code?: unknown };
    return { error: { name, message, code } };
  }
}

// 样例里途中改文件的动作插不进工具，这里读的是没有被改的文件；那些动作由契约测试和 Go 的单元测试核对。
test("read-page 样例经过 Read 工具：开关开着和关着的输出、报错相同", { skip, timeout: 120_000 }, async context => {
  const directory = fileURLToPath(new URL("./fixtures/go-contract/read-page/", import.meta.url));
  const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort()
    .map(file => JSON.parse(readFileSync(path.join(directory, file), "utf8")) as ReadPageCase);
  assert.ok(cases.length > 0);
  const backend = new GoBackend({ settings: { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, readPage: true }, binaryPath } });
  const viaGo = createGoPageReader(backend);
  const count = { covered: 0, unresolvable: 0, unmet: 0, requests: 0, accepted: 0 };
  const counted: ReadPageProvider = async (request, signal) => {
    count.requests += 1;
    const page = await viaGo(request, signal);
    if (page) count.accepted += 1;
    return page;
  };
  try {
    for (const contract of cases) {
      if (unmetRequirement(contract.requires) !== undefined) {
        count.unmet += 1;
        continue;
      }
      await withReadPageCase(contract, async prepared => {
        const relative = path.relative(prepared.base, prepared.path);
        let resolved: string | undefined;
        try { resolved = resolveWorkspacePath(prepared.base, relative, []); } catch { /* 工具自己拒绝这个路径 */ }
        // 工具解析出来的不是样例请求的那个路径（没有规范化的写法、工作区之外）：工具读的是别的东西。
        if (resolved !== prepared.path) {
          count.unresolvable += 1;
          return;
        }
        count.covered += 1;
        for (const hashline of [false, true]) {
          const off = await read(prepared.base, relative, contract.params, hashline);
          const on = await read(prepared.base, relative, contract.params, hashline, counted);
          assert.deepEqual(on, off, `${contract.name}${hashline ? "（hashline）" : ""}`);
          assert.equal(JSON.stringify(on), JSON.stringify(off), `${contract.name}：字段顺序`);
        }
      });
    }
  } finally {
    await backend.close();
  }
  context.diagnostic(`read-page tool comparison: ${JSON.stringify({ cases: cases.length, ...count })}`);
  assert.ok(count.covered > 0 && count.accepted > 0, "至少要有样例真的由 Go 给出了页");
});
