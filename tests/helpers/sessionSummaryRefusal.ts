import { isUtf8 } from "node:buffer";
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { parseSessionEvents } from "../../src/session/events.js";
import { hasLooseTime, isStrictTime } from "./contextStateCases.js";
import { jsonTextRefusal } from "./searchProjectionCases.js";
import { deviceText, type SummaryParams } from "./sessionSummaryCases.js";

const maxFileBytes = 128 * 1024 * 1024;
const maxLineBytes = 16 * 1024 * 1024 - 1;
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * Go 必须拒绝这份会话文件时的原因码，否则 undefined。规则见 fixtures/go-contract/session-summary/README.txt 第七节第 7 至 9 条。
 * 与 Go 的实现无关，差分测试用它判断 Go 的拒绝是否正当：不该拒绝的文件被拒绝也算不一致。
 */
export function expectedSummaryRefusal(bytes: Buffer, maxNesting?: number): string | undefined {
  if (bytes.length > maxFileBytes) return "unsupported_file_size";
  if (bytes.length > 0 && bytes.at(-1) !== 0x0a) return "unsupported_file_tail";
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf(0x0a, start);
    const reason = end === start ? undefined : lineRefusal(bytes.subarray(start, end), maxNesting);
    if (reason) return reason;
    start = end + 1;
  }
  return undefined;
}

function lineRefusal(line: Buffer, maxNesting?: number): string | undefined {
  if (line.length > maxLineBytes) return "unsupported_line_length";
  const text = line.toString("utf8");
  // 不合法的字节换成 U+FFFD 之后可能变长。
  if (Buffer.byteLength(text, "utf8") > maxLineBytes) return "unsupported_line_length";
  if (!isUtf8(line)) return "unsupported_invalid_event";
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return "unsupported_invalid_event"; }
  const reason = jsonTextRefusal(text, maxNesting);
  if (reason) return reason;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "unsupported_invalid_event";
  const event = parsed as Record<string, unknown>;
  const loose = (key: string) => typeof event[key] === "string" && !isStrictTime(event[key]);
  if ((event.type === "user_message" || event.type === "assistant_message") && Object.hasOwn(event, "contextState") && hasLooseTime(event.contextState)) return "unsupported_timestamp_format";
  if (event.type === "context_checkpoint" && (loose("createdAt") || loose("parentCreatedAt"))) return "unsupported_timestamp_format";
  // TypeScript 的快速路径接受 2 的 53 次方以上的整数，带 importSource 时不接受；Go 两种都拒绝。
  if (event.type === "turn_status" && !Number.isSafeInteger(event.steps)) return "unsupported_invalid_event";
  try { return parseSessionEvents(text).length === 1 ? undefined : "unsupported_invalid_event"; } catch { return "unsupported_invalid_event"; }
}

/**
 * 核对目录和打开会话文件时的原因，README 第八节第 1 至 3 步：先依次核对四个目录，都符合之后才打开会话文件。
 * 所以目录的身份不符而文件又不存在时，原因是 unsupported_file_binding。params 已经通过 expectedSummaryRequestRefusal。
 */
export function expectedSummaryBindingRefusal(params: SummaryParams): string | undefined {
  const { workspace, global, globalSessions, sessions } = params.directories;
  try {
    for (const directory of [workspace, global, globalSessions, sessions]) {
      const stat = lstatSync(directory.path, { bigint: true });
      if (!stat.isDirectory() || deviceText(stat.dev) !== directory.dev || String(stat.ino) !== directory.ino) return "unsupported_file_binding";
    }
    if (realpathSync.native(sessions.path) !== sessions.path) return "unsupported_file_binding";
    const own = lstatSync(params.path, { bigint: true });
    // O_NOFOLLOW 打开符号链接失败；不阻塞地打开管道和目录都成功，之后才发现不是普通文件。
    if (own.isSymbolicLink()) return "unsupported_file_access";
    if (!own.isFile() || own.nlink !== 1n) return "unsupported_file_binding";
    accessSync(params.path, constants.R_OK);
    return undefined;
  } catch {
    return "unsupported_file_access";
  }
}

/** 只看请求就能判断的原因，README 第七节第 1 至 4 条；不判断平台。 */
export function expectedSummaryRequestRefusal(params: unknown): string | undefined {
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isObject(params) || typeof params.path !== "string" || !Number.isSafeInteger(params.size) || (params.size as number) < 0 || !isObject(params.directories)) return "invalid_request";
  const directories: string[] = [];
  for (const name of ["workspace", "global", "globalSessions", "sessions"]) {
    const directory = params.directories[name];
    if (!isObject(directory) || typeof directory.path !== "string") return "invalid_request";
    for (const key of ["dev", "ino"]) {
      const text = directory[key];
      if (typeof text !== "string" || !/^(?:0|[1-9]\d{0,19})$/u.test(text) || BigInt(text) >= 1n << 64n) return "invalid_request";
    }
    directories.push(directory.path);
  }
  const paths = [params.path, ...directories];
  if (paths.some(value => loneSurrogate.test(value))) return "unsupported_lone_surrogate";
  if (paths.some(value => value.includes("\0") || path.posix.resolve(value) !== value)) return "unsupported_path";
  const [, global, globalSessions, sessions] = directories as [string, string, string, string];
  const name = path.posix.basename(params.path);
  return globalSessions === path.posix.join(global, "sessions") && path.posix.dirname(sessions) === globalSessions && sessions !== globalSessions
    && path.posix.dirname(params.path) === sessions && name.length > ".jsonl".length && name.endsWith(".jsonl") && !name.includes("\\") ? undefined : "unsupported_path";
}
