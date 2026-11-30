import { existsSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { DiagnosticsConfig } from "../config/schema.js";
import { runShellCommand } from "./shell/runCommand.js";

export interface DiagnosticsOutcome {
  command: string;
  exitCode: number;
  output: string;
  truncated: boolean;
  timedOut: boolean;
}

interface PendingRun {
  promise: Promise<DiagnosticsOutcome>;
  queued: boolean;
}

export class DiagnosticsRunner {
  private readonly running = new Map<string, PendingRun>();

  constructor(private readonly workspaceRoot: string, private readonly config: DiagnosticsConfig) {}

  resolveCommand(filePath: string): { command: string; timeoutMs: number } | undefined {
    if (!this.config.enabled) return undefined;
    const extension = path.extname(filePath).toLowerCase();
    if (!extension) return undefined;
    const configured = this.config.commands.find((entry) => entry.extensions.some((value) => value.toLowerCase() === extension));
    if (configured) return { command: configured.command, timeoutMs: configured.timeoutMs };
    return this.config.autoDetect ? this.autoDetected(extension) : undefined;
  }

  async run(filePath: string, signal?: AbortSignal): Promise<DiagnosticsOutcome | undefined> {
    const resolved = this.resolveCommand(filePath);
    if (!resolved) return undefined;
    return await this.singleFlight(resolved.command, resolved.timeoutMs, signal);
  }

  private async singleFlight(command: string, timeoutMs: number, signal?: AbortSignal): Promise<DiagnosticsOutcome> {
    const active = this.running.get(command);
    if (active?.queued) return await active.promise;

    const pending: PendingRun = { queued: true, promise: Promise.resolve() as unknown as Promise<DiagnosticsOutcome> };
    pending.promise = (async () => {
      if (active) await active.promise.catch(() => undefined);
      pending.queued = false;
      try {
        return await this.execute(command, timeoutMs, signal);
      } finally {
        if (this.running.get(command) === pending) this.running.delete(command);
      }
    })();
    this.running.set(command, pending);
    return await pending.promise;
  }

  private async execute(command: string, timeoutMs: number, signal?: AbortSignal): Promise<DiagnosticsOutcome> {
    const result = await runShellCommand(this.workspaceRoot, command, { timeoutMs, signal });
    const merged = [result.stdout, result.stderr].filter((part) => part.trim()).join("\n").trim();
    const limit = this.config.maxOutputBytes;
    const localClipped = Buffer.byteLength(merged, "utf8") > limit;
    const truncated = localClipped || result.stdoutTruncated === true || result.stderrTruncated === true;
    const output = localClipped ? new StringDecoder("utf8").write(Buffer.from(merged, "utf8").subarray(0, limit)) : merged;
    return {
      command,
      exitCode: result.exitCode,
      output: truncated ? `${output}\n[diagnostics output truncated]` : output,
      truncated,
      timedOut: result.status === "timed_out"
    };
  }

  private autoDetected(extension: string): { command: string; timeoutMs: number } | undefined {
    if (![".ts", ".tsx", ".mts", ".cts"].includes(extension)) return undefined;
    if (!existsSync(path.join(this.workspaceRoot, "tsconfig.json"))) return undefined;
    const binary = path.join(this.workspaceRoot, "node_modules", ".bin", "tsc");
    if (!existsSync(binary)) return undefined;
    const quotedBinary = process.platform === "win32"
      ? `"${binary}"`
      : `'${binary.replace(/'/gu, "'\\''")}'`;
    return { command: `${quotedBinary} --noEmit`, timeoutMs: this.config.autoDetectTimeoutMs };
  }
}

export function formatDiagnostics(outcome: DiagnosticsOutcome): Record<string, unknown> {
  if (outcome.timedOut) {
    return { command: outcome.command, status: "timed_out", hint: "The project check did not finish in time; run it yourself if the change is risky." };
  }
  if (outcome.exitCode === 0) return { command: outcome.command, status: "clean" };
  return {
    command: outcome.command,
    status: "failed",
    exitCode: outcome.exitCode,
    output: outcome.output,
    truncated: outcome.truncated
  };
}
