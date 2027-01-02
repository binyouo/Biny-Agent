import assert from "node:assert/strict";
import { lstatSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { projectSessionsDir } from "../src/config/paths.js";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { createGoSessionMessagesReader, sessionMessagesTimeoutMs } from "../src/runtime/goBackend/sessionMessages.js";
import { readSessionMessages, type SessionMessagesOptions, type SessionMessagesReader } from "../src/session/inspection.js";
import type { LocatedSessionMessage } from "../src/session/locatedMessages.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { locateSessionMessages, type LocatedPage, type MessagesPage } from "./helpers/sessionMessagesReference.js";
import { deviceText } from "./helpers/sessionSummaryCases.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const limit = { timeout: 30_000, skip: process.platform === "win32" && "Windows 上不发 session.messages" };
const on = { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionMessages: true } };
const page: MessagesPage = { offset: 0, limit: 200, fromEnd: false };
const options: SessionMessagesOptions = { ...page, full: true };

interface ServerOptions {
  sessionMessages?: { hang?: boolean; crash?: boolean; error?: string; result?: object; file?: Record<string, unknown>; append?: string };
  revisions?: Record<string, number> | null;
  handshake?: string;
}

const lines = [
  '{"type":"user_message","content":"question","messageId":"u1"}', "",
  '{"type":"agent_message","messageId":"m1","parentMessageId":"u1","message":{"role":"assistant","content":[{"type":"text","text":"看"},{"type":"toolCall","id":"c1","name":"Read","arguments":{"n":1.50}}]}}',
  '{"type":"tool_result","tool":"Read","toolCallId":"c1","result":{"b":1,"2":1e2}}\r',
  '{"type":"user_message","content":"second","messageId":"u2","parentMessageId":"m1"}',
  '{"type":"tool_call","tool":"Read","toolCallId":"c2","args":{"token":"x"}}', '{"type":"tool_call","tool":"Read","toolCallId":"c3","args":{}}',
  '{"type":"tool_result","tool":"Read","toolCallId":"c2","result":"two"}', '{"type":"tool_result","tool":"Read","toolCallId":"c3","result":"three"}',
  '{"type":"assistant_message","content":"flat"}', '{"type":"turn_interrupted","reason":"interrupted","content":"stopped"}'
];
const text = `${lines.join("\n")}\n`;

function locate(content: string, range = page): LocatedPage {
  const answer = locateSessionMessages(Buffer.from(content), range);
  return "located" in answer ? answer.located : assert.fail(answer.goError);
}
const located = locate(text);
const of = (kind: LocatedSessionMessage["kind"]) => located.messages.find(message => message.kind === kind)!;
const replaced = (index: number, message: object) => ({ ...located, messages: located.messages.map((own, position) => position === index ? { ...own, ...message } : own) });
/** 第一条消息指向第二个问题那一行：合格，但与 TypeScript 的不同，看得出结果来自 Go。 */
const second = located.messages.findLast(message => message.kind === "user")!;
const fromGo = replaced(0, second);

async function fixture(context: TestContext, server: ServerOptions = {}, { timeoutMs, settings, content = text }: { timeoutMs?: number; settings?: object; content?: string } = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-session-messages-")));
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
    settings: { ...on, binaryPath: process.execPath, ...settings }, handshakeTimeoutMs: server.handshake === "silent" ? 100 : undefined,
    args: [serverScript, JSON.stringify({ sessionMessages: {}, ...server, markerFile, requestsFile })],
    onFallback: ({ module, reason }) => { assert.equal(module, "sessionMessages"); reasons.push(reason); }
  });
  const linesOf = async (target: string) => (await fs.readFile(target, "utf8").catch(() => "")).split("\n").filter(Boolean);
  context.after(async () => {
    await backend.close();
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    for (const pid of (await linesOf(markerFile)).map(Number)) try { process.kill(pid, "SIGKILL"); } catch { /* 已经退出 */ }
    await fs.rm(base, { recursive: true, force: true });
  });
  const reader = createGoSessionMessagesReader(backend, timeoutMs);
  /** 输出的 JSON 原文，报错时是完整的错误文字。 */
  const read = async (readPage?: SessionMessagesReader, range = options) => await readSessionMessages(root, "one", range, readPage).then(result => JSON.stringify(result), (error: unknown) => `error: ${(error as Error).message}`);
  return {
    base, root, sessions, file, reasons, reader, read,
    starts: async () => (await linesOf(markerFile)).length,
    requests: async () => (await linesOf(requestsFile)).map(line => JSON.parse(line) as { params: Record<string, unknown>; deadlineMs: number })
  };
}

