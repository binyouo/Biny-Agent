import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { realpath, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackend, type GoBackendModule } from "../src/runtime/goBackend/backend.js";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { isGoGlob } from "../src/runtime/goBackend/goGlob.js";
import { createGoWorkspaceScanner } from "../src/runtime/goBackend/workspaceScan.js";
import { GoBackendError, goBackendMethodRevisions } from "../src/runtime/goBackend/protocol.js";
import { projectSessionSearchBatch } from "../src/session/searchProjection.js";
import { scanUsageContributions } from "../src/session/usageScan.js";
import { snapshotReadableRegularFile } from "../src/tools/file/safeFileIo.js";
import { scanWorkspace, type WorkspaceScanRequest } from "../src/workspace/workspaceScan.js";
import { randomGlob, randomPath, seededRandom } from "./helpers/globCases.js";
import { unmetRequirement, withReadPageCase, type ReadPageCase, type ReadPageResult } from "./helpers/readPageCases.js";
import { describeReadPage, readPageWithTool, readPageWithTypescript } from "./helpers/readPageReference.js";
import { expectedReadPageRefusal } from "./helpers/readPageRefusal.js";
import { withWorkspaceTree, type TreeEntry } from "./helpers/workspaceTree.js";
import { buildUnicodeTable, serializeUnicodeTable, type UnicodeTable } from "./fixtures/go-contract/search-projection/unicode/table.js";

/** 样例格式和比较规则见各目录的 README.txt。 */
interface ContractCase {
  name: string;
  expected: unknown;
  /** Go 必须以这个错误码拒绝，expected 仍是 TypeScript 的结果。 */
  goError?: string;
}

interface BytesCase extends ContractCase {
  input: { text: string } | { base64: string };
}

interface WorkspaceCase extends ContractCase {
  tree: TreeEntry[];
  params: Omit<WorkspaceScanRequest, "root"> & { globIgnoreCase: boolean };
  caseMatters?: true;
}

interface ContractInput {
  params: Record<string, unknown>;
  typescript: () => unknown;
}

interface ContractModule<Case extends ContractCase> {
  /** fixtures/go-contract 下的目录名。 */
  directory: string;
  /** 模块开关的名字。还没有接入开关的模块没有，这时只核对 Go 的拒绝，不核对回退。 */
  name?: GoBackendModule;
  method: string;
  /** 准备输入，run 结束后清理。 */
  withInput: (contract: Case, run: (input: ContractInput) => Promise<void>) => Promise<void>;
  /** 当前系统的 TypeScript 实现能否得到 expected，默认都能。 */
  appliesToTypescript?: (contract: Case) => boolean;
  /** 能否对真实的二进制核对这个样例，默认都能。 */
  appliesToGo?: (contract: Case) => boolean;
  /** 把 Go 的 result 换成 expected 的写法再比较，默认直接比较。 */
  goResult?: (result: unknown) => unknown;
  /** 样例文件放不下的输入，只核对 Go。 */
  goOnlyCases?: Case[];
}

const bytesOf = ({ input }: BytesCase) => "text" in input ? Buffer.from(input.text, "utf8") : Buffer.from(input.base64, "base64");

const usageScan: ContractModule<BytesCase> = {
  directory: "usage-scan",
  name: "usageScan",
  method: "usage.scan",
  withInput: async (contract, run) => {
    const bytes = bytesOf(contract);
    await run({ params: { contentBase64: bytes.toString("base64") }, typescript: () => scanUsageContributions(bytes) });
  },
  // usage 里嵌套到整行 9997 至 10000 层：Go 能解析，但响应再深 4 层就无法编码。样例文件放不下，见 generate.ts。
  goOnlyCases: [9_997, 10_000].map(depth => {
    const usage = `{"nested":${"[".repeat(depth - 2)}${"]".repeat(depth - 2)}}`;
    const input = { text: `{"type":"assistant_message","usage":${usage}}\n` };
    return { name: `usage 嵌套使整行深 ${String(depth)} 层`, input, expected: JSON.parse(`{"contributions":[{"usage":[${usage}]}],"invalidLines":0}`), goError: "unsupported_nesting_depth" };
  })
};

