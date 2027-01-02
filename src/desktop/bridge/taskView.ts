import type { TaskInspection, TaskInspectionOptions, WorkerActivity } from "../../runtime/TaskCommunication.js";
import type { TimelineTool, TimelineTurn } from "../../presentation/sessionTimeline.js";
import { subagentFailurePresentation, subagentStatusLabel } from "../../presentation/subagentPresentation.js";
import { createSubagentTimelineProjector } from "../../presentation/subagentTimeline.js";
import { subagentRows, taskTitle, type BridgeRow } from "./timelineRows.js";

export interface BridgeTaskView {
  title: string;
  name?: string;
  running: boolean;
  status: string;
  statusLabel: string;
  model?: { provider: string; id: string };
  attemptId?: string;
  attempts: { id: string; label: string }[];
  failure?: string;
  rows: BridgeRow[];
  empty?: string;
  messages: { id: string; label: string; text: string }[];
}

const activeStatuses = new Set(["created", "queued", "running", "verifying", "needs_approval", "blocked", "delegated", "waiting"]);
const stoppedLabels: Record<string, string> = { step_limit: "步数用尽", permission_denied: "权限受阻", approval_required: "待父代理处理授权", inactivity_timeout: "无响应" };
const pageSize = 100;

/** 一个子代理的执行记录。每次查询只读新增部分，界面拿到的是完整画面。 */
export class BridgeTaskTranscript {
  private readonly projector = createSubagentTimelineProjector();
  private activity: WorkerActivity[] = [];
  private readonly seen = new Set<string>();
  private cursor = 0;
  private attemptId: string | undefined;
  private projected: TimelineTurn[] = [];

  constructor(
    readonly taskRunId: string, private readonly selectedAttempt: string | undefined,
    private readonly inspect: (taskRunId: string, options: TaskInspectionOptions) => Promise<TaskInspection>
  ) {}

  get turns(): readonly TimelineTurn[] {
    return this.projected;
  }

  async read(tool: TimelineTool | undefined, fallbackName: string, sessionId: string, summary = false): Promise<BridgeTaskView> {
    // 折叠只刷新标题和状态，不推进正文游标，也不替换其他卡片正在使用的工具记录。
    let inspection = summary
      ? await this.inspect(this.taskRunId, { attemptId: this.selectedAttempt, summary: true, afterSequence: 0, limit: pageSize })
      : await this.page();
    while (!summary && inspection.hasMore) {
      const { cursor } = this;
      inspection = await this.page();
      if (inspection.hasMore && this.cursor <= cursor) throw new Error("执行记录游标未前进，请重试读取。");
    }
    const result = tool?.result as { output?: string; error?: string; attemptId?: unknown } | string | undefined;
    const details = typeof result === "object" ? result : undefined;
    const recorded = typeof result === "string" ? result : details?.output;
    const matches = typeof details?.attemptId === "string" && details.attemptId ? details.attemptId === inspection.attemptId : inspection.attempts.length <= 1;
    if (!summary) this.projected = this.projector.update(inspection, this.activity, matches ? recorded : undefined);
    const status = inspection.attempts.find((attempt) => attempt.attemptId === inspection.attemptId)?.status ?? inspection.status;
    const running = activeStatuses.has(status);
    const rows = summary ? [] : subagentRows(this.taskRunId, this.projected.flatMap((turn) => turn.steps).filter((step) => step.kind !== "user"), running, sessionId);
    const stopped = inspection.stopReason && stoppedLabels[inspection.stopReason];
    return {
      ...taskTitle(inspection.name ?? fallbackName, inspection.description ?? (tool?.args as { description?: unknown } | undefined)?.description), running, rows,
      status, statusLabel: status === "completed" ? "已完成" : stopped ? `已停止 · ${stopped}` : subagentStatusLabel(status),
      model: inspection.attemptId === this.attemptId ? this.activity.findLast((entry) => entry.model)?.model : undefined, attemptId: inspection.attemptId,
      attempts: inspection.attempts.map((attempt, index) => ({ id: attempt.attemptId, label: `第 ${String(index + 1)} 次 · ${subagentStatusLabel(attempt.status)}` })),
      failure: subagentFailurePresentation(inspection.reason ?? (matches ? tool?.error ?? details?.error : undefined)).reason,
      empty: rows.length ? undefined : running ? "等待子代理输出…" : "没有执行正文。",
      messages: inspection.messages.map((message) => ({
        id: message.id, text: message.content,
        label: `${message.direction === "parent" ? "父代理 → 子代理" : "子代理 → 父代理"} · ${message.delivered ? "已接收" : "已持久化"}`
      }))
    };
  }

  private async page(): Promise<TaskInspection> {
    const next = await this.inspect(this.taskRunId, { attemptId: this.selectedAttempt, afterSequence: this.cursor, limit: pageSize, summary: false });
    if (this.attemptId !== undefined && this.attemptId !== next.attemptId) {
      // 换了一次执行：丢掉旧记录，从头读新的这次。
      this.attemptId = next.attemptId;
      const stale = this.cursor > 0;
      this.activity = [];
      this.seen.clear();
      this.cursor = 0;
      if (stale) return await this.page();
    }
    this.attemptId = next.attemptId;
    const additions = next.activity.filter((entry) => !this.seen.has(entry.id) && this.seen.add(entry.id));
    if (additions.length) this.activity = [...this.activity, ...additions];
    this.cursor = next.cursor;
    return next;
  }
}
