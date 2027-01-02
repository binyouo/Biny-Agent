/** 回合结束后给会话起标题。同一时间只跑一个；生成期间换了会话，结束后再补当前这条。 */
import type { SessionRecorder } from "../../session/recorder.js";
import { generateSessionTitle } from "../../session/title.js";
import type { AgentModel } from "../core/types.js";

export interface TitleGenerationHost {
  persistenceRoot(): string;
  recorder(): SessionRecorder;
  toolModel(): AgentModel | undefined;
  onTitle(sessionId: string, title: string): void;
}

export class TitleGeneration {
  private running?: Promise<void>;
  private runningSessionId?: string;
  private nextSessionId?: string;
  private readonly abort = new AbortController();

  constructor(private readonly host: TitleGenerationHost) {}

  /** 正在生成的标题；没有时为 undefined。 */
  get task(): Promise<void> | undefined {
    return this.running;
  }

  schedule(): void {
    if (this.abort.signal.aborted) return;
    const recorder = this.host.recorder();
    if (this.running) {
      this.nextSessionId = this.runningSessionId === recorder.sessionId ? undefined : recorder.sessionId;
      return;
    }
    this.runningSessionId = recorder.sessionId;
    this.running = this.generate(recorder).catch(() => undefined).finally(() => {
      this.running = undefined;
      this.runningSessionId = undefined;
      const next = this.nextSessionId;
      this.nextSessionId = undefined;
      if (next === this.host.recorder().sessionId) this.schedule();
    });
  }

  async close(): Promise<void> {
    this.abort.abort();
    await this.running;
  }

  private async generate(recorder: SessionRecorder): Promise<void> {
    const model = this.host.toolModel();
    if (!model) return;
    await recorder.flush();
    const title = await generateSessionTitle(this.host.persistenceRoot(), recorder.sessionId, model, this.abort.signal);
    if (title) this.host.onTitle(recorder.sessionId, title);
  }
}
