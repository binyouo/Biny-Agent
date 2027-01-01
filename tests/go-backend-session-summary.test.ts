import assert from "node:assert/strict";
import { lstatSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { projectSessionsDir } from "../src/config/paths.js";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { createGoSessionSummarizer, sessionSummaryTimeoutMs } from "../src/runtime/goBackend/sessionSummary.js";
import { listSessionCatalog, updateSessionCatalogMetadata } from "../src/session/catalog.js";
import { listSessionSummaries, readSessionSummary, readTurnStatusLine, type SessionFileSummarizer } from "../src/session/events.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { deviceText } from "./helpers/sessionSummaryCases.js";
import { summaryFacts, summaryFromFacts } from "./helpers/sessionSummaryReference.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const limit = { timeout: 30_000, skip: process.platform === "win32" && "Windows 上不发 session.summary" };
const on = { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionSummary: true } };

interface ServerOptions {
  sessionSummary?: { hang?: boolean; error?: string; result?: Record<string, unknown>; file?: Record<string, unknown>; append?: string };
  revisions?: Record<string, number> | null;
}

// turn_status 的键序、数字写法和多余的键都不寻常：摘要里的事件必须由 TypeScript 从原文解析。
const turnStatus = '{"steps":1.0,"extra":{"b":1,"a":2},"type":"turn_status","stopReason":"done","status":"completed"}\r';
const lines = [
  '{"type":"user_message","content":"question","time":"2026-01-01T00:00:00.000Z"}', "", turnStatus,
  '{"type":"assistant_message","content":"答复","time":"2026-01-02T00:00:00.000Z"}'
];
const text = `${lines.join("\n")}\n`;
const facts = summaryFacts(Buffer.from(text)).facts;

async function fixture(context: TestContext, server: ServerOptions = {}, { timeoutMs, settings, content = text }: { timeoutMs?: number; settings?: Partial<typeof on>; content?: string } = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-session-summary-")));
  const root = path.join(base, "root");
  await fs.mkdir(root);
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(base, "agent");
  await ensureAgentDirs(root);
  const sessions = projectSessionsDir(root);
  const file = path.join(sessions, "one.jsonl");
  await fs.writeFile(file, content);
  const markerFile = path.join(base, "started");
  const requestsFile = path.join(base, "requests");
  const reasons: string[] = [];
  const backend = new GoBackend({
    settings: { ...on, binaryPath: process.execPath, ...settings },
    args: [serverScript, JSON.stringify({ sessionSummary: {}, ...server, markerFile, requestsFile })],
    onFallback: ({ module, reason }) => { assert.equal(module, "sessionSummary"); reasons.push(reason); }
  });
  const linesOf = async (target: string) => (await fs.readFile(target, "utf8").catch(() => "")).split("\n").filter(Boolean);
  context.after(async () => {
    await backend.close();
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    for (const pid of (await linesOf(markerFile)).map(Number)) try { process.kill(pid, "SIGKILL"); } catch { /* 已经退出 */ }
    await fs.rm(base, { recursive: true, force: true });
  });
  return {
    base, root, sessions, file, reasons, summarize: createGoSessionSummarizer(backend, timeoutMs),
    /** 逐行解析现在的文件得到的摘要，不经过产品的摘要缓存。 */
    typescript: async (name = "one") => {
      const target = path.join(sessions, `${name}.jsonl`);
      return summaryFromFacts(target, `${name}.jsonl`, summaryFacts(await fs.readFile(target)));
    },
    starts: async () => (await linesOf(markerFile)).length,
    requests: async () => (await linesOf(requestsFile)).map(line => JSON.parse(line) as { params: Record<string, unknown>; deadlineMs: number })
  };
}

for (const [name, settings] of [["总开关", { enabled: false }], ["模块开关", { modules: { ...on.modules, sessionSummary: false } }], ["没写的模块开关", { modules: { usageScan: true, workspaceScan: true, searchProjection: true, readPage: true } }]] as const) {
  test(`${name}关着时不起进程，摘要与没有 Go 时相同`, limit, async context => {
    const { root, summarize, typescript, starts, reasons } = await fixture(context, { sessionSummary: { result: { ...facts, firstUserMessage: "from go" } } }, { settings: settings as Partial<typeof on> });
    assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript());
    assert.equal(await starts(), 0);
    assert.deepEqual(reasons, []);
  });
}