const searchProjection: ContractModule<BytesCase> = {
  directory: "search-projection",
  name: "searchProjection",
  method: "search.project",
  withInput: async (contract, run) => {
    const bytes = bytesOf(contract);
    await run({ params: { contentBase64: bytes.toString("base64") }, typescript: () => projectSessionSearchBatch(bytes) });
  }
};

const globIgnoreCase = path.matchesGlob("A", "a*");

const workspaceScan: ContractModule<WorkspaceCase> = {
  directory: "workspace-scan",
  name: "workspaceScan",
  method: "workspace.scan",
  withInput: async ({ tree, params }, run) => await withWorkspaceTree(tree, async root => {
    await run({ params: { root, ...params }, typescript: async () => await scanWorkspace({ root, ...params }) });
  }),
  appliesToTypescript: ({ params, caseMatters }) => !caseMatters || params.globIgnoreCase === globIgnoreCase
};

/** Windows 上不发 read.page；样例要求的文件系统条件不满足时预期值不成立。 */
const readPageRuns = (contract: ReadPageCase) => process.platform !== "win32" && unmetRequirement(contract.requires) === undefined;

/** result 只能有这三个字段。 */
function readPageResult(result: unknown): ReadPageResult {
  assert.ok(typeof result === "object" && result !== null);
  assert.deepEqual(Object.keys(result).sort(), ["content", "hasMore", "lines"]);
  const { content, lines, hasMore } = result as Record<string, unknown>;
  assert.ok(typeof content === "string" && Number.isSafeInteger(lines) && typeof hasMore === "boolean");
  return { content, lines: lines as number, hasMore };
}

const readPage: ContractModule<ReadPageCase> = {
  directory: "read-page",
  name: "readPage",
  method: "read.page",
  withInput: async (contract, run) => await withReadPageCase(contract, async prepared => {
    await run({ params: { path: prepared.path, ...contract.params }, typescript: async () => await readPageWithTypescript(prepared, contract.params) });
  }),
  appliesToTypescript: readPageRuns,
  // 读的途中改文件的动作插不进真实的二进制，由 Go 的单元测试核对。
  appliesToGo: contract => readPageRuns(contract) && contract.change === undefined,
  goResult: result => describeReadPage(readPageResult(result))
};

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

function checkContract<Case extends ContractCase>(module: ContractModule<Case>): void {
  const directory = fileURLToPath(new URL(`./fixtures/go-contract/${module.directory}/`, import.meta.url));
  const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort()
    .map(file => JSON.parse(readFileSync(path.join(directory, file), "utf8")) as Case);

  test(`${module.directory} 样例目录不为空`, () => { assert.ok(cases.length > 0); });

  for (const contract of cases.filter(contract => module.appliesToTypescript?.(contract) ?? true)) {
    test(`${module.directory} TypeScript：${contract.name}`, async () => {
      await module.withInput(contract, async ({ typescript }) => assertSame(await typescript(), contract.expected));
    });
  }

  test(`${module.directory} Go：真实的 biny-server 与样例一致`, { skip, timeout: 60_000 }, async context => {
    const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
    const backend = new GoBackend({ settings: { enabled: true, modules: { usageScan: true, workspaceScan: true, searchProjection: true, readPage: true }, binaryPath } });
    try {
      // 还没有登记修订号的方法，二进制里可以还没有；登记之后缺少这个方法就是失败。
      if (goBackendMethodRevisions[module.method] === undefined) {
        const reason = await client.request(module.method, {}, { timeoutMs: 10_000 }).then(() => undefined, (error: unknown) => error instanceof GoBackendError ? error.reason : undefined);
        if (reason === "method_not_available") {
          context.skip(`这个 biny-server 还没有 ${module.method}`);
          return;
        }
      }
      for (const contract of [...cases, ...module.goOnlyCases ?? []]) {
        await context.test(contract.name, { skip: !(module.appliesToGo?.(contract) ?? true) }, async () => await module.withInput(contract, async ({ params, typescript }) => {
          const request = client.request(module.method, params, { timeoutMs: 10_000 });
          if (contract.goError === undefined) {
            assertSame(module.goResult ? module.goResult(await request) : await request, contract.expected);
            return;
          }
          await assert.rejects(request, { name: "GoBackendError", reason: contract.goError });
          if (module.name === undefined) return;
          const outcome = await backend.run(module.name, { method: module.method, params: () => params, timeoutMs: 10_000, parse: (result): unknown => result, typescript });
          // 大小写规则与当前系统不同的样例，回退后得不到 expected。
          if (module.appliesToTypescript?.(contract) ?? true) assertSame(outcome.value, contract.expected);
          assert.equal(outcome.source === "typescript" ? outcome.fallback?.reason : outcome.source, contract.goError);
        }));
      }
    } finally {
      await Promise.all([client.close(), backend.close()]);
    }
  });
}

