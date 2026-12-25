import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { AgentConfig } from "../config/schema.js";
import { codeModeGuestSource, codeModeMemoryMarker } from "./codeModeGuest.js";

const bunPackages: Partial<Record<string, string>> = {
  "darwin-arm64": "@oven/bun-darwin-aarch64",
  // x64 使用 baseline 构建：默认构建需要 AVX2，在较旧的处理器和部分虚拟机上无法启动。
  "darwin-x64": "@oven/bun-darwin-x64-baseline",
  "linux-arm64": "@oven/bun-linux-aarch64",
  "linux-x64": "@oven/bun-linux-x64-baseline",
  "win32-arm64": "@oven/bun-windows-aarch64",
  "win32-x64": "@oven/bun-windows-x64-baseline"
};
const maxProtocolOverheadBytes = 64 * 1024;
const maxStderrLength = 4_000;

export type CodeModeBridgeMethod = "invoke" | "search" | "describeTool" | "describeNamespace";

export interface CodeModeScriptLimits {
  /** 脚本自身的执行时间，不含等待工具的时间。 */
  executionTimeoutMs: number;
  /** 整段脚本的最长存续时间，用于宿主意外退出后清理进程。 */
  wallTimeoutMs: number;
  memoryLimitBytes: number;
  maxResultBytes: number;
  maxConsoleOutputBytes: number;
  maxToolInputBytes: number;
  maxToolOutputBytes: number;
  maxInFlightCalls: number;
}

export interface CodeModeScriptOptions {
  code: string;
  /** auto 先按 JavaScript 解析，解析不了再按 TypeScript 编译。 */
  language: "auto" | "javascript" | "typescript";
  limits: CodeModeScriptLimits;
  signal: AbortSignal;
  bridge(method: CodeModeBridgeMethod, args: Record<string, unknown>): Promise<unknown>;
  onConsole(event: { text: string; truncated: boolean }): void;
}

/** 返回当前系统不能运行 Code Mode 的原因；可以运行时返回 undefined。 */
export function codeModeUnavailableReason(platform: NodeJS.Platform = process.platform, release = os.release()): string | undefined {
  // Bun 只支持 macOS 13（Darwin 22）及以上。
  if (platform === "darwin" && Number.parseInt(release, 10) < 22) return "Code Mode requires macOS 13 or later.";
  if (!resolveBunExecutable()) return `The Bun runtime for ${process.platform}-${process.arch} is not installed. Reinstall Biny with optional dependencies enabled.`;
  return undefined;
}

/** 实际采用的工具执行方式：设置为 Code Mode 但本机无法运行 Bun 时，改为直接调用工具。 */
export function effectiveToolExecutionMode(config: Pick<AgentConfig, "agent">): AgentConfig["agent"]["toolExecutionMode"] {
  return config.agent.toolExecutionMode === "code_mode" && codeModeUnavailableReason() ? "direct" : config.agent.toolExecutionMode;
}

let bunExecutable: string | undefined;
export function resolveBunExecutable(): string | undefined {
  if (bunExecutable) return bunExecutable;
  const name = bunPackages[`${process.platform}-${process.arch}`];
  if (!name) return undefined;
  let file: string;
  try {
    file = path.join(path.dirname(createRequire(import.meta.url).resolve(`${name}/package.json`)), "bin", process.platform === "win32" ? "bun.exe" : "bun");
  } catch {
    return undefined;
  }
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (process.versions.electron && resources) {
    const relative = path.relative(path.join(resources, "app.asar"), file);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) file = path.join(resources, "app.asar.unpacked", relative);
  }
  if (!existsSync(file)) return undefined;
  bunExecutable = file;
  return file;
}

