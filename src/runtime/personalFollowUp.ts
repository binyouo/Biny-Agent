/**
 * 主对话里你亲自发的消息引出的回合，在这里做两件机械的事：
 *
 * 回执表情：这一轮开始用工具（真要去做事了）时，在你那条消息上挂回执表情（默认 👀，设置里可换或关掉；
 * 消息上已经有表情时不加）。
 *
 * 回复后的承诺跟进：主对话回完你的一条消息后，用工具模型看最后一句是不是答应了马上要用工具做一件事
 * （「我帮你查一下」算，「好的知道了」「要我帮你订吗？」不算）。是的话立刻再跑一轮把它做掉。
 *
 * - 只看你亲自发的消息引出的回合；跟进这一轮不显示成用户消息，它结束后也不会再触发跟进。
 * - 离上次从主对话派出后台运行不到 5 分钟不触发：那句「我去弄」多半已经派出去了。
 * - 主对话又忙起来、或你已经排了新消息时不插这一轮。
 */
import { runtimeIsBusy, type AgentRuntimeUpdate } from "./agentEvents.js";
import type { InteractiveRuntimeHandle } from "./InteractiveAgentRuntime.js";
import { releaseDeferredNotices } from "./personalNotices.js";
import { readPersonalMainPointer } from "./personalMain.js";
import { personalFollowUpInput } from "./personalPolicy.js";
import { listPersonalRuns } from "./personalRuns.js";
import { redactSecrets } from "../utils/secrets.js";

export const personalFollowUpDispatchWindowMs = 5 * 60_000;

export interface PersonalFollowUpOptions {
  persistenceRoot(): string;
  resolveRuntime(sessionId: string): Promise<InteractiveRuntimeHandle>;
  /** 回复里答应马上做的事；没有时返回 undefined。 */
  judge(sessionId: string, reply: string): Promise<string | undefined>;
  /** 当前的回执表情；关闭时返回 null。 */
  receiptEmoji(): Promise<string | null>;
  admit<T>(sessionId: string, execute: () => Promise<T>): Promise<T>;
  canStart(): boolean;
  now?(): number;
}

interface UserTurn {
  sessionId: string;
  messageId: string;
  /** 从 Telegram 进来的消息。 */
  external?: boolean;
  receipted?: boolean;
  reply?: string;
}

export class PersonalFollowUps {
  /** 由你发的消息引出、还没结束的回合。 */
  private readonly turns = new Map<string, UserTurn>();
  private releasing = Promise.resolve();
  private readonly working = new Set<Promise<void>>();

  constructor(private readonly options: PersonalFollowUpOptions) {}

  hasActiveWork(): boolean {
    return this.working.size > 0;
  }

  handle(update: AgentRuntimeUpdate): void {
    const event = update.event;
    if (!event) return;
    if (event.type === "message.user") {
      // 运行中插入或排队的消息归原来那一轮；source 为 auto 的是不在场时的回合。
      // Telegram 进主对话的私信由桥接进程把这一轮的回复发回去；跟进的那一轮发不回 Telegram，所以只挂回执、不跟进。
      if (!("source" in event && event.source)) {
        // 快速连发时串行放行，避免旧快照覆盖已经投递的状态。
        const release = this.releasing.then(() => releaseDeferredNotices(this.options.persistenceRoot(), event.sessionId, event.timestamp));
        this.releasing = release.catch(() => undefined);
        this.track(release, "递交后台结果");
      }
      if (event.delivery === undefined && !("source" in event && event.source !== undefined)) {
        this.turns.set(event.runId, { sessionId: event.sessionId, messageId: event.messageId, external: event.runId.startsWith("telegram-") || undefined });
      }
      return;
    }
    const turn = this.turns.get(event.runId);
    if (!turn) return;
    if (event.type === "tool.started" && !turn.receipted) {
      turn.receipted = true;
      this.track(this.receipt(turn), "回执表情");
      return;
    }
    if (event.type === "assistant.completed") {
      turn.reply = event.content;
      return;
    }
    if (event.type !== "run.completed" && event.type !== "run.failed" && event.type !== "run.cancelled"
      && event.type !== "run.aborted" && event.type !== "run.incomplete" && event.type !== "run.blocked") return;
    this.turns.delete(event.runId);
    if (event.type !== "run.completed" || !turn.reply?.trim() || turn.external) return;
    this.track(this.consider(turn.sessionId, turn.reply, event.runId), "承诺跟进");
  }

  private track(task: Promise<void>, label: string): void {
    const work = task.catch((error: unknown) => {
      console.warn(`[biny] ${label}失败：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
    });
    this.working.add(work);
    void work.finally(() => this.working.delete(work));
  }

  private async receipt(turn: UserTurn): Promise<void> {
    if (await readPersonalMainPointer(this.options.persistenceRoot()) !== turn.sessionId) return;
    const emoji = await this.options.receiptEmoji();
    if (!emoji) return;
    const runtime = await this.options.resolveRuntime(turn.sessionId);
    await runtime.react?.(turn.messageId, { emoji, by: "assistant", ifNone: true });
  }

  private async consider(sessionId: string, reply: string, runId: string): Promise<void> {
    if (!this.options.canStart() || await readPersonalMainPointer(this.options.persistenceRoot()) !== sessionId) return;
    const now = this.options.now?.() ?? Date.now();
    const recent = (await listPersonalRuns()).some(run => run.parentSessionId === sessionId && now - Date.parse(run.createdAt) < personalFollowUpDispatchWindowMs);
    if (recent) return;
    const action = await this.options.judge(sessionId, reply);
    if (!action) return;
    const runtime = await this.options.resolveRuntime(sessionId);
    if (!runtime.submitSupervisionTurn) return;
    await this.options.admit(sessionId, async () => {
      if (await readPersonalMainPointer(this.options.persistenceRoot()) !== sessionId) return;
      const snapshot = runtime.getSnapshot();
      if (!this.options.canStart() || runtimeIsBusy(snapshot) || snapshot.queuedMessages?.length) return;
      runtime.submitSupervisionTurn!(personalFollowUpInput(action), { continuationSource: `personal-followup:${runId}` });
    });
  }
}