test("Go 的摘要被采用，请求带文件、大小、四个目录的身份和超时；turn_status 由 TypeScript 从原文解析", limit, async context => {
  const { base, root, sessions, file, summarize, typescript, requests, reasons } = await fixture(context, { sessionSummary: { result: { ...facts, firstUserMessage: "from go" } } });
  const actual = await readSessionSummary(root, "one", summarize);
  assert.equal(JSON.stringify(actual), JSON.stringify({ ...(await typescript())!, firstUserMessage: "from go" }));
  assert.equal(actual?.lastTurnStatus?.steps, 1);
  const identity = (directory: string) => {
    const { dev, ino } = lstatSync(directory, { bigint: true });
    return { path: directory, dev: deviceText(dev), ino: String(ino) };
  };
  assert.deepEqual(await requests(), [{
    params: { path: file, size: Buffer.byteLength(text), directories: { workspace: identity(root), global: identity(path.join(base, "agent")), globalSessions: identity(path.join(base, "agent/sessions")), sessions: identity(sessions) } },
    deadlineMs: sessionSummaryTimeoutMs
  }]);
  assert.deepEqual(reasons, []);
});

test("没有合格的用户消息时没有摘要；没有 time 时用文件的时间", limit, async context => {
  const none = await fixture(context, { sessionSummary: { result: { eventCount: 1 } } }, { content: '{"type":"error","message":"m"}\n' });
  assert.equal(await readSessionSummary(none.root, "one", none.summarize), undefined);
  assert.deepEqual(none.reasons, []);
  const untimed = '{"type":"user_message","content":"q"}\n';
  const { root, summarize, typescript, requests, reasons } = await fixture(context, { sessionSummary: { result: summaryFacts(Buffer.from(untimed)).facts as unknown as Record<string, unknown> } }, { content: untimed });
  assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript());
  assert.equal((await requests()).length, 1);
  assert.deepEqual(reasons, []);
});

for (const code of ["unsupported_invalid_event", "unsupported_file_tail", "unsupported_file_change", "unsupported_timestamp_format", "deadline_exceeded", "disk_on_fire"]) {
  test(`Go 以 ${code} 拒绝时由 TypeScript 计算并计数`, limit, async context => {
    const { root, summarize, typescript, requests, reasons } = await fixture(context, { sessionSummary: { error: code } });
    assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript());
    assert.equal((await requests()).length, 1);
    assert.deepEqual(reasons, [code === "disk_on_fire" ? "unknown_server_error" : code]);
  });
}

test("文件有无效行时，报错与没有 Go 时逐字相同", limit, async context => {
  const { root, summarize, reasons } = await fixture(context, { sessionSummary: { error: "unsupported_invalid_event" } }, { content: `${text}{"type":"error"}\n` });
  const message = async (summarizer?: SessionFileSummarizer) => await readSessionSummary(root, "one", summarizer).then(() => assert.fail("应当报错"), (error: unknown) => (error as Error).message);
  const expected = await message();
  assert.match(expected, /line 5/u);
  assert.equal(await message(summarize), expected);
  assert.deepEqual(reasons, ["unsupported_invalid_event"]);
});

test("Go 没有回应时在超时后由 TypeScript 计算", limit, async context => {
  const { root, summarize, typescript, reasons } = await fixture(context, { sessionSummary: { hang: true } }, { timeoutMs: 100 });
  assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript());
  assert.equal(reasons.length, 1);
  assert.match(reasons[0]!, /timeout|deadline/u);
});

test("修订号不同或没有这个方法的旧二进制不会被采用", limit, async context => {
  for (const revisions of [{ "session.summary": 2 }, {}, null]) {
    const { root, summarize, typescript, requests, reasons } = await fixture(context, { revisions, sessionSummary: { result: { ...facts, firstUserMessage: "from go" } } });
    assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript());
    assert.deepEqual(await requests(), []);
    assert.deepEqual(reasons, ["method_revision_mismatch"]);
  }
  const { root, summarize, typescript, reasons } = await fixture(context, { sessionSummary: undefined });
  assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript());
  assert.deepEqual(reasons, ["method_not_available"]);
});

test("Go 打开的不是 TypeScript 的那个文件时丢掉结果", limit, async context => {
  for (const key of ["dev", "ino", "size", "mtimeNs", "ctimeNs"]) {
    const { root, summarize, typescript, requests, reasons } = await fixture(context, { sessionSummary: { result: { ...facts, firstUserMessage: "from go" }, file: { [key]: "1" } } });
    assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript(), key);
    assert.equal((await requests()).length, 1, key);
    assert.deepEqual(reasons, ["invalid_result"], key);
  }
});

