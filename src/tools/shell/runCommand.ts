import { prepareRtk, type RtkReceipt } from "./rtk.js";
/**
 * Shell 命令工具模块。
 *
 * `Bash` 在当前工作区执行本地 shell 命令，并把 stdout、stderr 和退出码统一返回。
 * 命令是否安全、是否需要确认由权限层处理，这里只负责受限超时和输出收集。
 */
import { homedir, tmpdir } from "node:os";
import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { BoundedUtf8Tail } from "./boundedUtf8Tail.js";
import { captureMetadata } from "./captureMetadata.js";
import { z } from "zod";
import { ToolAccesses } from "../access.js";
import { describeSandbox, sandboxCommand, type SandboxOptions } from "./sandbox.js";
import type { SandboxConfig } from "../../config/schema.js";
import type {
  ManagedProcessReadinessProbe,
  ManagedProcessService,
  ManagedProcessSnapshot
} from "../../runtime/ManagedProcessService.js";
import type { Tool, ToolContext, ToolUpdate, ToolExecutionContext } from "../types.js";
import { resolveWorkspaceDirectory } from "../../workspace/resolvePath.js";
import { managedProcessReadinessParameters, managedProcessReadinessSchema } from "../process/managedProcesses.js";
import { defaultShell, shellCommandInvocation, shellGuidance, type ShellPlan } from "./shell.js";

const maxOutputBytes = 1024 * 1024;
/** 普通调用仍只保留 1MiB；Bash 工具会在这个更大的边界内尽量保留全文，交给上层归档。 */
const maxCapturedOutputBytes = 8 * 1024 * 1024;
const defaultTimeoutMs = 120_000;
const defaultTerminationGraceMs = 1_000;
const defaultKillSettleMs = 1_000;

export interface RunCommandArgs {
  command: string;
  description?: string;
  cwd?: string;
  timeoutMs?: number;
  background?: boolean;
  url?: string;
  readiness?: ManagedProcessReadinessProbe;
}

export type RunCommandToolResult =
  | (RunCommandResult & { background: false })
  | { background: true; sandbox: string; process: ManagedProcessSnapshot };

export interface RunCommandResult {
  status: "completed" | "failed" | "timed_out";
  rtk?: RtkReceipt;
  executedCommand?: string;
  optimizationWarning?: string;
  /** 这次执行实际生效的沙箱边界；未生效时说明原因。 */
  sandbox?: string;
  stdout: string;
  stderr: string;
  /** stdout 的原始输入字节数；stdout 可能只保留了末尾。 */
  stdoutBytes: number;
  stdoutRetainedBytes: number;
  /** Discarded decoded-text UTF-8 bytes, not raw input bytes; absent in older results. */
  stdoutCaptureOmittedBytes?: number;
  stdoutTruncated: boolean;
  stdoutTruncationDirection?: "tail";
  /** stderr 的原始输入字节数，加上附加诊断的 UTF-8 字节数；stderr 可能只保留了末尾。 */
  stderrBytes: number;
  stderrRetainedBytes: number;
  /** Discarded decoded-text UTF-8 bytes, including diagnostics; absent in older results. */
  stderrCaptureOmittedBytes?: number;
  stderrTruncated: boolean;
  stderrTruncationDirection?: "tail";
  exitCode: number;
  error?: string;
}

export interface RunShellCommandOptions {
  shell?: ShellPlan;
  signal?: AbortSignal;
  /** Internal observation only; this evidence never changes the public result. */
  onCompletionEvidence?: (evidence: ShellCompletionEvidence) => void;
  /** 追加到子进程环境的变量；不提供时继承当前进程环境。 */
  env?: Record<string, string>;
  onUpdate?: (update: ToolUpdate) => void;
  timeoutMs?: number;
  terminationGraceMs?: number;
  killSettleMs?: number;
  /** 工具调用尽量保留较大的完整输出，避免在回合归档之前丢掉前半段。 */
  captureFullOutput?: boolean;
  /** 完整输出捕获的硬上限，超过后仍保留尾部并明确标记。 */
  maxCapturedOutputBytes?: number;
}

/** A normal shell exit is evidence of completion, not proof that it had no effects. */
export type ShellCompletionEvidence = "normal_exit" | "unconfirmed";