checkContract(usageScan);
checkContract(workspaceScan);
checkContract(searchProjection);
checkContract(readPage);

// goError 是手写在 cases-*.ts 里的。这里按 README 第八节的规则从文件的字节另算一遍；
// 再核对样例用的页组装与真正的 Read 工具给出同样的结果，包括打开 hashline 之后的页上限。
test("read-page 的 goError 与拒绝规则一致，结果与 Read 工具一致", async context => {
  const directory = fileURLToPath(new URL("./fixtures/go-contract/read-page/", import.meta.url));
  for (const file of readdirSync(directory).filter(file => file.endsWith(".json")).sort()) {
    const contract = JSON.parse(readFileSync(path.join(directory, file), "utf8")) as ReadPageCase;
    await context.test(contract.name, { skip: !readPageRuns(contract) }, async () => await withReadPageCase(contract, async prepared => {
      const typescript = await readPageWithTypescript(prepared, contract.params);
      assert.equal(expectedReadPageRefusal({ path: prepared.path, bytes: prepared.bytes, params: contract.params, change: contract.change, typescript }), contract.goError);
      // TypeScript 报错的读取 Go 都必须拒绝。
      if ("error" in contract.expected) assert.notEqual(contract.goError, undefined);
      // 途中改过的文件不能再读一遍来比较。
      if (contract.change) return;
      const viaTool = await readPageWithTool(prepared, contract.params);
      if (viaTool !== undefined) assertSame(viaTool, contract.expected);
      if (contract.hashline !== undefined) assertSame(await readPageWithTool(prepared, contract.params, true), contract.hashline);
    }));
  }
});

// Go 按这张表核对自己的实现。表由生成它的 Node 决定，见 README.txt 第八节。
// 只硬性核对决定索引内容的部分：空白集合决定哪些行和正文算空，tokenKinds 决定每个码点小写之后属于哪一类，
// 小写结果里有词字符的码点还决定词的文字，前后文相关的两项保证可以逐码点归类。
// 其余码点的小写映射只是把一个分隔换成另一个分隔，新的 Unicode 版本增加这样的映射不改变 content 和 tokens。
test("search-projection 的 Unicode 对照表里决定索引内容的部分与当前 Node 一致", context => {
  const file = fileURLToPath(new URL("./fixtures/go-contract/search-projection/unicode/table.json", import.meta.url));
  const text = readFileSync(file, "utf8");
  const stored = JSON.parse(text) as UnicodeTable;
  const current = buildUnicodeTable();
  for (const key of ["trimWhitespace", "regexWhitespace", "contextDependentLowerCase", "finalSigmaSamples", "tokenKinds"] as const) {
    assert.deepEqual(current[key], stored[key], `unicode/table.json 的 ${key} 与 Node ${process.version} 的实测结果不同`);
  }
  const inToken = ([codePoint]: [number, number[]]) => stored.tokenKinds.some(([from, to]) => codePoint >= from && codePoint <= to);
  assert.deepEqual(current.lowerCase.filter(inToken), stored.lowerCase.filter(inToken), `小写结果里有词字符的码点，映射与 Node ${process.version} 的实测结果不同`);
  if (serializeUnicodeTable(current) !== text) {
    const known = new Set(stored.lowerCase.map(entry => JSON.stringify(entry)));
    const now = new Set(current.lowerCase.map(entry => JSON.stringify(entry)));
    context.diagnostic(`Node ${process.version}（Unicode ${process.versions.unicode}）的 lowerCase 比对照表多 ${String([...now].filter(entry => !known.has(entry)).length)} 条、少 ${String([...known].filter(entry => !now.has(entry)).length)} 条，都不涉及词字符`);
  }
});

