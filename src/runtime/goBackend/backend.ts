import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GoBackendConfig } from "../../config/schema.js";
import { GoBackendClient } from "./client.js";
import { GoBackendError, type GoBackendFailureReason } from "./protocol.js";

export type GoBackendModule = keyof GoBackendConfig["modules"];

export interface GoBackendOptions {
  settings: GoBackendConfig;
  /** 默认是 Biny 自身的安装根目录，不是用户打开的工作区。 */
  projectRoot?: string;
  args?: string[];
  handshakeTimeoutMs?: number;
  closeTimeoutMs?: number;
}

export interface GoBackendCall<T> {
  method: string;
  params?: Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
  /** 校验并转换 Go 返回的 result，抛错时按 invalid_result 回退。 */
  parse: (result: unknown) => T;
  /** 原有实现。Go 超时或中途退出后也会执行，因此只能接入可以安全重做的操作。 */
  typescript: () => T | Promise<T>;
}

export type GoBackendOutcome<T> =
  | { source: "go"; value: T }
  /** 模块开关关闭时没有 fallback。 */
  | { source: "typescript"; value: T; fallback?: { reason: GoBackendFailureReason; message: string } };

/** 模块调用 Go 后端的入口。首次需要时才启动子进程，之后复用；创建者负责 close。 */
export class GoBackend {
  private readonly clients = new Set<GoBackendClient>();
  private closed = false;

  constructor(private readonly options: GoBackendOptions) {}

  async run<T>(module: GoBackendModule, call: GoBackendCall<T>): Promise<GoBackendOutcome<T>> {
    const { settings } = this.options;
    if (!settings.enabled || !settings.modules[module]) return { source: "typescript", value: await call.typescript() };
    let failure: GoBackendError;
    try {
      call.signal?.throwIfAborted();
      const result = await this.connect().request(call.method, call.params ?? {}, { timeoutMs: call.timeoutMs, signal: call.signal });
      try {
        return { source: "go", value: call.parse(result) };
      } catch (error) {
        throw new GoBackendError("invalid_result", `Go backend returned an unusable ${call.method} result.`, { cause: error });
      }
    } catch (error) {
      // 调用方自己取消时没有人需要结果，不回退。
      call.signal?.throwIfAborted();
      if (!(error instanceof GoBackendError)) throw error;
      failure = error;
    }
    return { source: "typescript", value: await call.typescript(), fallback: { reason: failure.reason, message: failure.message } };
  }

  /** 等待所有子进程退出并释放句柄。之后的调用以 client_closed 回退。 */
  async close(): Promise<void> {
    this.closed = true;
    const failed = (await Promise.allSettled([...this.clients].map(async client => await client.close()))).find(result => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  private connect(): GoBackendClient {
    if (this.closed) throw new GoBackendError("client_closed", "Go backend is closed.");
    for (const client of this.clients) {
      if (client.state === "open") return client;
      if (client.state === "stopped") this.clients.delete(client);
    }
    const root = this.options.projectRoot ?? installRoot();
    const client = new GoBackendClient({
      binaryPath: resolveBinary(root, this.options.settings.binaryPath),
      args: this.options.args,
      clientVersion: installedVersion(),
      handshakeTimeoutMs: this.options.handshakeTimeoutMs,
      closeTimeoutMs: this.options.closeTimeoutMs
    });
    this.clients.add(client);
    return client;
  }
}

/** 配置了 binaryPath 就只用它，写错时报 binary_not_found，不悄悄换成默认位置的另一个版本。 */
function resolveBinary(root: string, configured?: string): string {
  const file = path.resolve(root, configured ?? `out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new GoBackendError("binary_not_found", `Go backend binary not found: ${file}`);
  return file;
}

/** 源码、dist 和打包后的 out/main 离根目录的层数不同，因此向上找最近的 package.json。 */
function installRoot(): string {
  const start = path.dirname(fileURLToPath(import.meta.url));
  for (let directory = start; ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, "package.json"))) return directory;
    if (directory === path.dirname(directory)) return start;
  }
}

function installedVersion(): string {
  try {
    const { version } = JSON.parse(readFileSync(path.join(installRoot(), "package.json"), "utf8")) as { version?: unknown };
    return typeof version === "string" ? version : "unknown";
  } catch {
    return "unknown";
  }
}
