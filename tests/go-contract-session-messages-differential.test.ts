import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { createGoSessionMessagesReader } from "../src/runtime/goBackend/sessionMessages.js";
import { readSessionMessages, type SessionMessagesReader } from "../src/session/inspection.js";
import { seededRandom, type Random } from "./helpers/globCases.js";
import { assembledPage, expectedMessagesRefusal, replayBytes, replayedPage } from "./helpers/sessionMessagesCompare.js";
import { mutationNames, randomMessages } from "./helpers/sessionMessagesRandom.js";
import { locateSessionMessages, type MessagesPage } from "./helpers/sessionMessagesReference.js";
import { withSummaryStorage } from "./helpers/sessionSummaryCases.js";

const seeds = [20_270_102, 11, 987_654_321];
const files = 3_000;
/** 最少见的一类在 3000 份里只有几份，覆盖测试用得多一些。 */
const coverageFiles = 6_000;
const windows = process.platform === "win32" && "Windows 上不发 session.messages";

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL("../out/native/biny-server", import.meta.url));
const skip = windows || !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

const tally = (counts: Map<string, number>, name: string) => { counts.set(name, (counts.get(name) ?? 0) + 1); };
const randomPage = (random: Random): MessagesPage => ({ offset: random(4) === 0 ? random(40) : 0, limit: [1, 2, 5, 20, 200][random(5)]!, fromEnd: random(3) === 0 });

// 生成器退化成只出一两类输入时，差分通过也说明不了什么，所以每一类都有下限。
test("随机会话文件覆盖每一类历史；参考实现的拒绝与由完整回放推出的相同，接受的页逐字节相同", { timeout: 120_000 }, async context => {
  const random = seededRandom(seeds[0]!);
  const seen = new Map<string, number>();
  for (let index = 0; index < coverageFiles; index += 1) {
    const { bytes, features } = randomMessages(random);
    const replayed = replayBytes(bytes);
    const page = randomPage(random);
    const branches = new Set<string>();
    const answer = locateSessionMessages(bytes, page, branch => branches.add(branch));
    const where = `第 ${String(index)} 份`;
    assert.equal("goError" in answer ? answer.goError : undefined, expectedMessagesRefusal(bytes, replayed), where);
    if ("goError" in answer) { tally(seen, answer.goError); continue; }
    if ("error" in replayed) assert.fail(where);
    tally(seen, "accepted");
    for (const name of [...branches, ...features, ...new Set(answer.located.messages.map(({ kind }) => `kind ${kind}`))]) tally(seen, name);
    for (const full of [true, false]) assert.equal(await assembledPage(bytes, answer.located, { ...page, full }), replayedPage(replayed.replay, { ...page, full }), where);
  }
  const expected = [
    "accepted", "unsupported_invalid_history", "unsupported_open_tool_call", "unsupported_invalid_event", "unsupported_file_tail", "unsupported_lone_surrogate", "unsupported_proto_key",
    "unsupported_nesting_depth", "unsupported_number_notation", "unsupported_timestamp_format",
    ...["user", "interrupted", "agent", "assistant", "toolCalls", "toolResult"].map(kind => `kind ${kind}`),
    "runtime all", "runtime later", "runtime none", "canonical", "flat", "attachments", "contextState", "change", "checkpoint", "imported", "tail", "retry", "schema noise",
    "no message tree", "inactive branch", "version selected", "conflicting selections", "no leaf with every selection", "missing parent", "cycle", "duplicate message id",
    "recovered result", "recovered result moved", "completed step result", "completed result of a discarded call", "discarded call", "omitted part", "audit only", "audit copy of a canonical call",
    "empty canonical message", "flat copy of a canonical message", "empty flat message", "several calls in one message", "calls repeated in a later message", "uncommitted call", "uncommitted result", "tail batch",
    ...mutationNames.map(name => `mutation ${name}`)
  ];
  const counts = JSON.stringify(Object.fromEntries(seen));
  context.diagnostic(counts);
  assert.deepEqual(expected.filter(name => (seen.get(name) ?? 0) < 3), [], counts);
  assert.ok(seen.get("accepted")! > coverageFiles / 2, counts);
});

for (const seed of seeds) {
  test(`随机会话文件（种子 ${String(seed)}）：经过真实的 biny-server 和不经过时，一页的完整 JSON 逐字节相同`, { skip, timeout: 300_000 }, async context => {
    const random = seededRandom(seed);
    const reasons: string[] = [];
    const backend = new GoBackend({
      settings: { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionMessages: true }, binaryPath },
      onFallback: ({ reason }) => { reasons.push(reason); }
    });
    const reader = createGoSessionMessagesReader(backend, 30_000);
    const counts = new Map<string, number>();
    const differences: unknown[] = [];
    try {
      await withSummaryStorage(async storage => {
        for (let index = 0; index < files; index += 1) {
          const { bytes } = randomMessages(random);
          const page = randomPage(random);
          const expected = expectedMessagesRefusal(bytes, replayBytes(bytes)) ?? "accepted";
          await storage.withFile({}, bytes, async ({ session, file }) => {
            const read = async (readPage?: SessionMessagesReader) => await readSessionMessages(storage.workspace, session, { ...page, full: true }, readPage).then(result => JSON.stringify(result), (error: unknown) => `error: ${(error as Error).message}`);
            const typescript = await read();
            // 解析结果按文件的指纹缓存。chmod 只改 ctime，回退时才会真的再读一遍。
            const { ctimeNs } = lstatSync(file, { bigint: true });
            do chmodSync(file, 0o600); while (lstatSync(file, { bigint: true }).ctimeNs === ctimeNs);
            let calls = 0;
            reasons.length = 0;
            const go = await read(async request => { calls += 1; return await reader(request); });
            const decision = reasons[0] ?? "accepted";
            tally(counts, decision);
            // 只报告是第几份，不把内容写进失败信息；用同一个种子可以重现。
            if (go !== typescript || decision !== expected || calls !== 1) differences.push({ file: index, bytes: bytes.length, go: decision, expected, calls, same: go === typescript });
          });
        }
      });
    } finally {
      await backend.close();
    }
    context.diagnostic(JSON.stringify(Object.fromEntries(counts)));
    assert.deepEqual(differences.slice(0, 20), [], `${String(differences.length)} 份不一致，共 ${String(files)} 份`);
    assert.ok(counts.get("accepted")! > files / 2);
  });
}
