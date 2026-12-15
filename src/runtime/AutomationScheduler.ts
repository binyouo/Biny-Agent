import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pendingPermission } from "./agentEvents.js";
import { nextCron, nextCronOccurrence } from "./AutomationCron.js";
import type { RuntimeEventAuthority } from "./RuntimeAuthority.js";
import type { AgentRunOutcome, InteractiveRuntimeHandle, SubmittedAgentRun } from "./InteractiveAgentRuntime.js";
import { redactSecrets } from "../utils/secrets.js";

export type AutomationTriggerType = "heartbeat" | "cron" | "interval" | "once";
export type AutomationStatus = "active" | "paused" | "completed" | "failed" | "expired";

export interface AutomationSchedule {
  cron?: string;
  timezone?: string;
  intervalMs?: number;
  at?: string;
  jitterMs?: number;
}

export interface AutomationExecutionTemplate {
  prompt: string;
  sessionId?: string;
}

export interface AutomationRecord {
  automationId: string;
  workspaceId: string;
  name: string;
  triggerType: AutomationTriggerType;
  schedule: AutomationSchedule;
  executionTemplate: AutomationExecutionTemplate;
  status: AutomationStatus;
  nextFireAt?: string;
  lastFireAt?: string;
  fireCount: number;
  consecutiveFailures: number;
  maxFires?: number;
  expiresAt?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationPendingFire {
  fireId: string;
  automationId: string;
  scheduledAt: string;
  retryAt?: string;
  claimToken?: string;
  claimedAt?: string;
  status: "pending" | "running" | "completed" | "failed" | "deferred" | "needs_approval";
  runId?: string;
  error?: string;
  createdAt: string;
}

export interface AutomationCreateInput {
  automationId?: string;
  name: string;
  triggerType: AutomationTriggerType;
  schedule: AutomationSchedule;
  executionTemplate: AutomationExecutionTemplate;
  maxFires?: number;
  expiresAt?: string;
}

export class AutomationTargetBusyError extends Error {
  readonly code = "automation_target_busy";

  constructor(readonly sessionId: string) {
    super(`Automation target session ${sessionId} is busy.`);
    this.name = "AutomationTargetBusyError";
  }
}

class AutomationClaimRejectedError extends Error {}
class AutomationCreationExpiredError extends Error {}
export const approvalTimeoutMessage = "授权请求 24 小时没有处理，已取消。";
const isolatedAutomationRunTimeoutMs = 8 * 60_000;

interface AutomationRow {
  automation_id: unknown;
  workspace_id: unknown;
  name: unknown;
  trigger_type: unknown;
  schedule_json: unknown;
  execution_template_json: unknown;
  status: unknown;
  next_fire_at: unknown;
  last_fire_at: unknown;
  fire_count: unknown;
  consecutive_failures: unknown;
  max_fires: unknown;
  expires_at: unknown;
  revision: unknown;
  created_at: unknown;
  updated_at: unknown;
}

interface PendingRow {
  fire_id: unknown;
  automation_id: unknown;
  scheduled_at: unknown;
  retry_at: unknown;
  claim_token: unknown;
  claimed_at: unknown;
  status: unknown;
  run_id: unknown;
  error: unknown;
  created_at: unknown;
}

export class AutomationStore {
  private closed = false;

  private constructor(
    private readonly database: DatabaseSync,
    private readonly authority: RuntimeEventAuthority
  ) {
    database.function("automation_time_ms", { deterministic: true }, (value) => {
      const time = typeof value === "string" ? Date.parse(value) : NaN;
      return Number.isFinite(time) ? time : null;
    });
  }

  static async open(persistenceRoot: string, authority: RuntimeEventAuthority): Promise<AutomationStore> {
    void persistenceRoot;
    return new AutomationStore(authority.databaseHandle(), authority);
  }

