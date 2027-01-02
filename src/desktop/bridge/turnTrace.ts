import { finishReasonTone, type FinishReasonTone } from "../../presentation/chatModel.js";
import { executionToolLabel, type TimelineTurn } from "../../presentation/sessionTimeline.js";

export interface BridgeTrace {
  model: string;
  status: string;
  reason: string;
  tone: FinishReasonTone;
  source: "turn" | "step" | "unrecorded";
  totals: string;
  error?: string;
  steps: { tool: boolean; reason: string; tone: FinishReasonTone; usage: string; calls: string[]; preview?: string; error?: string }[];
}

const tokens = (value?: number): string => value === undefined ? "—" : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
const seconds = (value?: number): string => value === undefined ? "—" : `${(value / 1000).toFixed(1)}s`;

export function turnTrace(turn: TimelineTurn): BridgeTrace {
  const requests = turn.modelRequests ?? [];
  const last = requests.at(-1);
  // 按 run 汇总执行区间，跨运行的暂停不算在内。
  const windows = new Map<string, { start: number; end: number }>();
  for (const request of requests) {
    const start = Date.parse(request.startedAt);
    if (!Number.isFinite(start)) continue;
    const key = request.requestContext?.runId ?? request.requestId;
    const previous = windows.get(key);
    windows.set(key, { start: Math.min(previous?.start ?? start, start), end: Math.max(previous?.end ?? start, start + request.durationMs) });
  }
  const duration = windows.size ? [...windows.values()].reduce((sum, item) => sum + item.end - item.start, 0) : undefined;
  const counts = requests.map(({ usage }) => usage?.totalTokens ?? (usage?.inputTokens !== undefined && usage.outputTokens !== undefined ? usage.inputTokens + usage.outputTokens : undefined));
  const total = counts.length && counts.every((value) => value !== undefined) ? counts.reduce<number>((sum, value) => sum + (value ?? 0), 0) : undefined;
  const reason = turn.finishReason ?? last?.finishReason;
  return {
    model: last ? `${last.provider}/${last.modelId}` : turn.model?.label ?? "—", status: turn.status, reason: reason ?? "未记录", tone: finishReasonTone(reason ?? ""),
    source: turn.finishReason ? "turn" : last?.finishReason ? "step" : "unrecorded", error: turn.error,
    totals: `${requests.length ? `${String(requests.length)} 步` : "步数未记录"} · ${seconds(duration)} · ${tokens(total)} tok · ctx ${tokens(last?.usage?.inputTokens)}`,
    steps: requests.map((request) => {
      const calls = request.output?.toolCalls ?? [];
      const finish = request.finishReason ?? (request.error ? "error" : undefined);
      return {
        tool: calls.length > 0 || request.finishReason === "tool-calls", reason: finish ?? "未记录", tone: finishReasonTone(finish ?? ""),
        usage: `in ${tokens(request.usage?.inputTokens)} · out ${tokens(request.usage?.outputTokens)} · ${seconds(request.durationMs)}`,
        calls: calls.map((call) => executionToolLabel(call.name)), preview: request.output?.textPreview || undefined, error: request.error
      };
    })
  };
}
