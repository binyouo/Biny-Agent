import { z } from "zod";

/** biny-server 协议 v1，与 server-go/internal/protocol 逐字一致。 */
export const goBackendProtocolVersion = 1;
export const goBackendMaxFrameBytes = 16 * 1024 * 1024;
const headerBytes = 4;

/**
 * 业务方法的修订号，与服务端握手返回的 revisions 逐项核对。方法的行为改变时两端一起加一，
 * 用来认出方法名相同、行为已经不同的旧二进制。内置方法和测试方法不在这里，不核对。
 */
export const goBackendMethodRevisions: Readonly<Record<string, number>> = { "usage.scan": 1, "workspace.scan": 1, "workspace.snapshot": 1, "search.project": 2, "read.page": 1, "session.summary": 1, "session.messages": 1 };

/** 服务端会返回的错误码。hello 阶段的错误另行归类，见 GoBackendClient。 */
const serverErrorCodes = [
  "protocol_version_mismatch", "handshake_required", "method_not_found", "invalid_request", "invalid_json",
  "frame_too_large", "cancelled", "deadline_exceeded", "internal",
  // Go 不能给出与 TypeScript 相同的结果，因此拒绝这一次输入。连接正常，不算失败。
  "unsupported_lone_surrogate", "unsupported_nesting_depth",
  "unsupported_glob", "unsupported_filename_encoding",
  // search.project：见 tests/fixtures/go-contract/search-projection/README.txt。
  "unsupported_proto_key", "unsupported_number_notation", "unsupported_timestamp_format",
  // read.page：见 tests/fixtures/go-contract/read-page/README.txt 第八节。
  "unsupported_platform", "unsupported_path", "unsupported_file_access", "unsupported_file_binding", "unsupported_file_size",
  "unsupported_line_length", "unsupported_text_encoding", "unsupported_page_size", "unsupported_file_change",
  // session.summary：见 tests/fixtures/go-contract/session-summary/README.txt 第七节。
  "unsupported_invalid_event", "unsupported_file_tail",
  // session.messages：见 tests/fixtures/go-contract/session-messages/README.txt 第四节。
  "unsupported_invalid_history", "unsupported_open_tool_call"
] as const;

export type GoBackendFailureReason =
  | typeof serverErrorCodes[number]
  | "binary_not_found"
  | "spawn_failed"
  | "handshake_failed"
  | "handshake_timeout"
  /** 握手返回的 methods 里没有要调用的方法，请求没有发出。 */
  | "method_not_available"
  /** 方法的修订号与本端编译时的不同，或者服务端没有报告修订号，请求没有发出。 */
  | "method_revision_mismatch"
  | "process_exited"
  /** 连续多次请求等不到回复，进程被判定为卡死并结束。服务端自己报告的 deadline_exceeded 是回复，不算。 */
  | "process_unresponsive"
  /** 之前的失败还在冷却期内，没有尝试 Go。 */
  | "cooling_down"
  /** 输入放不进一帧，没有尝试 Go。不算失败。 */
  | "input_too_large"
  /** search.project 的一批行超过 4 MiB，没有尝试 Go。不算失败。 */
  | "search_batch_too_large"
  /** 服务端发来的内容不符合分帧或响应结构。 */
  | "invalid_response"
  /** 响应结构正确，但调用方无法解析 result。 */
  | "invalid_result"
  /** 服务端返回了协议 v1 之外的错误码，原始错误码在 message 里。 */
  | "unknown_server_error"
  | "client_closed"
  /** 强制结束后仍未等到子进程退出。 */
  | "close_timeout";

export class GoBackendError extends Error {
  readonly name = "GoBackendError";

  constructor(readonly reason: GoBackendFailureReason, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export function serverError(error: { code: string; message: string }): GoBackendError {
  const reason = serverErrorCodes.find(code => code === error.code);
  return reason ? new GoBackendError(reason, error.message) : new GoBackendError("unknown_server_error", `${error.code}: ${error.message}`);
}

export const helloResultSchema = z.object({
  protocolVersion: z.number().int(),
  serverVersion: z.string(),
  methods: z.array(z.string()),
  /** 加入修订号之前的二进制没有这个字段。 */
  revisions: z.record(z.string(), z.number().int().positive()).optional()
});

/**
 * id 为空的错误响应是连接级错误：服务端无法把它对应到某一条请求，例如 invalid_json、frame_too_large，
 * 或与在途请求 id 重复的 invalid_request。
 * - 客户端让全部在途请求以该错误码失败并关闭连接，下次调用新建进程。出错的那条请求等不到自己的回复，
 *   继续使用这条连接只会让它一直等到超时。
 * - 算一次连接失败，与进程退出相同：握手完成后第一次只重建；新进程在有请求成功之前又失败才冷却，
 *   握手期间出现则立即冷却。偶发一次不应停用 Go，连续出现说明两端不兼容，反复重启没有用。
 * 带 id 的错误响应只影响那一条请求，不关闭连接，也不算连接失败。
 */
export const responseSchema = z.discriminatedUnion("ok", [
  z.object({ id: z.string(), ok: z.literal(true), result: z.looseObject({}) }),
  z.object({ id: z.string(), ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) })
]);

export interface GoBackendRequest {
  id: string;
  method: string;
  params: Record<string, unknown>;
  deadlineMs?: number;
}

/** 帧格式：4 字节大端长度 + UTF-8 JSON。 */
export function encodeFrame(request: GoBackendRequest): Buffer {
  const body = Buffer.from(JSON.stringify(request), "utf8");
  if (body.byteLength > goBackendMaxFrameBytes) {
    throw new GoBackendError("frame_too_large", `Request ${request.method} is ${String(body.byteLength)} bytes, over the ${String(goBackendMaxFrameBytes)}-byte frame limit.`);
  }
  const header = Buffer.allocUnsafe(headerBytes);
  header.writeUInt32BE(body.byteLength, 0);
  return Buffer.concat([header, body]);
}

export class FrameDecoder {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private expected: number | undefined;

  /** 逐帧产出，后一帧损坏时不影响同一数据块里已经完整的前一帧。 */
  *push(chunk: Buffer): Generator<unknown> {
    this.chunks.push(chunk);
    this.buffered += chunk.byteLength;
    for (;;) {
      if (this.expected === undefined) {
        if (this.buffered < headerBytes) return;
        this.expected = this.take(headerBytes).readUInt32BE(0);
        if (this.expected > goBackendMaxFrameBytes) {
          throw new GoBackendError("invalid_response", `Go backend announced a ${String(this.expected)}-byte frame, over the limit.`);
        }
      }
      if (this.buffered < this.expected) return;
      const body = this.take(this.expected);
      this.expected = undefined;
      let message: unknown;
      try {
        message = JSON.parse(body.toString("utf8"));
      } catch (error) {
        throw new GoBackendError("invalid_response", "Go backend sent a frame that is not valid JSON.", { cause: error });
      }
      yield message;
    }
  }

  private take(size: number): Buffer {
    const joined = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.buffered);
    this.chunks = joined.byteLength === size ? [] : [joined.subarray(size)];
    this.buffered -= size;
    return joined.subarray(0, size);
  }
}