test("Go 读的途中文件被追加时丢掉结果，摘要是追加之后的", limit, async context => {
  const { root, summarize, typescript, reasons } = await fixture(context, { sessionSummary: { result: { ...facts, firstUserMessage: "from go" }, append: '{"type":"assistant_message","content":"later"}\n', file: { size: String(Buffer.byteLength(text)) } } });
  const actual = await readSessionSummary(root, "one", summarize);
  assert.equal(reasons[0], "invalid_result");
  const expected = (await typescript())!;
  assert.equal(expected.lastAssistantMessage, "later");
  assert.deepEqual(actual, expected);
});

const later = '{"type":"error","message":"later"}\n';

for (const [name, server, timeoutMs] of [
  ["拒绝", { error: "unsupported_file_change" }, undefined], ["不回应", { hang: true }, 100], ["接受", { result: { ...facts, firstUserMessage: "from go" } }, undefined]
] as const) {
  test(`问 Go 的期间文件总在变长，Go ${name}：只问一次，之后与没有 Go 时相同，会话也不从列表里消失`, limit, async context => {
    for (const read of [
      async (root: string, summarizer: SessionFileSummarizer) => await readSessionSummary(root, "one", summarizer),
      async (root: string, summarizer: SessionFileSummarizer) => (await listSessionCatalog(root, true, summarizer))[0]?.summary
    ]) {
      const { root, file, summarize, typescript, requests, reasons } = await fixture(context, { sessionSummary: server as ServerOptions["sessionSummary"] }, { timeoutMs });
      const actual = await read(root, async request => {
        const computed = await summarize(request);
        await fs.appendFile(file, later);
        return computed;
      });
      assert.deepEqual(actual, await typescript());
      assert.equal(actual?.eventCount, facts.eventCount + 1);
      assert.equal((await requests()).length, 1);
      assert.equal(reasons.length, name === "接受" ? 0 : 1);
    }
  });
}

test("Go 没用上之后，TypeScript 仍有完整的三次机会：前两次读时文件变了也能成功，三次都变了才报错", limit, async context => {
  for (const disturbed of [2, 3]) {
    const outcomes: string[] = [];
    for (const withGo of [false, true]) {
      const { root, file, summarize, requests } = await fixture(context, { sessionSummary: { error: "unsupported_file_change" } });
      const probe = await fs.open(file);
      const prototype = Object.getPrototypeOf(probe) as typeof probe;
      await probe.close();
      const original = prototype.read as (...values: unknown[]) => Promise<unknown>;
      let reads = 0;
      // 文件不到一块，每次尝试恰好读一次。
      const mocked = context.mock.method(prototype, "read", async function (this: unknown, ...values: unknown[]) {
        const result = await original.apply(this, values);
        reads += 1;
        if (reads <= disturbed) await fs.appendFile(file, later);
        return result;
      } as never);
      try {
        outcomes.push(await readSessionSummary(root, "one", withGo ? summarize : undefined).then(summary => JSON.stringify(summary), (error: unknown) => (error as Error).message));
      } finally {
        mocked.mock.restore();
      }
      assert.equal(reads, 3);
      assert.equal((await requests()).length, withGo ? 1 : 0);
    }
    assert.equal(outcomes[1], outcomes[0]);
    assert.match(outcomes[0]!, disturbed === 3 ? /changed repeatedly/u : /"eventCount":5/u);
  }
});

test("turn_status 嵌套极深时，用 Go 的结果和逐行解析的结局相同", limit, async context => {
  for (const depth of [1_000, 9_990]) {
    const line = `{"type":"turn_status","status":"completed","stopReason":"s","steps":1,"deep":${"[".repeat(depth)}${"]".repeat(depth)}}`;
    const content = `${lines[0]!}\n${line}\n`;
    const { root, file, summarize, requests, reasons } = await fixture(context, { sessionSummary: { result: summaryFacts(Buffer.from(content)).facts as unknown as Record<string, unknown> } }, { content });
    const outcome = async (summarizer?: SessionFileSummarizer) => await readSessionSummary(root, "one", summarizer).then(summary => JSON.stringify(summary), (error: unknown) => (error as Error).message);
    const go = await outcome(summarize);
    await fs.appendFile(file, "");
    await fs.utimes(file, new Date(0), new Date(0));
    assert.equal(go, await outcome(), String(depth));
    assert.equal((await requests()).length, 1);
    assert.deepEqual(reasons, []);
  }
});