test("发送前对 glob 的判断与样例里 Go 的拒绝一致", () => {
  const directory = fileURLToPath(new URL("./fixtures/go-contract/workspace-scan/", import.meta.url));
  for (const file of readdirSync(directory).filter(file => file.endsWith(".json"))) {
    const { params, goError } = JSON.parse(readFileSync(path.join(directory, file), "utf8")) as WorkspaceCase;
    if (params.glob !== undefined) assert.equal(isGoGlob(params.glob), goError !== "unsupported_glob", file);
  }
});

test("workspace.snapshot：文件列表与 workspace.scan 一致，快照与 TypeScript 读到的相同", { skip: skip || process.platform === "win32" && "Go 在 Windows 上不取快照", timeout: 60_000 }, async () => {
  await withWorkspaceTree([{ path: "a.txt", type: "file" }, { path: "目录/b c.txt", type: "file" }, { path: "z/深/d.txt", type: "file" }, { path: "link", type: "symlink", target: "a.txt" }], async root => {
    const canonical = await realpath(root);
    await writeFile(path.join(canonical, "a.txt"), "内容");
    await utimes(path.join(canonical, "a.txt"), 1, 1_700_000_000.123);
    const backend = new GoBackend({ settings: { enabled: true, modules: { usageScan: false, workspaceScan: true }, binaryPath }, onFallback: ({ reason }) => { throw new Error(reason); } });
    try {
      const request = { root, ignore: [], limit: 100, relativeRoot: "." };
      const { snapshots, ...listing } = await createGoWorkspaceScanner(backend)({ ...request, snapshots: true });
      assert.deepEqual(listing, await scanWorkspace(request));
      assert.equal(listing.files.length, 3);
      for (const file of listing.files) assert.deepEqual(snapshots?.get(file), await snapshotReadableRegularFile(path.join(canonical, file)), file);
    } finally { await backend.close(); }
  });
});

// 样例只能覆盖想得到的组合。种子固定，所以失败可以重现；大小写规则取当前系统的。
test("随机 glob：真实的 biny-server 与 path.matchesGlob 一致", { skip, timeout: 60_000 }, async () => {
  const random = seededRandom(20_261_230);
  // 只差大小写或规范化形式的名字在 macOS 上是同一个文件，一个名字也不能既是文件又是目录。
  const fold = (name: string) => name.normalize("NFC").toUpperCase().toLowerCase();
  const taken = new Map<string, "file" | "directory">();
  const tree: TreeEntry[] = [];
  while (tree.length < 150) {
    const file = randomPath(random);
    const segments = fold(file).split("/");
    const parents = segments.slice(1).map((_segment, index) => segments.slice(0, index + 1).join("/"));
    if (taken.has(segments.join("/")) || parents.some(parent => taken.get(parent) === "file")) continue;
    for (const parent of parents) taken.set(parent, "directory");
    taken.set(segments.join("/"), "file");
    tree.push({ path: file, type: "file" });
  }
  await withWorkspaceTree(tree, async root => {
    const client = new GoBackendClient({ binaryPath, clientVersion: "contract-test" });
    try {
      const request = { root, ignore: [], limit: 1_000, relativeRoot: "." };
      const { files } = await scanWorkspace(request);
      assert.equal(files.length, tree.length);
      const globs = new Set<string>();
      while (globs.size < 3_000) {
        const glob = randomGlob(random, files);
        if (isGoGlob(glob)) globs.add(glob);
      }
      const differences: unknown[] = [];
      const queue = [...globs];
      await Promise.all(Array.from({ length: 16 }, async () => {
        for (let glob = queue.pop(); glob !== undefined; glob = queue.pop()) {
          const pattern = glob;
          const expected = files.filter(file => path.matchesGlob(file, pattern));
          const { files: actual } = await client.request("workspace.scan", { ...request, glob, globIgnoreCase }, { timeoutMs: 10_000 }) as { files: string[] };
          if (JSON.stringify(actual) !== JSON.stringify(expected)) differences.push({ glob, extra: actual.filter(file => !expected.includes(file)).slice(0, 3), missing: expected.filter(file => !actual.includes(file)).slice(0, 3) });
        }
      }));
      assert.deepEqual(differences.slice(0, 20), [], `${String(differences.length)} 个写法不一致`);
    } finally {
      await client.close();
    }
  });
});