  create(input: AutomationCreateInput): AutomationRecord {
    this.assertOpen();
    const normalized = normalizeAutomationInput(input);
    const automationId = normalized.automationId ?? randomUUID();
    const existing = this.get(automationId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const nextFireAt = initialFireAt(normalized.triggerType, normalized.schedule, now);
    return this.authority.runEventTransaction({
      eventId: "automation:" + automationId + ":created",
      sessionId: normalized.executionTemplate.sessionId ?? "automation:" + automationId,
      invocationId: automationId,
      runId: "automation:" + automationId,
      turnId: "automation:" + automationId,
      eventType: "automation.created",
      payload: normalized,
      createdAt: now
    }, () => {
      this.database.prepare(
        "INSERT INTO automations (automation_id, workspace_id, name, trigger_type, schedule_json, execution_template_json, status, next_fire_at, fire_count, consecutive_failures, max_fires, expires_at, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 0, 0, ?, ?, 0, ?, ?)"
      ).run(
        automationId,
        this.authority.workspaceId,
        normalized.name,
        normalized.triggerType,
        JSON.stringify(normalized.schedule),
        JSON.stringify(normalized.executionTemplate),
        nextFireAt ?? null,
        normalized.maxFires ?? null,
        normalized.expiresAt ?? null,
        now,
        now
      );
      return this.require(automationId);
    });
  }

  get(automationId: string): AutomationRecord | undefined {
    this.assertOpen();
    const row = this.database.prepare(
      "SELECT automation_id, workspace_id, name, trigger_type, schedule_json, execution_template_json, status, next_fire_at, last_fire_at, fire_count, consecutive_failures, max_fires, expires_at, revision, created_at, updated_at FROM automations WHERE automation_id = ? AND workspace_id = ?"
    ).get(automationId, this.authority.workspaceId) as unknown as AutomationRow | undefined;
    return row ? toAutomation(row) : undefined;
  }

  list(): AutomationRecord[] {
    this.assertOpen();
    const rows = this.database.prepare(
      "SELECT automation_id, workspace_id, name, trigger_type, schedule_json, execution_template_json, status, next_fire_at, last_fire_at, fire_count, consecutive_failures, max_fires, expires_at, revision, created_at, updated_at FROM automations WHERE workspace_id = ? ORDER BY created_at ASC"
    ).all(this.authority.workspaceId) as unknown as AutomationRow[];
    return rows.map(toAutomation);
  }

  pause(automationId: string): AutomationRecord {
    return this.updateStatus(automationId, "paused");
  }

  resume(automationId: string): AutomationRecord {
    const automation = this.require(automationId);
    const now = new Date().toISOString();
    let next = automation.nextFireAt;
    if (next === undefined && automation.triggerType !== "once") {
      if (automation.triggerType === "cron") {
        const latest = this.database.prepare(
          "SELECT MAX(automation_time_ms(scheduled_at)) AS scheduled_ms, MAX(automation_time_ms(created_at)) AS created_ms FROM automation_pending_fires WHERE automation_id = ?"
        ).get(automationId) as { scheduled_ms: number | null; created_ms: number | null };
        const after = new Date(Math.max(Date.parse(now), latest.scheduled_ms ?? -Infinity, latest.created_ms ?? -Infinity));
        next = nextCronOccurrence(automation.schedule.cron ?? "* * * * *", after, automation.schedule.timezone)?.toISOString();
      } else {
        next = initialFireAt(automation.triggerType, automation.schedule, now);
      }
    }
    if (automation.status === "active") return automation;
    return this.withAutomationEvent(automation, "automation.status", { status: "active" }, now, () => {
      this.database.prepare("UPDATE automations SET status = 'active', next_fire_at = ?, consecutive_failures = 0, revision = revision + 1, updated_at = ? WHERE automation_id = ?").run(next ?? null, now, automationId);
      return this.require(automationId);
    });
  }

  /**
   * 修改名称、触发方式、计划与执行模板；身份、运行记录和启停状态保留。
   * 按旧计划排好但尚未认领的触发作废，下一次时间按新计划重算；暂停中的周期任务留到恢复时再算。
   */
  update(automationId: string, input: Omit<AutomationCreateInput, "automationId">): AutomationRecord {
    this.assertOpen();
    const automation = this.require(automationId);
    const normalized = normalizeAutomationInput({
      ...input, automationId, maxFires: input.maxFires ?? automation.maxFires, expiresAt: input.expiresAt ?? automation.expiresAt
    });
    const now = new Date().toISOString();
    const rescheduled = !sameSchedule(automation, normalized);
    let next = automation.nextFireAt;
    if (rescheduled) {
      const computed = initialFireAt(normalized.triggerType, normalized.schedule, now);
      next = automation.status === "active" || normalized.triggerType === "once" ? computed : undefined;
    }
    const { automationId: _id, ...payload } = normalized;
    return this.withAutomationEvent(automation, "automation.updated", payload, now, () => {
      this.database.prepare(
        "UPDATE automations SET name = ?, trigger_type = ?, schedule_json = ?, execution_template_json = ?, next_fire_at = ?, max_fires = ?, expires_at = ?, consecutive_failures = 0, revision = revision + 1, updated_at = ? WHERE automation_id = ? AND workspace_id = ?"
      ).run(
        normalized.name,
        normalized.triggerType,
        JSON.stringify(normalized.schedule),
        JSON.stringify(normalized.executionTemplate),
        next ?? null,
        normalized.maxFires ?? null,
        normalized.expiresAt ?? null,
        now,
        automationId,
        this.authority.workspaceId
      );
      if (rescheduled) {
        this.database.prepare("DELETE FROM automation_pending_fires WHERE automation_id = ? AND status IN ('pending', 'deferred') AND claim_token IS NULL AND run_id IS NULL").run(automationId);
      }
      return this.require(automationId);
    });
  }

  delete(automationId: string): void {
    const automation = this.require(automationId);
    const now = new Date().toISOString();
    this.withAutomationEvent(automation, "automation.deleted", { automationId }, now, () => {
      this.database.prepare("DELETE FROM automations WHERE automation_id = ? AND workspace_id = ?").run(automationId, this.authority.workspaceId);
    });
  }

  forceFire(automationId: string, requestedAt?: string): AutomationPendingFire {
    const automation = this.require(automationId);
    const now = new Date().toISOString();
    let scheduledAt = requestedAt ?? now;
    if (!Number.isFinite(Date.parse(scheduledAt))) throw new Error("Automation fire scheduledAt must be a valid timestamp.");
    const expiry = automation.expiresAt === undefined ? undefined : Date.parse(automation.expiresAt);
    if (expiry !== undefined && !Number.isFinite(expiry)) throw new Error(`Automation ${automationId} has invalid expiresAt.`);
    if (automation.status === "expired" || (expiry !== undefined && expiry <= Date.parse(now))) {
      throw new Error(`Automation ${automationId} has expired.`);
    }
    if (automation.maxFires !== undefined && automation.fireCount >= automation.maxFires) {
      throw new Error(`Automation ${automationId} reached its maximum fire count.`);
    }
    if (requestedAt === undefined) {
      // (automation_id, scheduled_at) 是触发唯一键。手动执行撞到同毫秒的计划或记录时，
      // 向前找最近的空位，避免占用计划或推迟执行；created_at 仍记录真实入队时间。
      const existing = this.database.prepare("SELECT 1 FROM automation_pending_fires WHERE automation_id = ? AND scheduled_at = ?");
      while (scheduledAt === automation.nextFireAt || existing.get(automationId, scheduledAt)) {
        scheduledAt = new Date(Date.parse(scheduledAt) - 1).toISOString();
      }
    }
    const fireId = randomUUID();
    this.withAutomationEvent(automation, "automation.fire.pending", { fireId, scheduledAt }, now, () => {
      const admittedAt = new Date().toISOString();
      if (expiry !== undefined && expiry <= Date.parse(admittedAt)) throw new Error(`Automation ${automationId} has expired.`);
      this.database.prepare("INSERT INTO automation_pending_fires (fire_id, automation_id, scheduled_at, status, created_at) VALUES (?, ?, ?, 'pending', ?)").run(fireId, automation.automationId, scheduledAt, admittedAt);
    });
    return this.requireFire(fireId);
  }

  claimDue(now = new Date(), limit = 32, knownFireIds: ReadonlySet<string> = new Set()): AutomationPendingFire[] {
    this.assertOpen();
    const nowMs = now.getTime();
    if (!Number.isFinite(nowMs)) throw new Error("Automation discovery now must be a valid timestamp.");
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Automation discovery limit must be a positive integer.");
    const invalid = this.database.prepare(`
      SELECT automation_id, 'nextFireAt' AS field FROM automations
      WHERE workspace_id = ? AND status = 'active' AND next_fire_at IS NOT NULL
        AND automation_time_ms(next_fire_at) IS NULL
      UNION ALL
      SELECT automation_id, 'fire scheduledAt' AS field FROM automations
      WHERE workspace_id = ? AND status IN ('active', 'expired') AND EXISTS (
        SELECT 1 FROM automation_pending_fires
        WHERE automation_id = automations.automation_id AND status IN ('pending', 'deferred')
          AND automation_time_ms(scheduled_at) IS NULL
      )
      UNION ALL
      SELECT automation_id, 'fire retryAt' AS field FROM automations
      WHERE workspace_id = ? AND status IN ('active', 'expired') AND EXISTS (
        SELECT 1 FROM automation_pending_fires
        WHERE automation_id = automations.automation_id AND status = 'deferred'
          AND retry_at IS NOT NULL AND automation_time_ms(retry_at) IS NULL
      )
    `).all(this.authority.workspaceId, this.authority.workspaceId, this.authority.workspaceId) as Array<{ automation_id: string; field: string }>;
    for (const automation of invalid) {
      this.updateStatus(automation.automation_id, "paused", `Invalid automation ${automation.field} timestamp.`);
    }
    const expiring = this.database.prepare(
      "SELECT automation_id, expires_at FROM automations WHERE workspace_id = ? AND status = 'active' AND expires_at IS NOT NULL"
    ).all(this.authority.workspaceId) as Array<{ automation_id: string; expires_at: string }>;
    for (const automation of expiring) {
      const expiry = Date.parse(automation.expires_at);
      if (!Number.isFinite(expiry)) this.updateStatus(automation.automation_id, "paused", "Invalid automation expiresAt timestamp.");
      else if (expiry <= Math.max(nowMs, Date.now())) this.updateStatus(automation.automation_id, "expired");
    }
    const fires: AutomationPendingFire[] = [];
    let newFireCount = 0;
    const scanLimit = Math.min(Number.MAX_SAFE_INTEGER, limit + knownFireIds.size);
    const recoverable = this.database.prepare(
      `SELECT fire_id, automation_id, scheduled_at, retry_at, claim_token, claimed_at, status, run_id, error, created_at
       FROM automation_pending_fires
       WHERE status IN ('pending', 'deferred')
         AND automation_time_ms(CASE WHEN status = 'deferred' THEN COALESCE(retry_at, scheduled_at) ELSE scheduled_at END) <= ?
         AND EXISTS (
           SELECT 1 FROM automations
           WHERE automation_id = automation_pending_fires.automation_id
             AND workspace_id = ?
             AND status IN ('active', 'expired')
             AND (max_fires IS NULL OR fire_count < max_fires)
         )
       ORDER BY automation_time_ms(CASE WHEN status = 'deferred' THEN COALESCE(retry_at, scheduled_at) ELSE scheduled_at END) ASC, fire_id ASC LIMIT ?`
    ).all(nowMs, this.authority.workspaceId, scanLimit) as unknown as PendingRow[];
    for (const row of recoverable) {
      const fireId = stringValue(row.fire_id);
      const known = knownFireIds.has(fireId);
      if (!known && newFireCount >= limit) continue;
      const automation = this.require(stringValue(row.automation_id));
      if (!canClaimFire(automation, toFire(row))) continue;
      const status = pendingStatus(row.status);
      if (status === "deferred") {
        const createdAt = new Date().toISOString();
        this.withAutomationEvent(automation, "automation.fire.requeued", { fireId, scheduledAt: row.scheduled_at }, createdAt, () => {
          this.database.prepare("UPDATE automation_pending_fires SET status = 'pending', retry_at = NULL, claim_token = NULL, claimed_at = NULL, error = NULL WHERE fire_id = ? AND status = 'deferred'").run(fireId);
        });
      }
      const recovered = this.database.prepare("SELECT fire_id, automation_id, scheduled_at, retry_at, claim_token, claimed_at, status, run_id, error, created_at FROM automation_pending_fires WHERE fire_id = ? AND status = 'pending'").get(fireId) as unknown as PendingRow | undefined;
      if (recovered) {
        fires.push(toFire(recovered));
        if (!known) newFireCount += 1;
      }
    }
    if (newFireCount >= limit) return fires;
    const candidates = this.database.prepare(
      "SELECT automation_id, next_fire_at FROM automations WHERE workspace_id = ? AND status = 'active' AND next_fire_at IS NOT NULL AND automation_time_ms(next_fire_at) <= ? ORDER BY automation_time_ms(next_fire_at) ASC, rowid ASC LIMIT ?"
    ).all(this.authority.workspaceId, nowMs, limit - newFireCount) as Array<Record<string, unknown>>;
    for (const candidate of candidates) {
      const automationId = stringValue(candidate.automation_id);
      const automation = this.require(automationId);
      if (automation.maxFires !== undefined && automation.fireCount >= automation.maxFires) {
        this.updateStatus(automationId, "completed");
        continue;
      }
      const scheduledAt = stringValue(candidate.next_fire_at);
      const fireId = randomUUID();
      const createdAt = new Date().toISOString();
      if (automation.expiresAt !== undefined && Date.parse(automation.expiresAt) <= Date.parse(createdAt)) {
        this.updateStatus(automationId, "expired");
        continue;
      }
      try {
        this.withAutomationEvent(automation, "automation.fire.pending", { fireId, scheduledAt }, createdAt, () => {
          const admittedAt = new Date().toISOString();
          if (automation.expiresAt !== undefined && Date.parse(automation.expiresAt) <= Date.parse(admittedAt)) {
            throw new AutomationCreationExpiredError();
          }
          this.database.prepare("INSERT OR IGNORE INTO automation_pending_fires (fire_id, automation_id, scheduled_at, status, created_at) VALUES (?, ?, ?, 'pending', ?)").run(fireId, automationId, scheduledAt, admittedAt);
          const scheduledNext = advanceFireAt(automation, new Date(scheduledAt));
          const next = scheduledNext !== undefined && Date.parse(scheduledNext) <= nowMs
            ? advanceFireAt(automation, new Date(nowMs))
            : scheduledNext;
          this.database.prepare("UPDATE automations SET next_fire_at = ?, revision = revision + 1, updated_at = ? WHERE automation_id = ?").run(next ?? null, admittedAt, automationId);
        });
      } catch (error) {
        if (error instanceof AutomationCreationExpiredError) {
          this.updateStatus(automationId, "expired");
          continue;
        }
        this.updateStatus(automationId, "paused", error instanceof Error ? error.message : String(error));
        continue;
      }
      const fire = this.database.prepare("SELECT fire_id, automation_id, scheduled_at, retry_at, claim_token, claimed_at, status, run_id, error, created_at FROM automation_pending_fires WHERE automation_id = ? AND scheduled_at = ?").get(automationId, scheduledAt) as unknown as PendingRow | undefined;
      if (fire) fires.push(toFire(fire));
    }
    return fires;
  }

  claimFire(fireId: string, claimToken = randomUUID()): AutomationPendingFire | undefined {
    this.assertOpen();
    const now = new Date().toISOString();
    // 内存队列可能仍持有改期或删除前排入的触发。
    const pending = this.getFire(fireId);
    if (!pending || (pending.status !== "pending" && pending.status !== "deferred")) return undefined;
    const automation = this.require(pending.automationId);
    if (!canClaimFire(automation, pending)) return undefined;
    try {
      this.withAutomationEvent(automation, "automation.fire.claimed", { fireId, claimToken }, now, () => {
        const result = this.database.prepare(`
          UPDATE automation_pending_fires
          SET status = 'running', claim_token = ?, claimed_at = ?
          WHERE fire_id = ?
            AND status IN ('pending', 'deferred')
            AND EXISTS (
              SELECT 1 FROM automations
              WHERE automation_id = automation_pending_fires.automation_id
                AND workspace_id = ?
                AND status IN ('active', 'expired')
                AND (max_fires IS NULL OR fire_count < max_fires)
            )
        `).run(claimToken, now, fireId, this.authority.workspaceId);
        if (result.changes === 0) throw new AutomationClaimRejectedError();
      });
    } catch (error) {
      if (error instanceof AutomationClaimRejectedError) return undefined;
      throw error;
    }
    return this.requireFire(fireId);
  }

  /** 只有持有领取凭据、且确认尚未提交的调度器能撤销准备中的旧计划。 */
  discardUnsubmittedFire(fireId: string, claimToken: string): void {
    this.assertOpen();
    this.database.prepare("DELETE FROM automation_pending_fires WHERE fire_id = ? AND status = 'running' AND claim_token = ? AND run_id IS NULL").run(fireId, claimToken);
  }

  completeFire(fireId: string, runId: string): AutomationPendingFire {
    const fire = this.requireFire(fireId);
    if (fire.status === "completed") return fire;
    if (fire.status !== "running") throw new Error(`Automation fire ${fireId} is not running.`);
    const automation = this.require(fire.automationId);
    const now = new Date().toISOString();
    return this.withAutomationEvent(automation, "automation.fire.completed", { fireId, runId }, now, () => {
      this.database.prepare("UPDATE automation_pending_fires SET status = 'completed', run_id = ? WHERE fire_id = ?").run(runId, fireId);
      this.database.prepare("UPDATE automations SET status = CASE WHEN max_fires IS NOT NULL AND fire_count + 1 >= max_fires THEN 'completed' ELSE status END, fire_count = fire_count + 1, consecutive_failures = 0, last_fire_at = ?, updated_at = ?, revision = revision + 1 WHERE automation_id = ?").run(now, now, automation.automationId);
      return this.requireFire(fireId);
    });
  }

  failFire(fireId: string, error: string, pauseAfter = 3): AutomationPendingFire {
    const fire = this.requireFire(fireId);
    if (fire.status === "failed") return fire;
    if (fire.status !== "running") throw new Error(`Automation fire ${fireId} is not running.`);
    const automation = this.require(fire.automationId);
    const now = new Date().toISOString();
    const failures = automation.consecutiveFailures + 1;
    const status = failures >= pauseAfter ? "failed" : "active";
    return this.withAutomationEvent(automation, "automation.fire.failed", { fireId, error, failures }, now, () => {
      this.database.prepare("UPDATE automation_pending_fires SET status = 'failed', error = ? WHERE fire_id = ?").run(error, fireId);
      this.database.prepare("UPDATE automations SET status = CASE WHEN status = 'active' THEN ? ELSE status END, consecutive_failures = ?, last_fire_at = ?, updated_at = ?, revision = revision + 1 WHERE automation_id = ?").run(status, failures, now, now, automation.automationId);
      return this.requireFire(fireId);
    });
  }

  deferFire(fireId: string, at: Date, error?: string): AutomationPendingFire {
    const fire = this.requireFire(fireId);
    if (fire.status === "deferred") return fire;
    if (fire.status !== "running") throw new Error(`Automation fire ${fireId} is not running.`);
    const automation = this.require(fire.automationId);
    const now = new Date().toISOString();
    return this.withAutomationEvent(automation, "automation.fire.deferred", { fireId, at: at.toISOString(), error }, now, () => {
      this.database.prepare("UPDATE automation_pending_fires SET status = 'deferred', retry_at = ?, claim_token = NULL, claimed_at = NULL, error = ? WHERE fire_id = ?").run(at.toISOString(), error ?? null, fireId);
      return this.requireFire(fireId);
    });
  }

  bindFireRun(fireId: string, runId: string): AutomationPendingFire {
    const fire = this.requireFire(fireId);
    if (fire.status !== "running") throw new Error(`Automation fire ${fireId} is not running.`);
    if (fire.runId === runId) return fire;
    const automation = this.require(fire.automationId);
    const now = new Date().toISOString();
    return this.withAutomationEvent(automation, "automation.fire.run_bound", { fireId, runId }, now, () => {
      this.database.prepare("UPDATE automation_pending_fires SET run_id = ? WHERE fire_id = ? AND status = 'running'").run(runId, fireId);
      return this.requireFire(fireId);
    });
  }

  recoverInFlight(): void {
    const rows = this.database.prepare("SELECT fire_id, automation_id, scheduled_at, retry_at, claim_token, claimed_at, status, run_id, error, created_at FROM automation_pending_fires WHERE status = 'running'").all() as unknown as PendingRow[];
    for (const row of rows) {
      const fireId = stringValue(row.fire_id);
      const runId = optionalString(row.run_id);
      const run = runId === undefined ? undefined : this.authority.getRun(runId);
      if (runId !== undefined && run?.terminalStatus === "completed") {
        this.completeFire(fireId, runId);
        continue;
      }
      if (run?.terminalStatus !== undefined) {
        this.failFire(fireId, run.terminalStatus);
        continue;
      }
      const automation = this.require(stringValue(row.automation_id));
      const now = new Date().toISOString();
      this.withAutomationEvent(automation, "automation.fire.needs_approval", { fireId, runId, reason: "Host restarted before the fire outcome was proven." }, now, () => {
        this.database.prepare("UPDATE automation_pending_fires SET status = 'needs_approval', error = ? WHERE fire_id = ? AND status = 'running'").run("Host restarted before the fire outcome was proven; verify side effects before retrying.", fireId);
      });
    }
  }

  listPending(automationId?: string): AutomationPendingFire[] {
    const query = automationId === undefined
      ? "SELECT fire_id, automation_id, scheduled_at, retry_at, claim_token, claimed_at, status, run_id, error, created_at FROM automation_pending_fires ORDER BY scheduled_at ASC"
      : "SELECT fire_id, automation_id, scheduled_at, retry_at, claim_token, claimed_at, status, run_id, error, created_at FROM automation_pending_fires WHERE automation_id = ? ORDER BY scheduled_at ASC";
    const rows = this.database.prepare(query).all(...(automationId === undefined ? [] : [automationId])) as unknown as PendingRow[];
    return rows.map(toFire);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
  }

  private withAutomationEvent<T>(automation: AutomationRecord, eventType: string, payload: unknown, createdAt: string, execute: () => T): T {
    const payloadHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
    return this.authority.runEventTransaction({
      eventId: "automation:" + automation.automationId + ":revision:" + String(automation.revision + 1) + ":" + eventType + ":" + payloadHash,
      sessionId: automation.executionTemplate.sessionId ?? "automation:" + automation.automationId,
      invocationId: automation.automationId,
      runId: "automation:" + automation.automationId,
      turnId: "automation:" + automation.automationId,
      eventType,
      payload,
      createdAt
    }, execute);
  }

  private updateStatus(automationId: string, status: AutomationStatus, error?: string): AutomationRecord {
    const automation = this.require(automationId);
    if (automation.status === status) return automation;
    const now = new Date().toISOString();
    return this.withAutomationEvent(automation, "automation.status", { status, error }, now, () => {
      this.database.prepare("UPDATE automations SET status = ?, revision = revision + 1, updated_at = ? WHERE automation_id = ?").run(status, now, automationId);
      return this.require(automationId);
    });
  }

  private require(automationId: string): AutomationRecord {
    const automation = this.get(automationId);
    if (!automation) throw new Error("Automation " + automationId + " does not exist.");
    return automation;
  }

  getFire(fireId: string): AutomationPendingFire | undefined {
    this.assertOpen();
    const row = this.database.prepare("SELECT fire_id, automation_id, scheduled_at, retry_at, claim_token, claimed_at, status, run_id, error, created_at FROM automation_pending_fires WHERE fire_id = ?").get(fireId) as unknown as PendingRow | undefined;
    return row ? toFire(row) : undefined;
  }

  private requireFire(fireId: string): AutomationPendingFire {
    const fire = this.getFire(fireId);
    if (!fire) throw new Error("Automation fire " + fireId + " does not exist.");
    return fire;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Automation store is closed.");
  }
}

export interface AutomationSchedulerOptions {
  onActivity?(): void;
  getRuntime: () => InteractiveRuntimeHandle;
  getStore: () => AutomationStore;
  createFreshRuntime: (sessionId?: string) => Promise<InteractiveRuntimeHandle>;
  onRuntimeReplaced?: (runtime: InteractiveRuntimeHandle) => void;
  canStartRun?: () => boolean;
  /** 独立运行的 fire 建好新会话、提交前调用：可标记会话，返回本次运行的附加上下文（只进本轮提示，不写成用户消息）。 */
  prepareIsolatedRun?: (automation: AutomationRecord, sessionId: string, fire: AutomationPendingFire) => Promise<{ context?: string; approvalTimeoutMs: number } | undefined>;
  /** 独立运行的 fire 结束后（不论成败）交出结果和所在会话；这里出错只记日志，不改变 fire 的结果。 */
  onIsolatedRunFinished?: (automation: AutomationRecord, fire: AutomationPendingFire, outcome: AgentRunOutcome, sessionId: string, prepared: boolean) => Promise<void>;
  tickMs?: number;
}

interface QueuedAutomationFire {
  fire: AutomationPendingFire;
  completion: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

const maxConcurrentAutomationFires = 4;

/**
 * 有运行，或有用户排队待发的消息（包括暂停后保留的）都视为忙碌。automation 不能抢在这些
 * 消息之前运行，否则它结束时的队列收尾会替用户把消息发出，并带上 automation 的运行设置。
 */
function acceptsAutomationRun(runtime: InteractiveRuntimeHandle): boolean {
  const snapshot = runtime.getSnapshot();
  return snapshot.state.kind === "idle" && !snapshot.queuedMessages?.length;
}

export class AutomationScheduler {
  private readonly tickMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly pendingFires = new Map<string, QueuedAutomationFire>();
  private readonly fireQueue: QueuedAutomationFire[] = [];
  private readonly activeAutomations = new Set<string>();
  private readonly activeSessions = new Set<string>();
  private activeFires = 0;
  private closed = false;
  private recovered = false;

