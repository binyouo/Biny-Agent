/** 回合完成后在后台提取长期记忆，并在这条回复上标记已经处理过。失败不影响回合。 */
import type { AgentConfig } from "../../config/schema.js";
import { resolveMemoryModelAlias } from "../../llm/toolModel.js";
import { readSessionEvents } from "../../session/events.js";
import { localReferenceProjectId } from "../../session/localReferences.js";
import type { MessageMemories } from "../../session/messageMemories.js";
import { sessionMessageMetadata } from "../../session/messageTree.js";
import type { SessionRecorder } from "../../session/recorder.js";
import type { LocalMemory } from "../context/LocalMemory.js";
import { recentMemoryConversation } from "../context/memoryExtraction.js";
import { noteMemoryExtractionFailure, noteMemoryExtractionSuccess, type MemoryExtractionFailure } from "../context/memoryExtractionHealth.js";
import type { AgentMessage, AgentModel } from "../core/types.js";

export interface MemoryExtractionHost {
  readonly workspaceRoot: string;
  readonly localMemory: Pick<LocalMemory, "summarizeAndStoreMemories">;
  config(): AgentConfig;
  chatModel(): AgentModel | undefined;
  /** 对话模型代替记忆模型提取时，先登记它的用量身份。 */
  trackChatModelUsage(model: AgentModel): void;
  onFailing(sessionId: string, failure: MemoryExtractionFailure): void;
  onChanged(sessionId: string, messageId: string, memories: MessageMemories): void;
}

export interface CompletedTurnMemory {
  /** 会话可能在提取期间切换，结果始终写回产生这一轮的会话。 */
  recorder: SessionRecorder;
  turnId: string;
  runId: string;
  /** 最后一条助手回复；没有时不标记。 */
  messageId?: string;
  contributeMemories: boolean;
  messages: readonly AgentMessage[];
  messageIdOf(message: AgentMessage): string | undefined;
}

type MemoryChanges = Record<"created" | "deleted", Array<{ id: string; content: string }>>;

export class MemoryExtraction {
  private readonly tasks = new Set<Promise<unknown>>();

  constructor(private readonly host: MemoryExtractionHost) {}

  hasPending(): boolean {
    return this.tasks.size > 0;
  }

  async settle(): Promise<void> {
    await Promise.allSettled([...this.tasks]);
  }

  enqueue(turn: CompletedTurnMemory): void {
    if (!turn.contributeMemories && turn.messageId === undefined) return;
    const task = this.extract(turn).catch(() => undefined).finally(() => this.tasks.delete(task));
    this.tasks.add(task);
  }

  private async extract(turn: CompletedTurnMemory): Promise<void> {
    const { recorder, messageId } = turn;
    const runtime = recorder.runtimeContextSnapshot();
    const markHandled = async (changes: MemoryChanges): Promise<void> => {
      if (!messageId) return;
      const metadata: Record<string, unknown> = { memoryExtracted: true, memoryExtractedAt: new Date().toISOString() };
      if (changes.created.length) metadata.createdMemories = changes.created.map((entry) => ({ id: entry.id, content: entry.content, type: "created" }));
      if (changes.deleted.length) metadata.deletedMemories = changes.deleted.map((entry) => ({ id: entry.id, content: entry.content, type: "deleted" }));
      recorder.recordWithRuntimeContext({ type: "message_metadata", messageId, metadata }, runtime);
      await recorder.flush();
      if (changes.created.length || changes.deleted.length) {
        this.host.onChanged(recorder.sessionId, messageId, {
          created: changes.created.map((entry) => entry.content), deleted: changes.deleted.map((entry) => entry.content)
        });
      }
    };
    // MCP 服务器是记忆来源时，由它自己的工具负责记住，不再往本地提取。
    if (!turn.contributeMemories || this.host.config().context.memory.source === "mcp") {
      await markHandled({ created: [], deleted: [] });
      return;
    }
    const chosenModel = resolveMemoryModelAlias(this.host.config()) ?? "";
    const chatModel = this.host.chatModel();
    const events = await readSessionEvents(recorder.filePath);
    if (messageId && sessionMessageMetadata(events, messageId).memoryExtracted) return;
    const messages = recentMemoryConversation(turn.messages);
    const originAnchors = messages.flatMap((message) => {
      if (message.role !== "user") return [];
      const userMessageId = turn.messageIdOf(message);
      const event = events.find((item) => item.type === "user_message" && item.messageId === userMessageId && !item.auditOnly);
      if (event?.type !== "user_message" || !event.time || !userMessageId) return [];
      return [{ messageId: userMessageId, sentAt: event.time,
        timeZone: typeof event.metadata?.sentAtTimeZone === "string" ? event.metadata.sentAtTimeZone : "unknown" }];
    });
    const changes = await this.host.localMemory.summarizeAndStoreMemories(messages, {
      sessionId: recorder.sessionId,
      turnId: turn.turnId,
      messageId,
      runId: turn.runId,
      workspaceId: localReferenceProjectId(this.host.workspaceRoot),
      originAnchors,
      fallbackModel: () => {
        if (!chatModel || chatModel.provider === "acp") return undefined;
        this.host.trackChatModelUsage(chatModel);
        return chatModel;
      },
      onModelOutcome: async (failure) => {
        // 状态只用于提示，写不下来不影响已经提取的记忆。
        try {
          if (!failure) {
            await noteMemoryExtractionSuccess();
            return;
          }
          const told = await noteMemoryExtractionFailure({ ...failure, model: failure.model || chosenModel, chosen: chosenModel });
          if (told) this.host.onFailing(recorder.sessionId, told);
        } catch {}
      }
    });
    // 没有模型读过这一轮时不标记，留着以后还能提取。
    if (changes.failed) return;
    await markHandled(changes);
  }
}