for (const [name, settings] of [["总开关", { enabled: false }], ["模块开关", { modules: { ...on.modules, sessionMessages: false } }], ["没写的模块开关", { modules: { usageScan: true, workspaceScan: true, searchProjection: true, readPage: true, sessionSummary: true } }]] as const) {
  test(`${name}关着时不起进程，结果与没有 Go 时相同`, limit, async context => {
    const { read, reader, starts, reasons } = await fixture(context, { sessionMessages: { result: fromGo } }, { settings });
    assert.equal(await read(reader), await read());
    assert.equal(await starts(), 0);
    assert.deepEqual(reasons, []);
  });
}

test("Go 给出的来源行被采用，请求带文件、大小、目录的身份、页和超时", limit, async context => {
  const { base, root, sessions, file, read, reader, requests, reasons } = await fixture(context, { sessionMessages: { result: fromGo } });
  const actual = JSON.parse(await read(reader)) as { messages: { id?: string; content: string }[] };
  const expected = JSON.parse(await read()) as typeof actual;
  assert.deepEqual([actual.messages[0]!.id, actual.messages[0]!.content], ["u2", "second"]);
  assert.deepEqual(actual.messages.slice(1), expected.messages.slice(1));
  const identity = (directory: string) => {
    const { dev, ino } = lstatSync(directory, { bigint: true });
    return { path: directory, dev: deviceText(dev), ino: String(ino) };
  };
  assert.deepEqual(await requests(), [{
    params: {
      path: file, size: Buffer.byteLength(text), offset: 0, limit: 200, fromEnd: false,
      directories: { workspace: identity(root), global: identity(path.join(base, "agent")), globalSessions: identity(path.join(base, "agent/sessions")), sessions: identity(sessions) }
    },
    deadlineMs: sessionMessagesTimeoutMs
  }]);
  assert.deepEqual(reasons, []);
});

test("每一种消息、每一种页，由来源行拼出的 JSON 与完整回放逐字节相同", limit, async context => {
  assert.deepEqual([...new Set(located.messages.map(message => message.kind))].sort(), ["agent", "assistant", "interrupted", "toolCalls", "toolResult", "user"]);
  for (const range of [page, { offset: 2, limit: 3, fromEnd: false }, { offset: 0, limit: 2, fromEnd: true }, { offset: 100, limit: 1, fromEnd: false }]) {
    const { read, reader, reasons } = await fixture(context, { sessionMessages: { result: locate(text, range) } });
    for (const full of [true, false]) assert.equal(await read(reader, { ...range, full }), await read(undefined, { ...range, full }));
    assert.deepEqual(reasons, []);
  }
  // 命令行不写 fromEnd。
  const { read, reader, requests, reasons } = await fixture(context, { sessionMessages: { result: located } });
  assert.equal(await read(reader, { offset: 0, limit: 200 }), await read(undefined, { offset: 0, limit: 200 }));
  assert.equal((await requests())[0]!.params.fromEnd, false, "契约要求这个字段必须有");
  assert.deepEqual(reasons, []);
});

/** 记下 TypeScript 打开会话文件和每次读取的位置。 */
async function traced<T>(context: TestContext, file: string, run: () => Promise<T>) {
  const reads: string[] = [];
  let opens = 0;
  const probe = await fs.open(file);
  const prototype = Object.getPrototypeOf(probe) as typeof probe;
  await probe.close();
  const read = prototype.read as (...values: unknown[]) => Promise<unknown>;
  const open = fs.open as (...values: unknown[]) => Promise<unknown>;
  const mocks = [
    context.mock.method(prototype, "read", async function (this: unknown, ...values: unknown[]) { reads.push(JSON.stringify(values.slice(1))); return await read.apply(this, values); } as never),
    context.mock.method(fs, "open", (async (...values: unknown[]) => { if (values[0] === file) opens += 1; return await open(...values); }) as never)
  ];
  try { return { value: await run(), reads, opens }; } finally { for (const mocked of mocks) mocked.mock.restore(); }
}