  constructor(private readonly options: AutomationSchedulerOptions) {
    this.tickMs = options.tickMs ?? 1_000;
    if (!Number.isSafeInteger(this.tickMs) || this.tickMs < 100) throw new Error("Automation scheduler tickMs must be at least 100ms.");
  }

  start(): void {
    if (this.timer || this.closed) return;
    this.ensureRecovered();
    const poll = (): void => {
      try { this.queueDueFires(); } catch {}
    };
    this.timer = setInterval(poll, this.tickMs);
    this.timer.unref?.();
    poll();
  }

  async tick(): Promise<void> {
    await Promise.all(this.queueDueFires());
  }

  async runNow(automationId: string): Promise<AutomationPendingFire> {
    if (this.closed) throw new Error("Automation scheduler is stopped.");
    this.ensureRecovered();
    const fire = this.store().forceFire(automationId);
    await this.enqueueFire(fire);
    const saved = this.store().getFire(fire.fireId);
    if (saved) return saved;
    // 已提交的运行可以在执行期间删除自身，此时结果由 executeFire 写回；未提交的旧触发已撤销。
    if (fire.status === "pending") throw new Error("Automation fire was cancelled before submission.");
    return fire;
  }

  stop(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const queued of this.fireQueue.splice(0)) {
      this.pendingFires.delete(queued.fire.fireId);
      queued.resolve();
    }
  }

