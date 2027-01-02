// 协议 v1 的假服务端，行为对照 server-go。用法：node 本文件 '<JSON 选项>'
// usageScan：提供 usage.scan 方法，{ hang } 不回应，{ refuse: { text, code } } 对含有 text 的输入返回错误码，{ result } 原样返回，缺省返回一条带输入字节数的用量。
// workspaceScan：提供 workspace.scan 和 workspace.snapshot 方法，后者缺省每个快照都是 null，{ hang } 不回应，{ error } 返回错误码，{ result } 原样返回，缺省返回空结果。requestsFile：每收到一个业务请求追加一行。
// searchProject：提供 search.project 方法，{ hang } 不回应，{ error } 返回错误码，{ result } 原样返回，缺省返回没有行的结果。请求同样记入 requestsFile（只记字节数）。
// readPage：提供 read.page 方法，{ hang } 不回应，{ error } 返回错误码，{ result } 原样返回（有 generate 时 content 换成生成的），缺省返回空页。请求同样记入 requestsFile。
// sessionSummary：提供 session.summary 方法，{ hang } 不回应，{ error } 返回错误码，{ result } 覆盖缺省的空摘要（空文件始终是空摘要），{ file } 覆盖 file 里的字段（缺省是请求的文件真实的身份），{ append } 在取得身份之后往文件追加这段文字，只做一次。请求同样记入 requestsFile。
// sessionMessages：提供 session.messages 方法，{ hang } 不回应，{ crash } 收到请求就退出，{ error } 返回错误码，{ result } 覆盖缺省的空页，{ file } 和 { append } 与 sessionSummary 相同。请求同样记入 requestsFile。
// revisions：握手返回的修订号，缺省与客户端一致，null 表示不返回这个字段。
// test.reply：按 params.as 回应。none 不回应；held 先扣住；refusal 以 unsupported_lone_surrogate 拒绝；deadline 立即回 deadline_exceeded；缺省成功。
// test.release：把扣住的请求都以 deadline_exceeded 回掉，再回自己的成功。这些回复一定先于它自己的回复到达。
// helloDelayMs：握手成功的回复推迟这么久才发出。
// markerFile：启动即追加一行 pid，用来确认是否起过子进程。handshake：mismatch | lateMismatch | reject | emptyId | silent | exit，缺省为成功。
import { spawn } from "node:child_process";
import { appendFileSync, statSync } from "node:fs";

const options = JSON.parse(process.argv[2] ?? "{}");
if (options.markerFile) appendFileSync(options.markerFile, `${process.pid}\n`);
if (options.handshake === "exit") {
  process.stderr.write("fake server refused to start\n");
  process.exit(3);
}

const methods = ["cancel", "debug.sleep", "hello", "ping", "shutdown", "test.badFrame", "test.crash", "test.echo", "test.emptyId", "test.env", "test.hang", "test.release", "test.reply", "test.seen", "test.unknownCode", ...(options.usageScan ? ["usage.scan"] : []), ...(options.workspaceScan ? ["workspace.scan", "workspace.snapshot"] : []), ...(options.searchProject ? ["search.project"] : []), ...(options.readPage ? ["read.page"] : []), ...(options.sessionSummary ? ["session.summary"] : []), ...(options.sessionMessages ? ["session.messages"] : [])];
const inflight = new Map();
const seen = [];
const held = [];
let handshaked = false;
let buffer = Buffer.alloc(0);

function frame(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}
function write(message, done) {
  const data = frame(message);
  // 拆开写，确认客户端不依赖一次读到整帧。
  if (data.length > 3) process.stdout.write(data.subarray(0, 3));
  process.stdout.write(data.subarray(3), done);
}
const succeed = (id, result, done) => write({ id, ok: true, result }, done);
const fail = (id, code, message, done) => write({ id, ok: false, error: { code, message } }, done);

