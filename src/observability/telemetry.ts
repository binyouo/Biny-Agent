import { constants, promises as fs } from "node:fs";
import path from "node:path";
import type { AgentConfig } from "../config/schema.js";
import { agentDir } from "../session/store.js";
import { redactSecrets } from "../utils/secrets.js";
import type { AgentUsage, ModelRequestMetrics } from "../agent/core/types.js";

export type NativeTelemetryEvent =
  | { type: "start"; provider: string; modelId: string; input?: unknown }
  | { type: "step"; provider: string; modelId: string; step: number; finishReason?: string; usage?: AgentUsage; output?: unknown }
  | { type: "end"; provider: string; modelId: string; steps: number; usage?: AgentUsage; output?: unknown }
  | { type: "error"; provider: string; modelId: string; step: number; error: unknown }
  | { type: "request"; provider: string; modelId: string; metrics: ModelRequestMetrics };

export async function recordNativeTelemetry(
  config: AgentConfig,
  workspaceRoot: string,
  event: NativeTelemetryEvent
): Promise<void> {
  if (!config.telemetry.enabled) return;
  const common = { type: event.type, provider: event.provider, modelId: event.modelId, time: new Date().toISOString() };
  const payload = event.type === "start"
    ? { ...common, input: config.telemetry.recordInputs ? safePayload(event.input) : undefined }
    : event.type === "step"
      ? {
        ...common,
        step: event.step,
        finishReason: event.finishReason,
        usage: sanitizeUsage(event.usage),
        output: config.telemetry.recordOutputs ? safePayload(event.output) : undefined
      }
      : event.type === "end"
        ? {
          ...common,
          steps: event.steps,
          usage: sanitizeUsage(event.usage),
          output: config.telemetry.recordOutputs ? safePayload(event.output) : undefined
        }
        : event.type === "request"
          ? { ...common, ...sanitizeRequestMetrics(event.metrics) }
          : { ...common, step: event.step, error: safePayload(event.error) };
  await appendSecureTelemetry(
    path.join(agentDir(workspaceRoot), "telemetry.jsonl"),
    `${JSON.stringify(payload)}\n`
  ).catch(() => undefined);
}

async function appendSecureTelemetry(requestedPath: string, line: string): Promise<void> {
  const requestedDirectory = path.dirname(path.resolve(requestedPath));
  const directoryStat = await fs.lstat(requestedDirectory);
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) throw new Error("Telemetry directory must be a real directory.");
  const directory = await fs.realpath(requestedDirectory);
  const filePath = path.join(directory, path.basename(requestedPath));
  let existing;
  try {
    existing = await fs.lstat(filePath);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) {
    throw new Error("Telemetry file must be a single-link regular file.");
  }

  const handle = await fs.open(
    filePath,
    constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | noFollowFlag(),
    0o600
  );
  try {
    const descriptorStat = await handle.stat();
    const pathStat = await fs.lstat(filePath);
    if (
      !descriptorStat.isFile()
      || descriptorStat.nlink !== 1
      || pathStat.isSymbolicLink()
      || !pathStat.isFile()
      || pathStat.nlink !== 1
      || pathStat.dev !== descriptorStat.dev
      || pathStat.ino !== descriptorStat.ino
      || await fs.realpath(requestedDirectory) !== directory
    ) {
      throw new Error("Telemetry storage changed during append.");
    }
    await handle.chmod(0o600);
    await handle.writeFile(line, "utf8");
  } finally {
    await handle.close();
  }
}

function sanitizeUsage(value: AgentUsage | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  return {
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    totalTokens: value.totalTokens,
    cacheReadTokens: value.cacheReadTokens,
    cacheWriteTokens: value.cacheWriteTokens,
    cacheMissTokens: value.cacheMissTokens,
    reasoningTokens: value.reasoningTokens
  };
}

function sanitizeRequestMetrics(metrics: ModelRequestMetrics): Record<string, unknown> {
  return {
    requestId: metrics.requestId,
    startedAt: metrics.startedAt,
    durationMs: metrics.durationMs,
    timeToFirstEventMs: metrics.timeToFirstEventMs,
    timeToFirstOutputMs: metrics.timeToFirstOutputMs,
    status: metrics.status,
    finishReason: metrics.finishReason,
    usage: sanitizeUsage(metrics.usage),
    error: metrics.error === undefined ? undefined : redactSecrets(metrics.error),
    errorCode: metrics.errorCode,
    errorPhase: metrics.errorPhase,
    eventCount: metrics.eventCount,
    promptShapeDurationMs: metrics.promptShapeDurationMs,
    promptShapeStatus: metrics.promptShapeStatus,
    promptShapeBudgetExceeded: metrics.promptShapeBudgetExceeded,
    requestContext: metrics.requestContext === undefined
      ? undefined
      : {
        sessionId: metrics.requestContext.sessionId,
        runId: metrics.requestContext.runId,
        turnId: metrics.requestContext.turnId,
        step: metrics.requestContext.step,
        operation: metrics.requestContext.operation,
        relatedToolCallIds: metrics.requestContext.relatedToolCallIds === undefined
          ? undefined
          : [...metrics.requestContext.relatedToolCallIds]
      },
    attempts: metrics.attempts.map((attempt) => ({
      attempt: attempt.attempt,
      durationMs: attempt.durationMs,
      status: attempt.status,
      error: attempt.error === undefined ? undefined : redactSecrets(attempt.error),
      willRetry: attempt.willRetry,
      retryDelayMs: attempt.retryDelayMs
    }))
  };
}

function safePayload(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  try {
    return redactSecrets(JSON.stringify(value)).slice(0, 8_000);
  } catch {
    return "[unserializable]";
  }
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