  hasActiveWork(): boolean {
    return this.pendingFires.size > 0;
  }

  private async executeFire(fire: AutomationPendingFire): Promise<void> {
    if (this.closed) return;
    let store = this.store();
    const claimed = store.claimFire(fire.fireId);
    if (!claimed) return;
    const automation = store.get(claimed.automationId);
    if (!automation) return;
    const targetSessionId = automation.executionTemplate.sessionId;
    const usesDedicatedRuntime = automation.triggerType !== "heartbeat" || targetSessionId !== undefined;
    if (this.options.canStartRun && !this.options.canStartRun()) {
      store.deferFire(claimed.fireId, new Date(Date.now() + deferDelay(automation)), "Runtime Host reached its concurrent run limit; fire deferred.");
      return;
    }
    const current = this.options.getRuntime();
    if (!usesDedicatedRuntime && !acceptsAutomationRun(current)) {
      store.deferFire(claimed.fireId, new Date(Date.now() + deferDelay(automation)), "Runtime Host is busy; fire deferred.");
      return;
    }
    let didSubmit = false;
    const isolated = automation.triggerType !== "heartbeat" && targetSessionId === undefined;
    try {
      let target = current;
      if (usesDedicatedRuntime) {
        target = await this.options.createFreshRuntime(targetSessionId);
        this.options.onRuntimeReplaced?.(target);
      }
      const preparation = isolated ? await this.options.prepareIsolatedRun?.(automation, target.getSnapshot().info.sessionId, claimed) : undefined;
      if (!acceptsAutomationRun(target)) {
        if (targetSessionId !== undefined) throw new AutomationTargetBusyError(targetSessionId);
        const ready = this.revalidateUnsubmittedFire(claimed, automation);
        ready?.store.deferFire(claimed.fireId, new Date(Date.now() + deferDelay(ready.automation)), "Runtime Host is busy; fire deferred.");
        return;
      }
      if (targetSessionId !== undefined && target.getSnapshot().info.sessionId !== targetSessionId) {
        throw new Error(`Automation runtime does not own session ${targetSessionId}.`);
      }
      // Preparation may await a pause, deletion, or Store replacement. Recheck
      // this unbound claim and Host admission with no await before submission.
      const ready = this.revalidateUnsubmittedFire(claimed, automation);
      if (!ready) return;
      store = ready.store;
      if (this.closed || (this.options.canStartRun && !this.options.canStartRun())) {
        store.deferFire(claimed.fireId, new Date(Date.now() + deferDelay(ready.automation)), "Runtime Host stopped accepting automation runs; fire deferred.");
        return;
      }
      const submitted = target.submitPrompt(
        automation.executionTemplate.prompt,
        [],
        { runId: randomUUID(), continuationSource: "automation:" + automation.automationId },
        preparation?.context
      );
      didSubmit = true;
      store.bindFireRun(claimed.fireId, submitted.runId);
      const outcome = isolated
        ? await waitForIsolatedAutomationRun(target, submitted, preparation?.approvalTimeoutMs)
        : await submitted.completion;
      store = this.store();
      // 达标后例行任务可能已自行删除，级联清掉 fire。保留已提交运行的真实结果并继续交付，不重建任务。
      if (!store.getFire(claimed.fireId)) {
        fire.status = outcome.status === "completed" ? "completed" : "failed";
        fire.runId = submitted.runId;
        fire.error = outcome.error;
      } else if (outcome.status === "completed") store.completeFire(claimed.fireId, submitted.runId);
      else store.failFire(claimed.fireId, outcome.error ?? "Automation run ended as " + outcome.status + ".");
      if (isolated) {
        await this.options.onIsolatedRunFinished?.(ready.automation, claimed, outcome, target.getSnapshot().info.sessionId, preparation !== undefined).catch((error: unknown) => {
          console.warn(`[biny] Automation ${automation.automationId} result was not handed over: ${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500)}`);
        });
      }
    } catch (error) {
      // Submitted runs keep their existing outcome handling. Preparation errors
      // cannot fail or defer a deleted, replaced, or no-longer-eligible claim.
      const ready = didSubmit ? undefined : this.revalidateUnsubmittedFire(claimed, automation);
      if (!didSubmit && !ready) return;
      const currentStore = ready?.store ?? this.store();
      if (error instanceof AutomationTargetBusyError) {
        currentStore.deferFire(claimed.fireId, new Date(Date.now() + deferDelay(ready?.automation ?? automation)), error.message);
        return;
      }
      if (didSubmit && !currentStore.getFire(claimed.fireId)) throw error;
      currentStore.failFire(claimed.fireId, error instanceof Error ? error.message : String(error));
    }
  }