test("不合格的结果整份作废，由 TypeScript 计算", limit, async context => {
  const position = facts.lastTurnStatus!;
  const bad: Record<string, Record<string, unknown>> = {
    "多一个字段": { extra: 1 }, "缺用户消息标记": { hasUserMessage: null }, "文字不是字符串": { lastAssistantMessage: 1 }, "事件数是小数": { eventCount: 1.5 }, "事件数为负": { eventCount: -1 },
    "事件数比字节数多": { eventCount: 100_000 }, "有消息而事件数为 0": { eventCount: 0 }, "没有用户消息却有文字": { hasUserMessage: false }, "只有第一个时间": { lastTime: null }, "只有最后一个时间": { firstTime: null },
    "单独的代理项": { firstUserMessage: "\ud800" }, "时间里有单独的代理项": { firstTime: "\udc00" }, "file 多一个字段": { file: undefined, files: {} },
    "位置的内容": { lastTurnStatus: { ...position, event: { type: "turn_status" } } }, "行号为 0": { lastTurnStatus: { ...position, line: 0 } }, "长度为 0": { lastTurnStatus: { ...position, length: 0 } },
    "起点早一个字节": { lastTurnStatus: { ...position, offset: position.offset - 1, length: position.length + 1 } }, "起点晚一个字节": { lastTurnStatus: { ...position, offset: position.offset + 1, length: position.length - 1 } },
    "少了 CR": { lastTurnStatus: { ...position, length: position.length - 1 } }, "含 LF": { lastTurnStatus: { ...position, length: position.length + 1 } },
    "另一种事件": { lastTurnStatus: { line: 1, offset: 0, length: Buffer.byteLength(lines[0]!) } }, "超出文件": { lastTurnStatus: { ...position, offset: Buffer.byteLength(text) } }
  };
  for (const [name, patch] of Object.entries(bad)) {
    const { root, summarize, typescript, requests, reasons } = await fixture(context, { sessionSummary: { result: { ...facts, lastAssistantMessage: "from go", ...patch } } });
    assert.deepEqual(await readSessionSummary(root, "one", summarize), await typescript(), name);
    assert.equal((await requests()).length, 1, name);
    assert.deepEqual(reasons, ["invalid_result"], name);
  }
});

test("发请求之前就能判断的情形不起进程", limit, async context => {
  const { root, file, sessions, summarize, starts, reasons } = await fixture(context);
  const place = (directory: string) => ({ path: directory, device: 1, inode: 2 });
  const storage = { workspace: place(root), global: place(path.dirname(path.dirname(sessions))), globalSessions: place(path.dirname(sessions)), sessions: place(sessions) };
  const handle = await fs.open(file);
  try {
    const request = { handle, filePath: file, size: 1, storage };
    for (const [changed, reason] of [
      [{ size: 128 * 1024 * 1024 + 1 }, "unsupported_file_size"], [{ filePath: `${file}\ud800` }, "unsupported_lone_surrogate"], [{ filePath: `${sessions}/../x.jsonl` }, "unsupported_path"],
      [{ storage: { ...storage, workspace: { ...storage.workspace, path: "relative" } } }, "unsupported_path"],
      [{ storage: { ...storage, sessions: { ...storage.sessions, inode: 2 ** 53 } } }, "unsupported_file_binding"], [{ storage: { ...storage, global: { ...storage.global, device: 2 ** 60 } } }, "unsupported_file_binding"]
    ] as const) {
      assert.equal(await summarize({ ...request, ...changed }), undefined);
      assert.equal(reasons.pop(), reason);
    }
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try { assert.equal(await summarize(request), undefined); } finally { Object.defineProperty(process, "platform", platform); }
    assert.equal(reasons.pop(), "unsupported_platform");
    assert.equal(await starts(), 0);
  } finally {
    await handle.close();
  }
});

