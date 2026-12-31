/**
 * 回合扩展：陪伴情绪、个人助手、食谱等业务通过这里接入回合，AgentSession 只在固定时机调用，业务细节留在扩展里。
 * 钩子按注册顺序合并结果，不在这里吞错：可以忽略的失败由扩展自己处理，其余照常让回合失败。
 */
import type { AgentConfig } from "../config/schema.js";
import type { ModelChoice } from "../llm/ModelManager.js";
import type { SessionRecorder } from "../session/recorder.js";
import type { RecipeSuggestion } from "../session/recipes.js";
import type { AgentMessage } from "./core/types.js";
import type { BuildSystemPromptOptions } from "./prompts.js";
import type { AgentRuntimeContext } from "./types.js";

/** 扩展能看到的会话。会话切换后 recorder 会换，配置每轮刷新，所以都是现取。 */
export interface TurnExtensionHost {
  persistenceRoot(): string;
  recorder(): SessionRecorder;
  config(): AgentConfig;
  isClosed(): boolean;
  hasTool(name: string): boolean;
  listModels(): ModelChoice[];
  notifyRecipe(notice: { recipe: RecipeSuggestion; runId?: string }): void;
}

export interface TurnInfo {
  runId?: string;
  /** 心跳或自动运行；有值表示用户不在场。 */
  source?: "heartbeat" | "auto";
  personalRun?: boolean;
  projectWork?: boolean;
  emptyTurn?: boolean;
}

export type TurnPromptSections = Pick<BuildSystemPromptOptions, "personalAssistantPrompt" | "emotionPrompt">;
export type TurnToolGate = NonNullable<AgentRuntimeContext["toolGate"]>;
/** 每次请求模型前就地更新消息里的状态。 */
export type StepContextRefresh = (messages: AgentMessage[]) => Promise<void>;

export interface TurnExtension {
  initialize?(): Promise<void>;
  /** 回合开始，拼系统提示词时。 */
  promptSections?(now: Date): Promise<TurnPromptSections>;
  /** 贴在这条用户消息前的规则。 */
  turnRules?(turn: TurnInfo): Promise<string | undefined>;
  /** 用户发来了新消息，包括回合中追加的。config 是这时最新的配置，回合开头它可能比 host.config() 新。 */
  userMessagesReceived?(count: number, config: AgentConfig): Promise<void>;
  /** 每轮调用一次，返回的函数只服务这一轮。messageId 给出消息落盘后的 id。 */
  stepContext?(messageId: (message: AgentMessage) => string | undefined): StepContextRefresh;
  /** 发给模型的样子，不改会话历史。 */
  projectRequest?(messages: AgentMessage[]): AgentMessage[];
  /** 工具执行前的额外关口。 */
  toolGate?(turn: TurnInfo): TurnToolGate | undefined;
  /** 回合正常完成。不等待；要收尾的工作由 settle 和 close 等。 */
  turnCompleted?(turn: TurnInfo): void;
  /** 切换会话前，等旧会话的工作做完。 */
  settle?(): Promise<void>;
  /** 关闭会话。调用后立即不再接受新工作，返回的 Promise 等已有工作做完。 */
  close?(): Promise<void>;
}

export class TurnExtensions {
  constructor(private readonly extensions: readonly TurnExtension[]) {}

  async initialize(): Promise<void> {
    for (const extension of this.extensions) await extension.initialize?.();
  }

  async promptSections(now: Date): Promise<TurnPromptSections> {
    const sections = await Promise.all(this.extensions.map(extension => extension.promptSections?.(now)));
    return Object.assign({}, ...sections) as TurnPromptSections;
  }

  async turnRules(turn: TurnInfo): Promise<string> {
    const rules = await Promise.all(this.extensions.map(extension => extension.turnRules?.(turn)));
    return rules.filter(Boolean).join("\n\n");
  }

  async userMessagesReceived(count: number, config: AgentConfig): Promise<void> {
    for (const extension of this.extensions) await extension.userMessagesReceived?.(count, config);
  }

  stepContext(messageId: (message: AgentMessage) => string | undefined): StepContextRefresh {
    const refreshes = this.extensions.flatMap(extension => extension.stepContext?.(messageId) ?? []);
    return async messages => {
      for (const refresh of refreshes) await refresh(messages);
    };
  }

  projectRequest(messages: AgentMessage[]): AgentMessage[] {
    return this.extensions.reduce((current, extension) => extension.projectRequest?.(current) ?? current, messages);
  }

  /** 一轮只有一个关口，先注册的优先。 */
  toolGate(turn: TurnInfo): TurnToolGate | undefined {
    for (const extension of this.extensions) {
      const gate = extension.toolGate?.(turn);
      if (gate) return gate;
    }
    return undefined;
  }

  turnCompleted(turn: TurnInfo): void {
    for (const extension of this.extensions) extension.turnCompleted?.(turn);
  }

  async settle(): Promise<void> {
    await Promise.all(this.extensions.map(extension => extension.settle?.()));
  }

  async close(): Promise<void> {
    await Promise.all(this.extensions.map(extension => extension.close?.()));
  }
}
