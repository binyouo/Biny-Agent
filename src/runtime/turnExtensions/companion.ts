import { isRuntimeContext } from "../../agent/context/runtimeContext.js";
import { emotionSnapshotFromPrompt, withoutEmotion } from "../../agent/context/emotionHistory.js";
import { renderEmotionPrompt } from "../../agent/context/emotionPrompt.js";
import { EmotionStorage } from "../../agent/context/emotionStorage.js";
import { FatigueService } from "../../agent/context/fatigue.js";
import { SelfieAlbum, selfiePrompt } from "../../agent/context/selfie.js";
import { TravelStorage, travelPrompt } from "../../agent/context/travel.js";
import type { AgentMessage } from "../../agent/core/types.js";
import { refreshRuntimeTurnContext } from "../../agent/prompts.js";
import type { StepContextRefresh, TurnExtension, TurnExtensionHost, TurnPromptSections } from "../../agent/turnExtension.js";
import type { AgentConfig } from "../../config/schema.js";
import type { SessionRecorder } from "../../session/recorder.js";

/** 拟人陪伴：情绪、疲劳、自拍和旅行。「拟人陪伴」关着时不读也不写。 */
export class CompanionExtension implements TurnExtension {
  private readonly emotionStorage = new EmotionStorage();
  private readonly fatigueService = new FatigueService();
  /** 每个会话里已经提示过读不出来的来源，读成功后清掉。 */
  private readonly unavailableSources = new WeakMap<SessionRecorder, Set<string>>();

  constructor(private readonly host: TurnExtensionHost) {}

  async initialize(): Promise<void> {
    await this.fatigueService.initialize();
  }

  async promptSections(now: Date): Promise<TurnPromptSections> {
    return { emotionPrompt: await this.currentPrompt(now) };
  }

  async userMessagesReceived(count: number, config: AgentConfig): Promise<void> {
    if (!config.chat.companionEnabled) return;
    for (let index = 0; index < count; index += 1) {
      await this.fatigueService.recordMessage().catch(() => undefined);
    }
  }

  stepContext(messageId: (message: AgentMessage) => string | undefined): StepContextRefresh {
    const savedSnapshots = new Map<string, string>();
    return async messages => {
      if (!this.host.config().chat.companionEnabled) return;
      const prompt = await this.currentPrompt();
      refreshRuntimeTurnContext(messages, prompt);
      const message = [...messages].reverse().find(item => item.role === "user" && !isRuntimeContext(item));
      const id = message && messageId(message);
      const snapshot = prompt ? emotionSnapshotFromPrompt(prompt) : undefined;
      if (message?.role === "user" && snapshot) message.emotionSnapshot = snapshot;
      if (!id || !snapshot || savedSnapshots.get(id) === snapshot) return;
      this.host.recorder().record({ type: "message_metadata", messageId: id, metadata: { emotionSnapshot: snapshot } });
      savedSnapshots.set(id, snapshot);
    };
  }

  projectRequest(messages: AgentMessage[]): AgentMessage[] {
    return this.host.config().chat.companionEnabled ? messages : messages.flatMap(message => withoutEmotion(message) ?? []);
  }

  private async currentPrompt(now = new Date()): Promise<string | undefined> {
    if (!this.host.config().chat.companionEnabled) return undefined;
    const fatigue = await this.fatigueService.currentStatus();
    const emotion = await this.emotionStorage.readCurrent(now);
    const recorder = this.host.recorder();
    const album = new SelfieAlbum();
    const optional = async (source: string, read: Promise<string>): Promise<string | undefined> => {
      try {
        const prompt = await read;
        this.unavailableSources.get(recorder)?.delete(source);
        return prompt;
      } catch {
        if (recorder !== this.host.recorder() || this.host.isClosed()) return undefined;
        const reported = this.unavailableSources.get(recorder) ?? new Set<string>();
        if (!reported.has(source)) {
          reported.add(source);
          this.unavailableSources.set(recorder, reported);
          recorder.record({ type: "error", message: `本地${source}状态读取失败，已省略对应上下文。` });
        }
        return undefined;
      }
    };
    const [selfies, travel] = await Promise.all([
      optional("自拍相册", album.list().then(files => selfiePrompt(files.length, album.directory))),
      optional("旅行", new TravelStorage().read().then(state => travelPrompt(state, now)))
    ]);
    return [renderEmotionPrompt(emotion, fatigue), selfies, travel].filter(Boolean).join("\n\n");
  }
}