/** 脚本进程在 macOS 上的系统级限制：不能联网、写文件、启动其他程序，只能读系统库、Bun 本身和运行目录。 */
export function buildCodeModeSeatbeltProfile(executable: string, directory: string): string {
  const literal = (value: string): string => `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny process-fork)",
    "(deny process-exec*)",
    `(allow process-exec* (literal ${literal(executable)}))`,
    "(deny file-write*)",
    '(allow file-write-data (literal "/dev/null") (literal "/dev/dtracehelper"))',
    "(deny file-read-data)",
    '(allow file-read-data (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/private/var/db/dyld") (subpath "/private/var/db/timezone") (subpath "/dev")',
    `  (literal ${literal(executable)}) (subpath ${literal(directory)}))`,
    "(deny appleevent-send)",
    "(deny hid-control)",
    "(deny mach-lookup)",
    "(deny signal)",
    "(allow signal (target self))",
    ""
  ].join("\n");
}

/** 在单独的 Bun 进程中运行一段脚本，返回脚本的 JSON 结果；脚本失败、超限或取消时抛出错误。 */
export async function runCodeModeScript(options: CodeModeScriptOptions): Promise<unknown> {
  const { signal } = options;
  signal.throwIfAborted();
  const unavailable = codeModeUnavailableReason();
  const executable = resolveBunExecutable();
  if (unavailable || !executable) throw new Error(unavailable ?? "The Bun runtime is not installed.");
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-code-mode-")));
  try {
    const entry = path.join(directory, "runtime.mjs");
    await writeFile(entry, codeModeGuestSource, { mode: 0o600 });
    signal.throwIfAborted();
    const command = await realpath(executable);
    // 空目录作为工作目录和 HOME，避免读到项目或用户的 bunfig、.env 和 package.json。
    const args = ["--no-install", "--no-env-file", "--smol", entry];
    const sandboxed = process.platform === "darwin";
    const child = spawn(sandboxed ? "/usr/bin/sandbox-exec" : command,
      sandboxed ? ["-p", buildCodeModeSeatbeltProfile(command, directory), command, ...args] : args, {
        cwd: directory,
        env: scriptEnvironment(directory),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true
      });
    return await superviseScript(child, options);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
}

function scriptEnvironment(directory: string): NodeJS.ProcessEnv {
  return {
    HOME: directory, USERPROFILE: directory, TMPDIR: directory, TEMP: directory, TMP: directory,
    LANG: process.env.LANG ?? "en_US.UTF-8", NO_COLOR: "1", DO_NOT_TRACK: "1",
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {})
  };
}

async function superviseScript(child: ChildProcess, options: CodeModeScriptOptions): Promise<unknown> {
  const { limits, signal } = options;
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw new Error("Code Mode process has no standard streams.");
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let settled = false;
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const succeed = (value: unknown): void => { settled = true; resolve(value); };
      const fail = (error: unknown): void => { settled = true; reject(error); };
      const send = (message: Record<string, unknown>): void => { if (!settled && stdin.writable) stdin.write(`${JSON.stringify(message)}\n`); };
      const abort = (): void => fail(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) return abort();

      // 脚本占着主线程时不会回应 ping，等待回应的时间就是它连续执行的时间。
      const interval = Math.min(250, Math.max(20, Math.floor(limits.executionTimeoutMs / 4)));
      const exceeded = (): void => fail(new Error(`Script exceeded its ${String(limits.executionTimeoutMs)}ms execution time budget (tool waits excluded).`));
      let usedMs = 0;
      let lastCpuMs = 0;
      let lastPongAt = 0;
      let pingSentAt: number | undefined;
      const watch = (): void => {
        const now = performance.now();
        if (pingSentAt === undefined) { pingSentAt = now; send({ type: "ping" }); }
        else if (usedMs + now - pingSentAt >= limits.executionTimeoutMs) exceeded();
      };
      const pong = (cpuMs: number): void => {
        const now = performance.now();
        // 进程的 CPU 时间包含垃圾回收和编译线程，不能超过实际经过的时间。
        usedMs += Math.min(Math.max(0, cpuMs - lastCpuMs), now - lastPongAt);
        lastCpuMs = cpuMs;
        lastPongAt = now;
        pingSentAt = undefined;
        if (usedMs >= limits.executionTimeoutMs) exceeded();
      };

      const call = async (id: number, method: CodeModeBridgeMethod, args: Record<string, unknown>): Promise<void> => {
        try {
          const text = JSON.stringify(await options.bridge(method, args)) as string | undefined;
          if (text !== undefined && Buffer.byteLength(text) > limits.maxToolOutputBytes) {
            throw new Error(`Tool output exceeds the ${String(limits.maxToolOutputBytes)} byte size limit.`);
          }
          send({ type: "result", id, ok: true, text });
        } catch (error) {
          send({ type: "result", id, ok: false, text: error instanceof Error ? error.message : String(error) });
        }
      };
      const receive = (line: string): void => {
        const message = JSON.parse(line) as Record<string, unknown>;
        switch (message.type) {
          case "started":
            lastPongAt = performance.now();
            watchdog = setInterval(watch, interval);
            break;
          case "pong": pong(Number(message.cpuMs)); break;
          case "console": options.onConsole({ text: String(message.text), truncated: message.truncated === true }); break;
          case "call":
            if (!isBridgeMethod(message.method) || typeof message.args !== "object" || message.args === null) throw new Error("Invalid Code Mode tool request.");
            void call(Number(message.id), message.method, message.args as Record<string, unknown>);
            break;
          case "done": succeed(message.value); break;
          case "fail": fail(new Error(String(message.error))); break;
          default: throw new Error("Invalid Code Mode runtime message.");
        }
      };

      const maxLineBytes = Math.max(limits.maxResultBytes, limits.maxToolInputBytes, limits.maxConsoleOutputBytes * 6) + maxProtocolOverheadBytes;
      let chunks: Buffer[] = [];
      let bufferedBytes = 0;
      stdout.on("data", (chunk: Buffer) => {
        try {
          let begin = 0;
          for (let end = chunk.indexOf(10); end !== -1 && !settled; end = chunk.indexOf(10, begin)) {
            const line = Buffer.concat([...chunks, chunk.subarray(begin, end)]).toString("utf8");
            chunks = [];
            bufferedBytes = 0;
            begin = end + 1;
            receive(line);
          }
          if (begin < chunk.length && !settled) {
            chunks.push(chunk.subarray(begin));
            bufferedBytes += chunk.length - begin;
            if (bufferedBytes > maxLineBytes) throw new Error("Code Mode runtime message exceeds its byte size limit.");
          }
        } catch (error) { fail(error); }
      });
      let diagnostics = "";
      stderr.setEncoding("utf8").on("data", (text: string) => { diagnostics = (diagnostics + text).slice(-maxStderrLength); });
      stdin.on("error", () => undefined);
      child.once("error", (error) => fail(new Error(`Could not start the Bun runtime: ${error.message}`)));
      // close 在输出读完后触发，已经写出的结果优先于退出状态。
      child.once("close", (code, killedBy) => {
        if (settled) return;
        fail(new Error(diagnostics.includes(codeModeMemoryMarker)
          ? `Script exceeded its ${String(limits.memoryLimitBytes)} byte memory limit.`
          : `Bun runtime exited unexpectedly (${killedBy ?? String(code)}).${diagnostics.trim() ? ` ${diagnostics.trim()}` : ""}`));
      });
      send({ type: "start", code: options.code, language: options.language, limits: {
        maxInFlight: limits.maxInFlightCalls, maxResultBytes: limits.maxResultBytes, maxToolInputBytes: limits.maxToolInputBytes,
        maxConsoleOutputBytes: limits.maxConsoleOutputBytes, memoryLimitBytes: limits.memoryLimitBytes, lifetimeMs: limits.wallTimeoutMs + 5_000
      } });
    });
  } finally {
    clearInterval(watchdog);
    child.kill("SIGKILL");
    await exited;
  }
}

function isBridgeMethod(value: unknown): value is CodeModeBridgeMethod {
  return value === "invoke" || value === "search" || value === "describeTool" || value === "describeNamespace";
}