  private revalidateUnsubmittedFire(claimed: AutomationPendingFire, prepared: AutomationRecord): { store: AutomationStore; automation: AutomationRecord } | undefined {
    const store = this.store();
    const fire = store.getFire(claimed.fireId);
    if (!fire || fire.automationId !== claimed.automationId || fire.status !== "running"
      || claimed.claimToken === undefined || fire.claimToken !== claimed.claimToken || fire.runId !== undefined) return undefined;
    const automation = store.get(claimed.automationId);
    if (!automation) return undefined;
    if (!sameSchedule(automation, prepared)) {
      store.discardUnsubmittedFire(fire.fireId, claimed.claimToken);
      return undefined;
    }
    // 重新排队，让新模板重新选择会话和准备上下文，不能沿用旧会话的运行环境。
    if (automation.executionTemplate.sessionId !== prepared.executionTemplate.sessionId
      || automation.executionTemplate.prompt !== prepared.executionTemplate.prompt) {
      store.deferFire(fire.fireId, new Date(), "Automation instructions changed during preparation.");
      return undefined;
    }
    if (!canClaimFire(automation, fire)
      || (automation.maxFires !== undefined && automation.fireCount >= automation.maxFires)) {
      store.deferFire(fire.fireId, new Date(Date.now() + deferDelay(automation)), "Automation no longer accepts this fire; fire deferred.");
      return undefined;
    }
    return { store, automation };
  }

