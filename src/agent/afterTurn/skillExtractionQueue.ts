/** 回合完成后依次检查能不能提炼出技能。同一会话一次只跑一个，失败不影响回合。 */
import type { AgentConfig } from "../../config/schema.js";
import { readSessionEvents } from "../../session/events.js";
import type { SessionEvent, SessionRecorder } from "../../session/recorder.js";
import type { AgentCapabilitySelection } from "../capabilitySelection.js";
import type { SkillExtractionNotice, SkillExtractionOutcome } from "../skillExtraction.js";

export type ExtractSkill = (input: {
  messageId: string;
  events: readonly SessionEvent[];
  minToolCalls: number;
  onAnalyzed: (toolCallCount: number) => Promise<void>;
  onNotice: (notice: SkillExtractionNotice) => void;
}) => Promise<SkillExtractionOutcome | undefined>;

export type SkillExtractionUpdate = SkillExtractionNotice & { runId: string; sessionId: string };

export interface SkillExtractionHost {
  config(): AgentConfig;
  readonly extractSkill?: ExtractSkill;
  onUpdate(update: SkillExtractionUpdate): void;
}

export interface CompletedTurnSkill {
  runId?: string;
  messageId?: string;
  capabilitySelection?: AgentCapabilitySelection;
}

export class SkillExtractionQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  constructor(private readonly host: SkillExtractionHost) {}

  hasPending(): boolean {
    return this.pending > 0;
  }

  async settle(): Promise<void> {
    await this.tail;
  }

  enqueue(turn: CompletedTurnSkill, recorder: SessionRecorder): void {
    this.pending += 1;
    this.tail = this.tail.then(() => this.extract(turn, recorder))
      .catch(() => undefined).finally(() => { this.pending -= 1; });
  }

  private async extract(turn: CompletedTurnSkill, recorder: SessionRecorder): Promise<void> {
    const config = this.host.config().chat.skillExtraction;
    const { messageId } = turn;
    if (!config.enabled || !this.host.extractSkill || !messageId) return;
    if (turn.capabilitySelection?.skills === "none") return;
    const owner = { runId: turn.runId ?? "", sessionId: recorder.sessionId };
    await recorder.flush();
    const events = await readSessionEvents(recorder.filePath);
    const outcome = await this.host.extractSkill({
      messageId,
      events,
      minToolCalls: config.minToolCalls,
      onAnalyzed: async (toolCallCount) => {
        recorder.recordWithRuntimeContext({ type: "message_metadata", messageId,
          metadata: { skillExtractionAnalyzed: true, skillExtractionAnalyzedAt: new Date().toISOString(), skillExtractionToolCallCount: toolCallCount } });
        await recorder.flush();
      },
      onNotice: (notice) => {
        if (notice.stage === "done") return;
        try {
          this.host.onUpdate({ ...notice, ...owner });
        } catch {}
      }
    });
    if (!outcome?.installedPath || !outcome.skillName || outcome.stage !== "done") return;
    recorder.recordWithRuntimeContext({
      type: "message_metadata",
      messageId,
      metadata: { skillExtracted: { name: outcome.skillName, path: outcome.installedPath, updated: outcome.updated === true } }
    });
    await recorder.flush();
    this.host.onUpdate({ stage: "done", skillName: outcome.skillName, skillDescription: outcome.skillDescription, updated: outcome.updated, ...owner });
  }
}