test("Go 报告的大小要同时等于请求的大小和 TypeScript 句柄现在的大小", limit, async context => {
  const { root, file, sessions, summarize, reasons } = await fixture(context, { sessionSummary: { result: facts as unknown as Record<string, unknown> } });
  const place = (directory: string) => ({ path: directory, device: 1, inode: 2 });
  const storage = { workspace: place(root), global: place(path.dirname(path.dirname(sessions))), globalSessions: place(path.dirname(sessions)), sessions: place(sessions) };
  const handle = await fs.open(file);
  try {
    const size = Buffer.byteLength(text);
    assert.equal((await summarize({ handle, filePath: file, size, storage }))?.eventCount, facts.eventCount);
    assert.deepEqual(reasons, []);
    // 请求发出之前文件已经变长：Go 和句柄看到的都是新的大小。
    assert.equal(await summarize({ handle, filePath: file, size: size - 1, storage }), undefined);
    assert.deepEqual(reasons.splice(0), ["invalid_result"]);
    // 只有句柄的大小不同，时间都相同。
    const grown = new Proxy(handle, { get: (target, key) => key === "stat"
      ? async () => Object.assign(await target.stat({ bigint: true }), { size: BigInt(size + 1) })
      : (Reflect.get(target, key) as (...values: unknown[]) => unknown).bind(target) });
    assert.equal(await summarize({ handle: grown, filePath: file, size, storage }), undefined);
    assert.deepEqual(reasons, ["invalid_result"]);
  } finally {
    await handle.close();
  }
});

test("turn_status 的位置必须是请求大小之内的一整行，少一个开头的空格也不行", limit, async context => {
  const line = ' {"type":"turn_status","status":"completed","stopReason":"s","steps":1}';
  const { file } = await fixture(context, {}, { content: `${lines[0]!}\n${line}\n` });
  const offset = Buffer.byteLength(lines[0]!) + 1;
  const size = offset + line.length + 1;
  const handle = await fs.open(file);
  try {
    assert.equal((await readTurnStatusLine(handle, size, { line: 2, offset, length: line.length })).steps, 1);
    await assert.rejects(readTurnStatusLine(handle, size, { line: 2, offset: offset + 1, length: line.length - 1 }), /not a whole line/u);
    await assert.rejects(readTurnStatusLine(handle, size - 1, { line: 2, offset, length: line.length }), /out of range/u);
  } finally {
    await handle.close();
  }
});

test("连续拒绝不进入冷却，也不重启进程；列表与 TypeScript 相同", limit, async context => {
  const { root, sessions, summarize, typescript, starts, requests, reasons } = await fixture(context, { sessionSummary: { error: "unsupported_invalid_event" } });
  const names = ["one", ...Array.from({ length: 9 }, (_, index) => `more-${String(index)}`)];
  for (const name of names.slice(1)) await fs.writeFile(path.join(sessions, `${name}.jsonl`), text);
  const listed = await listSessionSummaries(root, true, undefined, summarize);
  assert.deepEqual(listed.map(summary => summary.fileName).sort(), names.map(name => `${name}.jsonl`).sort());
  for (const summary of listed) assert.deepEqual(summary, await typescript(summary.fileName.replace(/\.jsonl$/u, "")));
  assert.equal((await requests()).length, 10);
  assert.equal(await starts(), 1);
  assert.deepEqual(reasons, Array.from({ length: 10 }, () => "unsupported_invalid_event"));
});

test("目录和索引刷新经过传进来的实现；新建目录记录时持有锁，不问 Go", limit, async context => {
  const created = "2026-03-01T00:00:00.000Z";
  const server = { sessionSummary: { result: { ...facts, firstUserMessage: "from go", firstTime: created } } };
  const catalog = await fixture(context, server);
  assert.equal((await listSessionCatalog(catalog.root, false, catalog.summarize))[0]?.summary.firstUserMessage, "from go");
  const persisted = await fixture(context, server);
  assert.equal((await listSessionCatalog(persisted.root, true, persisted.summarize))[0]?.summary.firstUserMessage, "from go");
  const record = await fixture(context, server);
  // 记录里的时间来自 TypeScript；锁里读过的摘要留在缓存里，随后的索引刷新直接用它。
  assert.equal((await updateSessionCatalogMetadata(record.root, "one", { title: "t" }, undefined, { indexRefresh: "wait", summarizeFile: record.summarize })).createdAt, facts.firstTime);
  assert.equal(await record.starts(), 0);
  // 记录已经在，这次只有索引刷新需要摘要。
  await fs.writeFile(path.join(record.sessions, "two.jsonl"), text);
  await updateSessionCatalogMetadata(record.root, "one", { title: "u" }, undefined, { indexRefresh: "wait", summarizeFile: record.summarize });
  assert.deepEqual((await record.requests()).map(({ params }) => path.basename(params.path as string)), ["two.jsonl"]);
  assert.deepEqual([...catalog.reasons, ...persisted.reasons, ...record.reasons], []);
});