export interface RunCommandToolOptions {
  rtkEnabled?: () => boolean | Promise<boolean>;
  shell?: ShellPlan;
  /** 内部调用方可收紧单次命令超时；普通模型工具继续使用 runShellCommand 的默认值。 */
  timeoutMs?: number;
  controlledComputerUse?: boolean;
  executionScope?: (context: ToolExecutionContext, args: RunCommandArgs) => {
    env: Record<string, string>;
    resultMetadata(): Record<string, unknown>;
    dispose(): void;
  } | undefined;
}

export function createRunCommandTool(
  context: ToolContext,
  sandbox?: SandboxConfig,
  options: RunCommandToolOptions = {},
  managedProcesses?: ManagedProcessService
): Tool<RunCommandArgs, RunCommandToolResult> {
  const shell = options.shell ?? defaultShell();
  const sandboxOptions: SandboxOptions = { mode: sandbox?.mode ?? "off", allowNetwork: sandbox?.allowNetwork ?? true, allowDesktopControl: options.controlledComputerUse && process.platform === "darwin" ? false : undefined };
  const schema = z.object({
    command: z.string().min(1),
    description: z.string().trim().max(200).optional(),
    cwd: z.string().min(1).optional(),
    timeoutMs: z.number().int().min(1).max(600_000).optional(),
    background: z.boolean().optional(),
    url: z.string().url().optional(),
    readiness: managedProcessReadinessSchema.optional()
  }).superRefine((args, refinement) => {
    if (args.background === true) {
      if (args.timeoutMs !== undefined) refinement.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["timeoutMs"],
        message: "timeoutMs is only available for foreground commands; use readiness.timeoutMs to bound startup checks."
      });
      return;
    }
    for (const key of ["url", "readiness"] as const) {
      if (args[key] !== undefined) refinement.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} requires background: true.`
      });
    }
  }) satisfies z.ZodType<RunCommandArgs>;
  return {
    name: "Bash",
    description: "Run a shell command in the workspace. Foreground commands have a bounded timeout; set background for servers and other long-running commands, then use ProcessStatus or KillShell with the returned process ID." + shellGuidance(shell),
    promptSnippet: "Run a finite command or start a managed background process",
    promptGuidelines: ["Provide a brief description of the command purpose in the user's language", "Use background instead of &, nohup, or disown for long-running commands; pass a workspace-relative cwd for commands in a subdirectory", "Native desktop actions must use the Computer Use MCP tools. Never substitute biny cu, another native daemon, AppleScript, Quartz, clipboard paste, or app activation when an action is unavailable, paused, denied or unverified. Ask for the missing permission or inspect a fresh observation."],
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", minLength: 1, description: "Shell command to run in the workspace." },
        description: { type: "string", maxLength: 200, description: "Brief task description in the user's language for the activity row, for example Check project files. Describe the purpose, not the shell syntax." },
        cwd: { type: "string", minLength: 1, description: "Optional workspace-relative working directory." },
        timeoutMs: { type: "integer", minimum: 1, maximum: 600_000, description: "Foreground timeout in milliseconds; defaults to 120000." },
        background: { type: "boolean", description: "Start a runtime-managed background process instead of waiting for completion." },
        url: { type: "string", description: "Optional user-facing URL for a background service." },
        readiness: managedProcessReadinessParameters
      },
      required: ["command"],
      additionalProperties: false
    },
    schema,
    capability: "shell.execute",
    risk: "execute",
    resolveExecution(args) {
      if (options.controlledComputerUse && /(?:^|[;&|\n])\s*(?:[\w-]+=\S+\s+)*(?:(?:env|command|exec)\s+)*(?:["']?[^\s"';&|]*\/)?["']?biny["']?\s+(?:cu\b|computer\s+mcp\b)/iu.test(args.command)) {
        throw new Error("computer_shell_bypass_refused: use Computer Use MCP tools with current session ownership, observation and approval; Shell is not a desktop-control fallback.");
      }
      if (args.background === true && !managedProcesses) throw new Error("Background Bash is unavailable in this runtime.");
      if (args.background === true && args.timeoutMs !== undefined) {
        throw new Error("Background Bash does not accept timeoutMs; use readiness.timeoutMs to bound startup checks.");
      }
      if (args.background !== true && (args.url !== undefined || args.readiness !== undefined)) {
        throw new Error("Bash url and readiness require background: true.");
      }
      const preview = args.command.length > 80 ? `${args.command.slice(0, 80)}...` : args.command;
      const inferredCwd = inferredCommandCwd(args.command);
      const commandCwd = resolveWorkspaceDirectory(context.workspaceRoot, args.cwd ?? inferredCwd ?? ".", context.ignore);
      return {
        accesses: ToolAccesses.readWriteTree(commandCwd),
        display: { kind: "command", command: args.command, cwd: commandCwd, language: shell.kind === "powershell" || shell.kind === "pwsh" ? "powershell" : shell.kind === "cmd" ? "batch" : "bash" },
        description: args.description?.trim() || `${args.background === true ? "Start background" : "Run"} ${preview}`,
        approvalRule: `Bash(${args.command})`,
        async execute(executionContext) {
          const { signal, onUpdate, deniedPaths } = executionContext;
          const currentCwd = resolveWorkspaceDirectory(context.workspaceRoot, args.cwd ?? inferredCwd ?? ".", context.ignore);
          if (currentCwd !== commandCwd) throw new Error("The command working directory changed after the tool call was prepared.");
          const cwd = args.cwd || !inferredCwd ? commandCwd : context.workspaceRoot;
          const executionSandbox = { ...sandboxOptions, denyPaths: deniedPaths };
          const rtk = args.background !== true && shell.kind !== "cmd" && await options.rtkEnabled?.()
            ? await prepareRtk(args.command, shell.kind) : undefined;
          let scope: ReturnType<NonNullable<RunCommandToolOptions["executionScope"]>>;
          try {
            const sandboxed = sandboxCommand(rtk?.command ?? args.command, context.workspaceRoot, executionSandbox, {
              platform: process.platform,
              home: homedir(),
              temporaryDirectory: tmpdir()
            });
            const sandboxDescription = sandboxed.applied
              ? describeSandbox(executionSandbox, process.platform)
              : `not applied (${sandboxed.reason ?? "unknown"})`;
            scope = options.executionScope?.(executionContext, args);
            if (args.background === true) {
              const process = await managedProcesses!.start({
                command: sandboxed.command,
                displayCommand: args.command,
                description: args.description?.trim() || undefined,
                cwd,
                url: args.url,
                readiness: args.readiness,
                shell,
                signal
              });
              return { background: true, sandbox: sandboxDescription, process };
            }
            const commandStarted = performance.now();
            const result = await runShellCommand(cwd, sandboxed.command, {
              signal, onUpdate, timeoutMs: args.timeoutMs ?? options.timeoutMs,
              captureFullOutput: true, shell, env: { ...scope?.env, ...rtk?.env }
            });
            const durationMs = Math.max(0, Math.round(performance.now() - commandStarted));
            let receipt: RtkReceipt | undefined;
            let optimizationWarning: string | undefined;
            if (rtk?.env) {
              try {
                receipt = rtk.readReceipt();
                if (receipt) receipt.durationMs = durationMs;
              }
              catch { optimizationWarning = "命令已执行，RTK 统计不可用；不会重新执行命令。"; }
              if (!receipt) optimizationWarning ??= "命令已执行，未取得 RTK 统计。";
            }
            return { ...result, background: false, sandbox: sandboxDescription, ...scope?.resultMetadata(),
              rtk: receipt, executedCommand: rtk?.env ? rtk.command : undefined, optimizationWarning };

          } finally { try { scope?.dispose(); } finally { await rtk?.dispose(); } }
        }
      };
    }
  };
}

function inferredCommandCwd(command: string): string | undefined {
  const match = command.match(/^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*&&/u);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

export async function runShellCommand(cwd: string, command: string, options: RunShellCommandOptions = {}): Promise<RunCommandResult> {
  let evidence: ShellCompletionEvidence = "unconfirmed";
  try {
    return await runShellCommandWithCompletionEvidence(cwd, command, options, () => { evidence = "normal_exit"; });
  } catch (error) {
    evidence = "unconfirmed";
    throw error;
  } finally {
    try {
      options.onCompletionEvidence?.(evidence);
    } catch {
      // An observer cannot replace an already-settled command outcome.
    }
  }
}

async function runShellCommandWithCompletionEvidence(
  cwd: string,
  command: string,
  options: RunShellCommandOptions,
  onNormalExit: () => void
): Promise<RunCommandResult> {
  options.signal?.throwIfAborted();
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const terminationGraceMs = options.terminationGraceMs ?? defaultTerminationGraceMs;
  const killSettleMs = options.killSettleMs ?? defaultKillSettleMs;
  const outputLimitBytes = options.captureFullOutput
    ? Math.min(options.maxCapturedOutputBytes ?? maxCapturedOutputBytes, maxCapturedOutputBytes)
    : maxOutputBytes;
  if (![timeoutMs, terminationGraceMs, killSettleMs].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new RangeError("Shell timeout and grace durations must be non-negative finite numbers.");
  }
  if (!Number.isSafeInteger(outputLimitBytes) || outputLimitBytes < 1) {
    throw new RangeError("Shell output capture limit must be a positive safe integer.");
  }

  return await new Promise<RunCommandResult>((resolve, reject) => {
    options.signal?.throwIfAborted();
    const stdoutBuffer = new BoundedUtf8Tail(outputLimitBytes);
    const stderrBuffer = new BoundedUtf8Tail(outputLimitBytes);
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutDecodedBytes = 0;
    let stderrDecodedBytes = 0;
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let outputFinalized = false;
    let settled = false;
    let childClosed = false;
    let drainingOutput = false;
    let stopReason: "abort" | "timeout" | undefined;
    let terminationTimer: ReturnType<typeof setTimeout> | undefined;
    let killSettleTimer: ReturnType<typeof setTimeout> | undefined;
    let windowsTreeKill: ChildProcess | undefined;
    let windowsTreeKillPending = false;
    const trackedUnixPids = new Set<number>();
    let unixStopInitialized = false;
    let pendingUpdates: ToolUpdate[] = [];
    let pendingUpdateBytes = 0;
    let outputTimer: ReturnType<typeof setTimeout> | undefined;

    const flushUpdates = (): void => {
      if (outputTimer !== undefined) clearTimeout(outputTimer);
      outputTimer = undefined;
      const updates = pendingUpdates;
      pendingUpdates = [];
      pendingUpdateBytes = 0;
      for (const update of updates) options.onUpdate?.(update);
    };
    const queueOutput = (kind: "stdout" | "stderr", text: string): void => {
      if (!text || !options.onUpdate) return;
      const previous = pendingUpdates.at(-1);
      if (previous?.kind === kind) previous.text += text;
      else pendingUpdates.push({ kind, text });
      pendingUpdateBytes += Buffer.byteLength(text, "utf8");
      if (pendingUpdateBytes >= 64 * 1024 || pendingUpdates.length >= 128) flushUpdates();
      else outputTimer ??= setTimeout(flushUpdates, 50);
    };

    const shell = options.shell ?? defaultShell();
    const env = options.env ? { ...process.env, ...options.env } : process.env;
    const invocation = shell.kind === "posix" ? undefined : shellCommandInvocation(shell, command, env);
    const spawnOptions = {
      cwd,
      shell: invocation?.shell ?? invocation === undefined,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
      env: invocation?.env ?? env
    };
    const child = invocation ? spawn(invocation.executable, invocation.args, spawnOptions) : spawn(command, spawnOptions);

    const appendDiagnostic = (message: string) => {
      const text = `${stderrBuffer.retainedBytes > 0 ? "\n" : ""}${message}`;
      stderrBytes += Buffer.byteLength(text, "utf8");
      stderrDecodedBytes += Buffer.byteLength(text, "utf8");
      stderrBuffer.append(text);
      flushUpdates();
      options.onUpdate?.({ kind: "stderr", text });
    };
    const onStdout = (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      const text = stdoutDecoder.write(chunk);
      stdoutDecodedBytes += Buffer.byteLength(text, "utf8");
      stdoutBuffer.append(text);
      queueOutput("stdout", text);
    };
    const onStderr = (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      const text = stderrDecoder.write(chunk);
      stderrDecodedBytes += Buffer.byteLength(text, "utf8");
      stderrBuffer.append(text);
      queueOutput("stderr", text);
    };
    const finalizeOutput = (): void => {
      if (outputFinalized) return;
      outputFinalized = true;
      const stdoutRemainder = stdoutDecoder.end();
      const stderrRemainder = stderrDecoder.end();
      stdoutDecodedBytes += Buffer.byteLength(stdoutRemainder, "utf8");
      stderrDecodedBytes += Buffer.byteLength(stderrRemainder, "utf8");
      stdoutBuffer.append(stdoutRemainder);
      stderrBuffer.append(stderrRemainder);
      queueOutput("stdout", stdoutRemainder);
      queueOutput("stderr", stderrRemainder);
      flushUpdates();
    };
    const cleanup = () => {
      clearTimeout(commandTimer);
      if (terminationTimer) clearTimeout(terminationTimer);
      if (killSettleTimer) clearTimeout(killSettleTimer);
      options.signal?.removeEventListener("abort", onAbort);
      child.stdout?.removeListener("data", onStdout);
      child.stderr?.removeListener("data", onStderr);
      child.removeListener("error", onError);
      child.removeListener("close", onClose);
      windowsTreeKill?.removeAllListeners();
      windowsTreeKill?.unref();
    };
    const settleStopped = () => {
      if (stopReason === "abort") {
        settle(abortReason(options.signal));
        return;
      }
      settle(undefined, 124, "timed_out");
    };
    const settleStoppedAfterOutput = () => {
      if (settled) return;
      if (childClosed) {
        settleStopped();
        return;
      }
      if (drainingOutput) return;
      // Process termination does not imply that its output pipes have drained.
      // Stop signalling, but retain the existing hard deadline when there is one.
      drainingOutput = true;
      if (terminationTimer) clearTimeout(terminationTimer);
      if (!killSettleTimer) {
        killSettleTimer = setTimeout(() => {
          if (settled) return;
          child.stdout?.destroy();
          child.stderr?.destroy();
          child.unref();
          settleStopped();
        }, killSettleMs);
      }
    };
    const settle = (error: unknown, exitCode?: number, stopStatus?: Extract<RunCommandResult["status"], "timed_out">, exitSignal?: NodeJS.Signals) => {
      if (settled) return;
      settled = true;
      cleanup();
      finalizeOutput();
      if (error !== undefined) {
        reject(error);
        return;
      }
      const resolvedExitCode = exitCode ?? 1;
      const status = stopStatus ?? (resolvedExitCode === 0 && !exitSignal ? "completed" : "failed");
      const failureMessage = status === "timed_out"
        ? `Command timed out after ${String(timeoutMs)}ms.`
        : exitSignal ? `Command terminated by signal ${exitSignal}.`
        : status === "failed" ? `Command exited with code ${String(resolvedExitCode)}.` : undefined;
      options.onUpdate?.({
        kind: "status",
        text: status === "timed_out" ? `Timed out with exit code ${String(resolvedExitCode)}`
          : exitSignal ? `Terminated by signal ${exitSignal}` : `Exited with ${String(resolvedExitCode)}`
      });
      const stdout = stdoutBuffer.toString();
      const stderr = stderrBuffer.toString();
      const stdoutRetainedBytes = stdoutBuffer.retainedBytes;
      const stderrRetainedBytes = stderrBuffer.retainedBytes;
      const { omittedBytes: stdoutCaptureOmittedBytes, truncated: stdoutTruncated } = captureMetadata(stdoutDecodedBytes, stdoutRetainedBytes);
      const { omittedBytes: stderrCaptureOmittedBytes, truncated: stderrTruncated } = captureMetadata(stderrDecodedBytes, stderrRetainedBytes);
      resolve({
        status,
        stdout,
        stderr,
        stdoutBytes,
        stdoutRetainedBytes,
        stdoutCaptureOmittedBytes,
        stdoutTruncated,
        stdoutTruncationDirection: stdoutTruncated ? "tail" : undefined,
        stderrBytes,
        stderrRetainedBytes,
        stderrCaptureOmittedBytes,
        stderrTruncated,
        stderrTruncationDirection: stderrTruncated ? "tail" : undefined,
        exitCode: resolvedExitCode,
        error: failureMessage
      });
    };
    const forceKill = async () => {
      if (settled || drainingOutput) return;
      flushUpdates();
      options.onUpdate?.({ kind: "status", text: "Command did not stop after SIGTERM; sending SIGKILL." });
      if (child.pid !== undefined) {
        for (const pid of await descendantProcessIds([child.pid, ...trackedUnixPids])) trackedUnixPids.add(pid);
      }
      if (settled || drainingOutput) return;
      signalTrackedProcesses(trackedUnixPids, "SIGKILL");
      signalProcessGroup(child, "SIGKILL");
      if (settled || drainingOutput) return;
      killSettleTimer = setTimeout(() => {
        if (settled) return;
        // Never leave the agent waiting forever for a broken child-process close event.
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        settleStopped();
      }, killSettleMs);
    };
    const killWindowsProcessTree = () => {
      if (settled || child.pid === undefined) {
        settleStopped();
        return;
      }
      windowsTreeKillPending = true;
      windowsTreeKill = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore"
      });
      windowsTreeKill.once("close", () => {
        windowsTreeKillPending = false;
        settleStoppedAfterOutput();
      });
      windowsTreeKill.once("error", () => {
        // Fall back to the direct child. The hard-settle timer remains active;
        // Windows installations normally provide taskkill for process-tree cleanup.
        try {
          child.kill();
        } catch {
          // The hard-settle timer still guarantees a bounded caller wait.
        }
      });
      killSettleTimer = setTimeout(() => {
        if (settled) return;
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        settleStopped();
      }, terminationGraceMs + killSettleMs);
    };
    const requestStop = (reason: "abort" | "timeout") => {
      if (settled) return;
      clearTimeout(commandTimer);
      if (!stopReason) {
        stopReason = reason;
        if (reason === "abort") appendDiagnostic("Command interrupted.");
        else appendDiagnostic(`Command timed out after ${String(timeoutMs)}ms.`);
        if (process.platform === "win32") {
          killWindowsProcessTree();
          return;
        }
        void (async () => {
          if (child.pid !== undefined) {
            trackedUnixPids.add(child.pid);
            for (const pid of await descendantProcessIds([child.pid])) trackedUnixPids.add(pid);
          }
          if (settled || drainingOutput) return;
          unixStopInitialized = true;
          // Snapshot descendants before terminating the original process group;
          // otherwise a setsid/double-fork child can be re-parented and disappear
          // from the tree before we learn its pid.
          signalTrackedProcesses(trackedUnixPids, "SIGTERM");
          signalProcessGroup(child, "SIGTERM");
          if (settled || drainingOutput) return;
          if (!processGroupExists(child) && !trackedProcessesExist(trackedUnixPids)) {
            settleStoppedAfterOutput();
            return;
          }
          terminationTimer = setTimeout(() => { void forceKill(); }, terminationGraceMs);
        })();
        return;
      }
      if (reason === "abort") stopReason = "abort";
    };
    function onAbort(): void {
      requestStop("abort");
    }
    function onError(error: Error): void {
      if (settled || drainingOutput) return;
      if (stopReason) {
        if (process.platform === "win32") {
          if (!windowsTreeKillPending) settleStoppedAfterOutput();
        } else if (unixStopInitialized && !processGroupExists(child) && !trackedProcessesExist(trackedUnixPids)) {
          settleStoppedAfterOutput();
        }
        return;
      }
      settle(error);
    }
    function onClose(code: number | null, signal: NodeJS.Signals | null = null): void {
      if (settled) return;
      childClosed = true;
      if (drainingOutput) {
        settleStopped();
        return;
      }
      if (stopReason) {
        if (process.platform === "win32") {
          if (!windowsTreeKillPending) settleStopped();
          return;
        }
        // The shell can exit before a background descendant. Keep the grace/KILL
        // timers alive until the whole process group is gone.
        if (unixStopInitialized && !processGroupExists(child) && !trackedProcessesExist(trackedUnixPids)) settleStopped();
        return;
      }
      if (typeof code === "number" && Number.isSafeInteger(code) && code >= 0 && signal === null) onNormalExit();
      settle(undefined, typeof code === "number" ? code : 1, undefined, signal ?? undefined);
    }

    const commandTimer = setTimeout(() => requestStop("timeout"), timeoutMs);
    child.stdout?.on("data", onStdout);
    child.stderr?.on("data", onStderr);
    child.on("error", onError);
    child.on("close", onClose);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    options.onUpdate?.({ kind: "status", text: `Started: ${command}` });

    // Abort cannot normally fire between the pre-spawn check and listener setup on
    // the same JS turn, but this closes the boundary for custom AbortSignal shims.
    if (options.signal?.aborted) requestStop("abort");
  });
}

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (error) {
      if (isNoSuchProcessError(error)) return;
    }
  }
  try {
    child.kill(signal);
  } catch {
    // The hard-settle timer still guarantees that the caller is released even
    // when the OS refuses or races a process signal.
  }
}

function processGroupExists(child: ChildProcess): boolean {
  if (child.pid === undefined || process.platform === "win32") return !child.killed;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    return !isNoSuchProcessError(error);
  }
}

async function descendantProcessIds(rootPids: readonly number[]): Promise<number[]> {
  if (process.platform === "win32" || rootPids.length === 0) return [];
  let output = "";
  try {
    output = await new Promise<string>((resolve, reject) => {
      const processList = spawn("ps", ["-axo", "pid=,ppid="], { stdio: ["ignore", "pipe", "ignore"] });
      let result = "";
      let finished = false;
      const finish = (error?: Error): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(result);
      };
      const timer = setTimeout(() => {
        try {
          processList.kill("SIGKILL");
        } catch {
          // The rejection below still bounds cancellation if ps cannot be killed.
        }
        finish(new Error("Timed out while inspecting the process tree."));
      }, 250);
      processList.stdout?.on("data", (chunk: Buffer) => {
        if (result.length < 4 * 1024 * 1024) result += chunk.toString("utf8");
      });
      processList.once("error", (error) => finish(error));
      processList.once("close", (code) => {
        if (code === 0) finish();
        else finish(new Error(`ps exited with ${String(code)}`));
      });
    });
  } catch {
    return [];
  }

  const children = new Map<number, number[]>();
  for (const line of output.split(/\r?\n/u)) {
    const match = line.trim().match(/^(\d+)\s+(\d+)$/u);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(parentPid)) continue;
    const siblings = children.get(parentPid) ?? [];
    siblings.push(pid);
    children.set(parentPid, siblings);
  }

  const roots = new Set(rootPids);
  const descendants = new Set<number>();
  const pending = [...roots];
  while (pending.length) {
    const parentPid = pending.pop();
    if (parentPid === undefined) continue;
    for (const pid of children.get(parentPid) ?? []) {
      if (roots.has(pid) || descendants.has(pid)) continue;
      descendants.add(pid);
      pending.push(pid);
    }
  }
  return [...descendants];
}

function signalTrackedProcesses(pids: ReadonlySet<number>, signal: NodeJS.Signals): void {
  for (const pid of [...pids].reverse()) {
    try {
      process.kill(pid, signal);
    } catch (error) {
      if (!isNoSuchProcessError(error)) {
        // The bounded settle path still releases the caller if signalling is denied.
      }
    }
  }
}

function trackedProcessesExist(pids: ReadonlySet<number>): boolean {
  for (const pid of pids) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (!isNoSuchProcessError(error)) return true;
    }
  }
  return false;
}

function isNoSuchProcessError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ESRCH";
}

function abortReason(signal: AbortSignal | undefined): unknown {
  if (signal?.reason !== undefined) return signal.reason;
  return new DOMException("The operation was aborted.", "AbortError");
}

export function appendCapped(current: string, chunk: string): string {
  return appendCappedToLimit(current, chunk, maxOutputBytes);
}

function appendCappedToLimit(current: string, chunk: string, limitBytes: number): string {
  const next = `${current}${chunk}`;
  const byteLength = Buffer.byteLength(next, "utf8");
  if (byteLength <= limitBytes) return next;
  // 上限按字节计，截断也必须按字节来：起点落在多字节字符中间时前进到下一个字符边界，
  // 避免在输出开头留下半个 UTF-8 序列。
  const buffer = Buffer.from(next, "utf8");
  let start = byteLength - limitBytes;
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start += 1;
  return buffer.subarray(start).toString("utf8");
}