  private enqueueFire(fire: AutomationPendingFire): Promise<void> {
    if (this.closed) return Promise.resolve();
    const existing = this.pendingFires.get(fire.fireId);
    if (existing) return existing.completion;
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const completion = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
    const queued: QueuedAutomationFire = { fire, completion, resolve, reject };
    this.pendingFires.set(fire.fireId, queued);
    this.fireQueue.push(queued);
    void completion.catch(() => undefined);
    this.options.onActivity?.();
    this.dispatchQueuedFires();
    return completion;
  }

  private queueDueFires(): Promise<void>[] {
    if (this.closed) return [];
    this.ensureRecovered();
    return this.store().claimDue(new Date(), undefined, new Set(this.pendingFires.keys())).map((fire) => this.enqueueFire(fire));
  }

  private ensureRecovered(): void {
    if (this.recovered) return;
    this.store().recoverInFlight();
    this.recovered = true;
  }

  private dispatchQueuedFires(): void {
    const limit = maxConcurrentAutomationFires;
    for (let index = 0; !this.closed && this.activeFires < limit && index < this.fireQueue.length;) {
      const queued = this.fireQueue[index]!;
      const automation = this.store().get(queued.fire.automationId);
      const sessionId = automation?.executionTemplate.sessionId
        ?? (automation?.triggerType === "heartbeat" ? this.options.getRuntime().getSnapshot().info.sessionId : undefined);
      if (this.activeAutomations.has(queued.fire.automationId) || (sessionId !== undefined && this.activeSessions.has(sessionId))) {
        index += 1;
        continue;
      }
      this.fireQueue.splice(index, 1);
      this.activeFires += 1;
      this.activeAutomations.add(queued.fire.automationId);
      if (sessionId !== undefined) this.activeSessions.add(sessionId);
      const settle = (): void => {
        this.activeFires -= 1;
        this.activeAutomations.delete(queued.fire.automationId);
        if (sessionId !== undefined) this.activeSessions.delete(sessionId);
        this.pendingFires.delete(queued.fire.fireId);
        this.options.onActivity?.();
        this.dispatchQueuedFires();
      };
      void this.executeFire(queued.fire).then(() => {
        settle();
        queued.resolve();
      }, (error: unknown) => {
        settle();
        queued.reject(error);
      });
    }
  }

