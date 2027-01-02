import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { createGoSessionSummarizer } from "../src/runtime/goBackend/sessionSummary.js";
import { readSessionSummary, type SessionFileSummarizer } from "../src/session/events.js";
import { eventTypes } from "./fixtures/go-contract/session-summary/schema/forms.js";
import { seededRandom } from "./helpers/globCases.js";
import { withSummaryStorage } from "./helpers/sessionSummaryCases.js";
import { breakNames, randomSession } from "./helpers/sessionSummaryRandom.js";
import { summaryFacts, summaryFromFacts } from "./helpers/sessionSummaryReference.js";
import { expectedSummaryRefusal } from "./helpers/sessionSummaryRefusal.js";

const seeds = [20_270_101, 7, 123_456_789];
const files = 3_000;
const windows = process.platform === "win32" && "Windows 上不发 session.summary";

// 显式指定的路径不存在时要失败，不能当成没有安装而跳过。
const configured = process.env.BINY_GO_SERVER;
const binaryPath = configured ? path.resolve(configured) : fileURLToPath(new URL("../out/native/biny-server", import.meta.url));
const skip = windows || !configured && !existsSync(binaryPath) && `没有找到 ${binaryPath}，运行 pnpm build:go 构建，或用 BINY_GO_SERVER 指定路径`;

const tally = (counts: Map<string, number>, name: string) => { counts.set(name, (counts.get(name) ?? 0) + 1); };
/** 摘要的 JSON 原文，键的顺序也要相同；报错时是完整的错误文字。 */
const outcome = async (workspace: string, session: string, summarize?: SessionFileSummarizer) =>
  await readSessionSummary(workspace, session, summarize).then(summary => JSON.stringify(summary) ?? "undefined", (error: unknown) => `error: ${(error as Error).message}`);

// 生成器退化成只出一两类输入时，差分通过也说明不了什么。
test("随机会话文件覆盖每一种事件和每一种破坏；TypeScript 报错的都该拒绝，其余与参照相同", { skip: windows, timeout: 120_000 }, async context => {
  const random = seededRandom(seeds[0]!);
  const seen = new Map<string, number>();
  await withSummaryStorage(async storage => {
    for (let index = 0; index < files; index += 1) {
      const { bytes, broken } = randomSession(random);
      const refusal = expectedSummaryRefusal(bytes);
      tally(seen, refusal ?? "accepted");
      for (const name of new Set(broken)) tally(seen, `broken ${name}`);
      if (broken.length === 0) assert.equal(refusal, undefined, `第 ${String(index)} 份没有破坏却被拒绝`);
      await storage.withFile({}, bytes, async ({ session, file }) => {
        const actual = await outcome(storage.workspace, session);
        if (actual.startsWith("error: ")) {
          // turn_status 里近万层的嵌套能解析，写进摘要缓存时 structuredClone 栈溢出。这一步在计算之后，走不走 Go 都一样，见 README 第六节。
          if (actual === "error: Maximum call stack size exceeded" && refusal === undefined) {
            assert.ok((summaryFacts(bytes).facts.lastTurnStatus?.length ?? 0) > 9_000, `第 ${String(index)} 份`);
            tally(seen, "stack overflow after parsing");
            return;
          }
          tally(seen, "TypeScript error");
          assert.notEqual(refusal, undefined, `第 ${String(index)} 份`);
          return;
        }
        if (refusal !== undefined) { tally(seen, "refused although TypeScript accepts"); return; }
        const reference = summaryFacts(bytes);
        assert.equal(JSON.stringify(summaryFromFacts(file, `${session}.jsonl`, reference)) ?? "undefined", actual, `第 ${String(index)} 份`);
        const { facts } = reference;
        if (facts.hasUserMessage) tally(seen, "summary"); else tally(seen, "no user message");
        if (facts.lastTurnStatus) tally(seen, "turn status");
        if (facts.lastTurnStatus && facts.hasUserMessage) tally(seen, "summary with turn status");
        if (facts.eventCount > 0 && facts.firstTime === null) tally(seen, "no time");
        if (bytes.length === 0) tally(seen, "empty file");
        if (bytes.length > 65_536) tally(seen, "more than one read");
        const text = bytes.toString("utf8");
        if (text.includes("\r\n")) tally(seen, "crlf");
        if (/(?:^|\n)\n/u.test(text)) tally(seen, "blank line");
        for (const line of text.split("\n").filter(Boolean)) {
          const event = JSON.parse(line) as { type: string; importSource?: unknown; contextState?: unknown; auditOnly?: boolean; metadata?: { queuedDelivery?: unknown } };
          tally(seen, `event ${event.type}`);
          if (event.importSource !== undefined) tally(seen, "import source");
          if (event.contextState !== undefined) tally(seen, "context state");
          if (event.auditOnly && (event.metadata?.queuedDelivery === "steer" || event.metadata?.queuedDelivery === "queue")) tally(seen, "queued receipt");
        }
      });
    }
  });
  const expected = [
    ...eventTypes.map(type => `event ${type}`), ...[...breakNames, "tail"].map(name => `broken ${name}`), "accepted", "TypeScript error", "refused although TypeScript accepts", "summary", "no user message",
    "summary with turn status", "no time", "empty file", "more than one read", "crlf", "blank line", "import source", "context state", "queued receipt", "unsupported_invalid_event", "unsupported_file_tail",
    "unsupported_lone_surrogate", "unsupported_nesting_depth", "unsupported_proto_key", "unsupported_number_notation", "unsupported_timestamp_format"
  ];
  const counts = JSON.stringify(Object.fromEntries(seen));
  context.diagnostic(counts);
  assert.deepEqual(expected.filter(name => (seen.get(name) ?? 0) < 5), [], counts);
  assert.ok(seen.get("summary")! > files / 3, counts);
});

for (const seed of seeds) {
  test(`随机会话文件（种子 ${String(seed)}）：经过真实的 biny-server 和不经过时，摘要逐字节相同`, { skip, timeout: 300_000 }, async context => {
    const random = seededRandom(seed);
    const reasons: string[] = [];
    const backend = new GoBackend({
      settings: { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionSummary: true }, binaryPath },
      onFallback: ({ reason }) => { reasons.push(reason); }
    });
    const summarize = createGoSessionSummarizer(backend, 30_000);
    const counts = new Map<string, number>();
    const differences: unknown[] = [];
    try {
      await withSummaryStorage(async storage => {
        for (let index = 0; index < files; index += 1) {
          const { bytes } = randomSession(random);
          const expected = expectedSummaryRefusal(bytes) ?? "accepted";
          await storage.withFile({}, bytes, async ({ session, file }) => {
            const typescript = await outcome(storage.workspace, session);
            // 摘要按文件的指纹缓存。chmod 只改 ctime，第二次才会真的再算一遍。
            const { ctimeNs } = lstatSync(file, { bigint: true });
            do chmodSync(file, 0o600); while (lstatSync(file, { bigint: true }).ctimeNs === ctimeNs);
            let calls = 0;
            reasons.length = 0;
            const go = await outcome(storage.workspace, session, async request => { calls += 1; return await summarize(request); });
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
    assert.ok(counts.get("accepted")! > files / 3);
  });
}