for (const [name, server, reason, asked] of [
  ...["unsupported_invalid_history", "unsupported_open_tool_call", "unsupported_page_size", "unsupported_nesting_depth", "unsupported_file_change", "deadline_exceeded", "frame_too_large"].map(code => [`以 ${code} 拒绝`, { sessionMessages: { error: code } }, code, 1] as const),
  ["返回不认识的错误码", { sessionMessages: { error: "disk_on_fire" } }, "unknown_server_error", 1],
  ["不回应", { sessionMessages: { hang: true } }, /timeout|deadline/u, 1],
  ["收到请求后崩溃", { sessionMessages: { crash: true } }, "process_exited", 1],
  ["不握手", { handshake: "silent" }, "handshake_timeout", 0],
  ["启动就退出", { handshake: "exit" }, /handshake_failed|process_exited/u, 0],
  ["拒绝握手", { handshake: "reject" }, "handshake_failed", 0],
  ["修订号更高", { revisions: { "session.messages": 2 } }, "method_revision_mismatch", 0],
  ["没有修订号", { revisions: null }, "method_revision_mismatch", 0],
  ["没有这个方法", { sessionMessages: undefined }, "method_not_available", 0]
] as [string, ServerOptions, string | RegExp, number][]) {
  test(`Go ${name}：只问一次，TypeScript 的读取和结果与关着时相同`, limit, async context => {
    const off = await fixture(context);
    const expected = await traced(context, off.file, async () => await off.read());
    const { file, read, reader, starts, requests, reasons } = await fixture(context, server, { timeoutMs: name === "不回应" ? 200 : undefined });
    const actual = await traced(context, file, async () => await read(reader));
    assert.equal(actual.value, expected.value);
    assert.ok(expected.reads.length > 0);
    assert.deepEqual(actual.reads, expected.reads);
    assert.equal(actual.opens, expected.opens + 1, "问 Go 时另开一次，之后重新打开");
    assert.equal(await starts(), 1);
    assert.equal((await requests()).length, asked);
    assert.equal(reasons.length, 1);
    if (typeof reason === "string") assert.equal(reasons[0], reason); else assert.match(reasons[0]!, reason);
  });
}

test("会话有问题时，报错与没有 Go 时逐字相同", limit, async context => {
  for (const [content, error, pattern] of [
    [`${text}{"type":"error"}\n`, "unsupported_invalid_event", /line 12/u],
    [`${text}{"type":"tool_call","tool":"Read","args":{}}\n`, "unsupported_invalid_history", /explicit toolCallId/u]
  ] as const) {
    const { read, reader, reasons } = await fixture(context, { sessionMessages: { error } }, { content });
    const actual = await read(reader);
    assert.match(actual, pattern);
    assert.equal(actual, await read());
    assert.deepEqual(reasons, [error]);
  }
  const { root, reader, starts } = await fixture(context);
  const missing = async (readPage?: SessionMessagesReader) => await readSessionMessages(root, "missing", options, readPage).then(() => assert.fail("应当报错"), (error: unknown) => (error as Error).message);
  assert.equal(await missing(reader), await missing());
  assert.equal(await starts(), 0, "找不到会话时不起进程");
});

test("Go 打开的不是 TypeScript 的那个文件时丢掉结果", limit, async context => {
  for (const key of ["dev", "ino", "size", "mtimeNs", "ctimeNs"]) {
    const { read, reader, requests, reasons } = await fixture(context, { sessionMessages: { result: fromGo, file: { [key]: "1" } } });
    assert.equal(await read(reader), await read(), key);
    assert.equal((await requests()).length, 1, key);
    assert.deepEqual(reasons, ["invalid_result"], key);
  }
});

const later = '{"type":"assistant_message","content":"later"}\n';

test("Go 读的途中文件被追加时丢掉结果，结果是追加之后的", limit, async context => {
  const { read, reader, reasons } = await fixture(context, { sessionMessages: { result: fromGo, append: later, file: { size: String(Buffer.byteLength(text)) } } });
  const actual = await read(reader);
  assert.deepEqual(reasons, ["invalid_result"]);
  assert.match(actual, /later/u);
  assert.equal(actual, await read());
});