function hello(id, params) {
  switch (options.handshake) {
    case "silent": return;
    case "reject": return fail(id, "invalid_request", "params.clientVersion is required");
    case "emptyId": return fail("", "invalid_json", "request could not be read");
    case "lateMismatch": {
      // 由继承 stdout 的进程在本进程退出之后才写出响应，固定复现 exit 先于最后一条响应到达。
      const data = frame({ id, ok: false, error: { code: "protocol_version_mismatch", message: "protocol version 1 is not supported" } }).toString("base64");
      const writer = spawn(process.execPath, ["-e", `process.once("disconnect", () => setTimeout(() => process.stdout.write(Buffer.from("${data}", "base64")), 30)); process.send("ready");`], { stdio: ["ignore", "inherit", "ignore", "ipc"] });
      writer.once("message", () => process.exit(1));
      return;
    }
    case "mismatch": return fail(id, "protocol_version_mismatch", "protocol version 1 is not supported", () => process.exit(1));
  }
  if (params.protocolVersion !== 1 || typeof params.clientVersion !== "string") return fail(id, "protocol_version_mismatch", "unsupported", () => process.exit(1));
  handshaked = true;
  const reply = () => succeed(id, { protocolVersion: options.replyVersion ?? 1, serverVersion: "fake", methods, revisions: options.revisions === null ? undefined : options.revisions ?? { "usage.scan": 1, "workspace.scan": 1, "workspace.snapshot": 1, "search.project": 2, "read.page": 1, "session.summary": 1, "session.messages": 1 } });
  if (options.helloDelayMs) setTimeout(reply, options.helloDelayMs); else reply();
}

function finish(id, reply) {
  const entry = inflight.get(id);
  if (!entry) return false;
  inflight.delete(id);
  clearTimeout(entry.work);
  clearTimeout(entry.deadline);
  reply();
  return true;
}

/** 两个读会话文件的方法共用：记下请求，按选项不回应或拒绝，否则带上文件真实的身份。 */
function sessionFile(id, params, deadlineMs, module, result) {
  if (options.requestsFile) appendFileSync(options.requestsFile, `${JSON.stringify({ params, deadlineMs })}\n`);
  if (module.hang) return;
  if (module.error) return fail(id, module.error, "/secret/path should stay out of the log");
  const { dev, ino, size, mtimeNs, ctimeNs } = statSync(params.path, { bigint: true });
  const identity = { dev: String(BigInt.asUintN(process.platform === "darwin" ? 32 : 64, dev)), ino: String(ino), size: String(size), mtimeNs: String(mtimeNs), ctimeNs: String(ctimeNs) };
  if (module.append) {
    appendFileSync(params.path, module.append);
    delete module.append;
  }
  return succeed(id, { ...result(size), file: { ...identity, ...module.file } });
}