  private store(): AutomationStore {
    return this.options.getStore();
  }
}

function sameSchedule(left: AutomationCreateInput, right: AutomationCreateInput): boolean {
  const a = left.schedule;
  const b = right.schedule;
  if (left.triggerType !== right.triggerType) return false;
  if (left.triggerType === "cron") return a.cron === b.cron && a.timezone === b.timezone;
  if (left.triggerType === "once") return a.at === b.at || (a.at !== undefined && b.at !== undefined && Date.parse(a.at) === Date.parse(b.at));
  return a.intervalMs === b.intervalMs && (a.jitterMs ?? 0) === (b.jitterMs ?? 0);
}

function normalizeAutomationInput(input: AutomationCreateInput): AutomationCreateInput {
  if (!input.name.trim()) throw new Error("Automation name cannot be empty.");
  const executionTemplate = normalizeExecutionTemplate(input.executionTemplate);
  const schedule = { ...input.schedule };
  if (input.maxFires !== undefined && (!Number.isSafeInteger(input.maxFires) || input.maxFires < 1)) throw new Error("Automation maxFires must be a positive integer.");
  if (input.triggerType === "cron") {
    if (!schedule.cron?.trim()) throw new Error("Cron automation requires a cron expression.");
    const timezone = schedule.timezone?.trim();
    if (schedule.timezone !== undefined && !timezone) throw new Error("Cron timezone cannot be empty.");
    schedule.timezone = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  } else if (schedule.timezone !== undefined) {
    throw new Error("Automation timezone is only supported for cron schedules.");
  }
  if ((input.triggerType === "interval" || input.triggerType === "heartbeat") && (!Number.isSafeInteger(schedule.intervalMs) || (schedule.intervalMs ?? 0) < 100)) throw new Error("Interval automation requires intervalMs >= 100.");
  if (input.triggerType === "once" && schedule.at !== undefined && Number.isNaN(Date.parse(schedule.at))) throw new Error("Once automation at must be an ISO timestamp.");
  if (schedule.jitterMs !== undefined && (!Number.isSafeInteger(schedule.jitterMs) || schedule.jitterMs < 0)) throw new Error("Automation jitterMs must be a non-negative integer.");
  if (input.expiresAt !== undefined && !Number.isFinite(Date.parse(input.expiresAt))) throw new Error("Automation expiresAt must be a valid timestamp.");
  return { ...input, name: input.name.trim(), schedule, executionTemplate };
}

function normalizeExecutionTemplate(value: unknown): AutomationExecutionTemplate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Automation execution template must be an object.");
  }
  const template = value as Record<string, unknown>;
  const unexpected = Object.keys(template).find((key) => key !== "prompt" && key !== "sessionId");
  if (unexpected !== undefined) {
    throw new Error(`Automation execution template contains unsupported field: ${unexpected}.`);
  }
  if (typeof template.prompt !== "string" || !template.prompt.trim()) {
    throw new Error("Automation prompt cannot be empty.");
  }
  const sessionId = optionalString(template.sessionId);
  return { prompt: template.prompt, sessionId };
}