for (const [name, change] of [
  ["追加", async (file: string) => { await fs.appendFile(file, later); }],
  ["截断", async (file: string) => { await fs.truncate(file, Buffer.byteLength(`${lines[0]!}\n`)); }],
  ["替换", async (file: string) => { await fs.writeFile(`${file}.new`, `${lines[4]!}\n`); await fs.rename(`${file}.new`, file); }],
  ["删除", async (file: string) => { await fs.rm(file); }]
] as const) {
  test(`Go 的结果合格，随后文件被${name}：不采用旧结果，与这时没有 Go 的结局相同`, limit, async context => {
    const { file, read, reader, requests, reasons } = await fixture(context, { sessionMessages: { result: fromGo } });
    let slice: unknown;
    const actual = await read(async request => {
      const result = await reader(request);
      slice = result;
      await change(file);
      return result;
    });
    assert.notEqual(slice, undefined, "改动之前 Go 的结果是合格的");
    assert.equal(actual, await read());
    assert.equal(actual.startsWith("error: "), name === "删除");
    assert.equal((await requests()).length, 1);
    assert.deepEqual(reasons, []);
  });
}

test("Go 没用上之后，TypeScript 仍有完整的三次机会：前两次读时文件变了也能成功，三次都变了才报错", limit, async context => {
  for (const disturbed of [2, 3]) {
    const outcomes: string[] = [];
    for (const withGo of [false, true]) {
      const { base, file, read, reader, requests } = await fixture(context, { sessionMessages: { error: "unsupported_file_change" } });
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
      try { outcomes.push((await read(withGo ? reader : undefined)).replace(base, () => "{base}").replace(/root-[0-9a-f]{8}/u, "{project}")); } finally { mocked.mock.restore(); }
      assert.equal(reads, 3);
      assert.equal((await requests()).length, withGo ? 1 : 0);
    }
    assert.equal(outcomes[1], outcomes[0]);
    assert.match(outcomes[0]!, disturbed === 3 ? /^error: Session changed repeatedly/u : /^\{.*later/u);
  }
});

test("不合格的结果整份作废，由 TypeScript 计算", limit, async context => {
  const user = of("user");
  const [source] = user.sources;
  const calls = of("toolCalls");
  const agent = located.messages.findIndex(message => message.kind === "agent");
  const callIndex = located.messages.indexOf(calls);
  const moved = (patch: object) => replaced(0, { sources: [{ ...source, ...patch }] });
  const bad: Record<string, object> = {
    "多一个字段": { ...fromGo, extra: 1 }, "total 是小数": { ...fromGo, total: 1.5 }, "total 比字节数多": { total: 1_000_000, offset: 0, messages: Array.from({ length: 200 }, () => user) },
    "offset 与请求不符": { ...fromGo, offset: 1 }, "少一条消息": { ...fromGo, messages: fromGo.messages.slice(1) }, "total 少一": { ...fromGo, total: fromGo.total - 1 },
    "消息多一个字段": replaced(0, { role: "user" }), "不认识的 kind": replaced(0, { kind: "system" }), "kind 与事件不符": replaced(0, { kind: "assistant" }), "没有来源行": replaced(0, { sources: [] }),
    "一条用户消息两行": replaced(0, { sources: [...user.sources, ...second.sources] }), "行号为 0": moved({ line: 0 }), "长度为 0": moved({ length: 0 }), "起点晚一个字节": moved({ offset: 1, length: source!.length - 1 }),
    "少一个字节": moved({ length: source!.length - 1 }), "含 LF": moved({ length: source!.length + 1 }), "超出文件": moved({ offset: Buffer.byteLength(text) }), "空行": moved({ line: 2, offset: source!.length + 1, length: 1 }),
    "调用的行倒序": replaced(callIndex, { sources: calls.sources.toReversed() }), "调用的行重复": replaced(callIndex, { sources: [calls.sources[0], calls.sources[0]] }), "调用里混进结果": replaced(callIndex, { sources: [calls.sources[0], of("toolResult").sources[0]] }),
    "省略的不是调用": replaced(agent, { omitted: [0] }), "省略的序号超出": replaced(agent, { omitted: [2] }), "省略的序号重复": replaced(agent, { omitted: [1, 1] }), "用户消息有省略": replaced(0, { omitted: [0] }), "省略的序号为负": replaced(agent, { omitted: [-1] })
  };
  for (const [name, result] of Object.entries(bad)) {
    const { read, reader, requests, reasons } = await fixture(context, { sessionMessages: { result } });
    assert.equal(await read(reader), await read(), name);
    assert.equal((await requests()).length, 1, name);
    assert.deepEqual(reasons, ["invalid_result"], name);
  }
  // 另外两种要换一份文件：只供审计的事件不是消息；省略之后什么都不剩的消息不出现。
  const audited = '{"type":"user_message","content":"queued","auditOnly":true}\n';
  const only = '{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"1","name":"Read","arguments":{}}]}}\n{"type":"tool_result","tool":"Read","toolCallId":"1","result":""}\n';
  for (const [content, kind, omitted] of [[audited, "user", []], [only, "agent", [0]]] as const) {
    const result = { total: 1, offset: 0, messages: [{ kind, sources: [{ line: 1, offset: 0, length: content.indexOf("\n") }], omitted }] };
    const { read, reader, reasons } = await fixture(context, { sessionMessages: { result } }, { content });
    assert.equal(await read(reader), await read(), kind);
    assert.deepEqual(reasons, ["invalid_result"], kind);
  }
});

test("页外有很深的嵌套、恰好 50000 个事件时，用 Go 的结果与完整回放相同", limit, async context => {
  const deep = `${lines[0]!}\n{"type":"tool_call","tool":"Read","toolCallId":"1"}\n{"type":"tool_result","tool":"Read","toolCallId":"1","result":${"[".repeat(999)}${"]".repeat(999)}}\n`;
  const many = Array.from({ length: 50_000 }, (_, index) => `{"type":"user_message","content":"${String(index)}"}\n`).join("");
  for (const [content, range] of [[deep, { offset: 0, limit: 1, fromEnd: false }], [many, { offset: 49_990, limit: 20, fromEnd: false }], [many, { offset: 0, limit: 20, fromEnd: true }]] as const) {
    const { read, reader, requests, reasons } = await fixture(context, { sessionMessages: { result: locate(content, range) } }, { content });
    const actual = await read(reader, { ...range, full: true });
    assert.equal(actual, await read(undefined, { ...range, full: true }));
    assert.ok(actual.startsWith('{"sessionId"'), actual.slice(0, 200));
    assert.equal((await requests()).length, 1);
    assert.deepEqual(reasons, []);
  }
  const over = await fixture(context, { sessionMessages: { error: "unsupported_invalid_history" } }, { content: `${many}${lines[0]!}\n` });
  const actual = await over.read(over.reader);
  assert.match(actual, /^error: .*50,?000/u);
  assert.equal(actual, await over.read());
});

test("发请求之前就能判断的情形不起进程", limit, async context => {
  const { root, file, sessions, reader, starts, reasons } = await fixture(context);
  const place = (directory: string) => ({ path: directory, device: 1, inode: 2 });
  const storage = { workspace: place(root), global: place(path.dirname(path.dirname(sessions))), globalSessions: place(path.dirname(sessions)), sessions: place(sessions) };
  const handle = await fs.open(file);
  try {
    const request = { handle, filePath: file, size: 1, storage, page: options };
    for (const [changed, reason] of [
      [{ size: 128 * 1024 * 1024 + 1 }, "unsupported_file_size"], [{ filePath: `${file}\ud800` }, "unsupported_lone_surrogate"], [{ filePath: `${sessions}/../x.jsonl` }, "unsupported_path"],
      [{ storage: { ...storage, sessions: { ...storage.sessions, inode: 2 ** 53 } } }, "unsupported_file_binding"]
    ] as const) {
      assert.equal(await reader({ ...request, ...changed }), undefined);
      assert.equal(reasons.pop(), reason);
    }
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try { assert.equal(await reader(request), undefined); } finally { Object.defineProperty(process, "platform", platform); }
    assert.equal(reasons.pop(), "unsupported_platform");
    assert.equal(await starts(), 0);
  } finally {
    await handle.close();
  }
});