function handle({ id, method, params, deadlineMs }) {
  seen.push({ id, method, params, deadlineMs });
  if (!handshaked) return method === "hello" ? hello(id, params) : fail(id, "handshake_required", "hello handshake is required first");
  switch (method) {
    case "ping": return succeed(id, { pong: true });
    case "cancel": return succeed(id, { cancelled: finish(params.targetId, () => fail(params.targetId, "cancelled", "request cancelled")) });
    case "shutdown": return succeed(id, {}, () => process.exit(0));
    case "debug.sleep":
      inflight.set(id, {
        work: setTimeout(() => finish(id, () => succeed(id, { sleptMs: params.ms })), params.ms),
        deadline: deadlineMs && setTimeout(() => finish(id, () => fail(id, "deadline_exceeded", "request deadline exceeded")), deadlineMs)
      });
      return;
    case "test.echo": return succeed(id, params);
    case "test.seen": return succeed(id, { seen });
    case "test.hang": return;
    case "test.reply":
      if (params.as === "none") return;
      if (params.as === "held") return void held.push(id);
      if (params.as === "refusal") return fail(id, "unsupported_lone_surrogate", "input is not supported");
      if (params.as === "deadline") return fail(id, "deadline_exceeded", "request deadline exceeded");
      return succeed(id, {});
    case "test.release":
      for (const target of held.splice(0)) fail(target, "deadline_exceeded", "request deadline exceeded");
      return succeed(id, {});
    case "usage.scan": {
      if (options.usageScan.hang) return;
      const content = Buffer.from(params.contentBase64, "base64");
      const { refuse } = options.usageScan;
      if (refuse && content.includes(refuse.text)) return fail(id, refuse.code, "input is not supported");
      const bytes = content.length;
      return succeed(id, options.usageScan.result ?? { contributions: [{ usage: [{ model: "from-go", inputTokens: bytes, totalTokens: bytes }] }], invalidLines: 0 });
    }
    case "workspace.snapshot":
    case "workspace.scan": {
      if (options.requestsFile) appendFileSync(options.requestsFile, `${JSON.stringify({ method, params, deadlineMs })}\n`);
      const { hang, error, result } = options.workspaceScan;
      if (hang) return;
      return error ? fail(id, error, "/secret/path should stay out of the log") : succeed(id, { ...(method === "workspace.snapshot" ? { snapshots: (result?.files ?? []).map(() => null) } : {}), ...result ?? { files: [], skippedDirectories: [] } });
    }
    case "search.project": {
      if (options.requestsFile) appendFileSync(options.requestsFile, `${JSON.stringify({ bytes: Buffer.from(params.contentBase64, "base64").length, deadlineMs })}\n`);
      const { hang, error, result } = options.searchProject;
      if (hang) return;
      return error ? fail(id, error, "session text should stay out of the log") : succeed(id, result ?? { rows: [] });
    }
    case "read.page": {
      if (options.requestsFile) appendFileSync(options.requestsFile, `${JSON.stringify({ params, deadlineMs })}\n`);
      const { hang, error, result, generate } = options.readPage;
      if (hang) return;
      if (error) return fail(id, error, "/secret/path should stay out of the output");
      // 大的 content 放不进命令行参数，在这里生成：generate.lines 行，每行 generate.width 个 y。
      const content = generate && Array.from({ length: generate.lines }, () => "y".repeat(generate.width)).join("\n");
      return succeed(id, generate ? { ...result, content } : result ?? { content: "", lines: 0, hasMore: false });
    }
    case "session.messages":
      if (options.sessionMessages.crash) {
        appendFileSync(options.requestsFile, `${JSON.stringify({ params, deadlineMs })}\n`);
        return process.exit(7);
      }
      return sessionFile(id, params, deadlineMs, options.sessionMessages, () => ({ total: 0, offset: params.fromEnd ? 0 : params.offset, messages: [], ...options.sessionMessages.result }));
    case "session.summary":
      return sessionFile(id, params, deadlineMs, options.sessionSummary, size => ({ hasUserMessage: false, firstUserMessage: "", lastAssistantMessage: "", lastTurnStatus: null, eventCount: 0, firstTime: null, lastTime: null, ...(size > 0n ? options.sessionSummary.result : {}) }));
    case "test.env": return succeed(id, { names: Object.keys(process.env) });
    case "test.crash": return process.exit(7);
    case "test.emptyId": return fail("", params.code, "request could not be read");
    case "test.unknownCode": return fail(id, "disk_on_fire", "new failure");
    case "test.badFrame": return process.stdout.write(Buffer.from([0, 0, 0, 2, 0x7b, 0x7b]));
    default: return fail(id, "method_not_found", `method "${method}" not found`);
  }
}

process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
    const end = 4 + buffer.readUInt32BE(0);
    const message = JSON.parse(buffer.subarray(4, end).toString("utf8"));
    buffer = buffer.subarray(end);
    handle(message);
  }
});
process.stdin.on("end", () => {
  if (options.ignoreEof) setInterval(() => undefined, 1_000);
  else process.exit(0);
});