function initialFireAt(type: AutomationTriggerType, schedule: AutomationSchedule, now: string): string | undefined {
  if (type === "once") {
    return new Date(schedule.at ?? now).toISOString();
  }
  if (type === "interval" || type === "heartbeat") return new Date(Date.parse(now) + (schedule.intervalMs ?? 60_000)).toISOString();
  return nextCron(schedule.cron ?? "* * * * *", new Date(now), schedule.timezone).toISOString();
}

function advanceFireAt(automation: AutomationRecord, scheduledAt: Date): string | undefined {
  if (automation.triggerType === "once") return undefined;
  if (automation.triggerType === "interval" || automation.triggerType === "heartbeat") {
    return new Date(scheduledAt.getTime() + (automation.schedule.intervalMs ?? 60_000) + jitter(automation.schedule.jitterMs)).toISOString();
  }
  return nextCronOccurrence(automation.schedule.cron ?? "* * * * *", scheduledAt, automation.schedule.timezone)?.toISOString();
}

function jitter(maximum = 0): number {
  return maximum > 0 ? Math.floor(Math.random() * (maximum + 1)) : 0;
}

async function waitForIsolatedAutomationRun(target: InteractiveRuntimeHandle, submitted: SubmittedAgentRun, approvalTimeoutMs?: number): Promise<AgentRunOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  let requestId: string | undefined;
  let budget = isolatedAutomationRunTimeoutMs;
  let started = Date.now();
  try {
    const result = await Promise.race([
      submitted.completion.then(outcome => ({ outcome })),
      new Promise<{ approval: boolean }>(resolve => {
        // 等用户确认期间暂停执行预算。只在审批请求变化时换计时器，进度事件不能重置时限。
        const arm = (): void => {
          const next = approvalTimeoutMs === undefined ? undefined : pendingPermission(target.getSnapshot())?.requestId;
          if (timer && next === requestId) return;
          if (!requestId) budget -= Date.now() - started;
          requestId = next;
          started = Date.now();
          clearTimeout(timer);
          timer = setTimeout(() => resolve({ approval: !!next }), next ? approvalTimeoutMs : Math.max(1, budget));
          timer.unref?.();
        };
        arm();
        if (approvalTimeoutMs !== undefined) unsubscribe = target.subscribe(arm);
      })
    ]);
    if ("outcome" in result) return result.outcome;
    if (!target.cancelRun(submitted.runId, "cancelled")) return await submitted.completion;
    const cancelled = await submitted.completion;
    if (result.approval) return { ...cancelled, status: "failed", error: approvalTimeoutMessage };
    throw new Error("Isolated automation run exceeded its 8-minute time limit and was cancelled.");
  } finally {
    unsubscribe?.();
    if (timer !== undefined) clearTimeout(timer);
  }
}

function deferDelay(automation: AutomationRecord): number {
  return Math.max(1_000, Math.min(automation.schedule.intervalMs ?? 5_000, 60_000));
}

function canClaimFire(automation: AutomationRecord, fire: AutomationPendingFire): boolean {
  if (!Number.isFinite(Date.parse(fire.scheduledAt))) return false;
  const expiry = automation.expiresAt === undefined ? undefined : Date.parse(automation.expiresAt);
  if (expiry !== undefined && (!Number.isFinite(expiry) || Date.parse(fire.createdAt) >= expiry)) return false;
  if (automation.status === "active") return true;
  return automation.status === "expired"
    && expiry !== undefined
    && Date.parse(fire.createdAt) < expiry;
}

function toAutomation(row: AutomationRow): AutomationRecord {
  return {
    automationId: stringValue(row.automation_id),
    workspaceId: stringValue(row.workspace_id),
    name: stringValue(row.name),
    triggerType: triggerType(row.trigger_type),
    schedule: parseJson(row.schedule_json) as AutomationSchedule,
    executionTemplate: normalizeExecutionTemplate(parseJson(row.execution_template_json)),
    status: automationStatus(row.status),
    nextFireAt: optionalString(row.next_fire_at),
    lastFireAt: optionalString(row.last_fire_at),
    fireCount: integerValue(row.fire_count),
    consecutiveFailures: integerValue(row.consecutive_failures),
    maxFires: row.max_fires === null ? undefined : integerValue(row.max_fires),
    expiresAt: optionalString(row.expires_at),
    revision: integerValue(row.revision),
    createdAt: stringValue(row.created_at),
    updatedAt: stringValue(row.updated_at)
  };
}

function pendingStatus(value: unknown): AutomationPendingFire["status"] {
  if (value === "pending" || value === "running" || value === "completed" || value === "failed" || value === "deferred" || value === "needs_approval") return value;
  throw new Error("Invalid automation pending fire status: " + String(value));
}

function toFire(row: PendingRow): AutomationPendingFire {
  return {
    fireId: stringValue(row.fire_id),
    automationId: stringValue(row.automation_id),
    scheduledAt: stringValue(row.scheduled_at),
    retryAt: optionalString(row.retry_at),
    claimToken: optionalString(row.claim_token),
    claimedAt: optionalString(row.claimed_at),
    status: fireStatus(row.status),
    runId: optionalString(row.run_id),
    error: optionalString(row.error),
    createdAt: stringValue(row.created_at)
  };
}

function triggerType(value: unknown): AutomationTriggerType {
  if (value === "heartbeat" || value === "cron" || value === "interval" || value === "once") return value;
  throw new Error("Invalid automation trigger type: " + String(value));
}

function automationStatus(value: unknown): AutomationStatus {
  if (value === "active" || value === "paused" || value === "completed" || value === "failed" || value === "expired") return value;
  throw new Error("Invalid automation status: " + String(value));
}

function fireStatus(value: unknown): AutomationPendingFire["status"] {
  if (value === "pending" || value === "running" || value === "completed" || value === "failed" || value === "deferred" || value === "needs_approval") return value;
  throw new Error("Invalid automation fire status: " + String(value));
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return {};
  try { return JSON.parse(value) as unknown; } catch { return {}; }
}

function stringValue(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid automation storage string.");
  return value;
}

function optionalString(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : stringValue(value);
}

function integerValue(value: unknown): number {
  const candidate = typeof value === "bigint" ? Number(value) : value;
  if (typeof candidate !== "number" || !Number.isSafeInteger(candidate)) throw new Error("Invalid automation storage integer.");
  return candidate;
}
