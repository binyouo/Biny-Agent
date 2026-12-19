import {
  CombinedAutocompleteProvider,
  Container,
  type Editor,
  matchesKey,
  Spacer,
  TUI,
  type OverlayHandle,
  type SelectItem
} from "@earendil-works/pi-tui";
import { formatPermissionModeChanged } from "../permission/commands.js";
import type { PermissionMode } from "../permission/PermissionManager.js";
import { filterPickerModelChoices, parseThinkingSelection, type ModelChoice, type ThinkingSelection } from "../llm/ModelManager.js";
import { globalConfigDir } from "../config/paths.js";
import { slashCommandsForSurface } from "../runtime/commandRegistry.js";
import { buildTextCard } from "../runtime/commandCards.js";
import {
  connectOrSpawnRuntimeHost,
  errorFromHostOperation,
  RuntimeHostClient
} from "../runtime/RuntimeHost.js";
import {
  isTerminalRunEvent,
  pendingPermission,
  runtimeIsBusy,
  type AgentHostEvent,
  type InteractiveRuntimeSnapshot,
  type PendingPermissionSnapshot
} from "../runtime/agentEvents.js";
import type { SessionSummary } from "../session/events.js";
import { readReportedCacheRates, type UsageSummary } from "../session/metadata.js";
import { BinyEditor } from "./components/editor.js";
import { ToolExecutionComponent } from "./components/messages.js";
import { FooterComponent, StatusIndicatorComponent, WelcomeComponent, footerUsageFromBudget, shortSessionId, type FooterData } from "./components/chrome.js";
import { CardComponent } from "./components/cards.js";
import { PermissionDialog, SelectDialog } from "./components/dialogs.js";
import { PendingAttachmentsComponent } from "./components/pendingAttachments.js";
import { SessionWriterConflictComponent } from "./components/sessionWriterConflict.js";
import { TranscriptView } from "./components/transcriptView.js";
import { appendInputHistory, loadInputHistory } from "./inputHistory.js";
import { permissionModeOptions } from "./permissionModeOptions.js";
import { pasteTuiClipboard } from "./runtime/clipboard.js";
import { permissionChoiceToResult } from "./runtime/permissionChoice.js";
import { readGitBranch } from "./runtime/gitBranch.js";
import { openDesktopSession } from "./runtime/desktopHandoff.js";
import { sessionIdFromFile } from "../session/store.js";
import { readStoredSessionEvents } from "../session/events.js";
import { isSessionWriterConflictError, type SessionWriterConflictInfo } from "../runtime/SessionLease.js";
import { sessionEventsToTranscript } from "./sessionTranscript.js";
import { modelThinkingOptions, selectedThinkingForModel } from "./modelOptions.js";
import { createInitialTuiState, tuiReducer } from "./reducer.js";
import { availableThemes, editorTheme, getTheme, setTheme, theme } from "./theme/index.js";
import { formatSessionAge } from "./transcriptText.js";
import { sanitizeTerminalText } from "./terminalText.js";
import type { PermissionChoice, TuiLaunchMode, TuiState, TuiStatus } from "./types.js";
import type { AgentAttachment } from "../agent/AgentSession.js";
import type { SkillDefinition } from "../extensions/skills.js";
import type { WorktreeStatusView } from "../runtime/host/worktree.js";
import { McpStatusTracker } from "./runtime/mcpStatus.js";
import type {
  AgentPersonalizationState,
  ChatPersonalizationOverridePatch
} from "../personalization/index.js";
import {
  formatTuiWorktreeError,
  tuiWorktreeActionDescription,
  tuiWorktreeActionLabel,
  tuiWorktreeView,
  type TuiWorktreeAction
} from "./worktreePresentation.js";

export interface TuiExitSummary {
  sessionId: string;
  sessionFile: string;
}

const TUI_SLASH_COMMANDS = slashCommandsForSurface("tui").filter(
  (command) => process.platform !== "linux" || command.name !== "/app"
);
const TUI_AUTOCOMPLETE_COMMANDS = TUI_SLASH_COMMANDS;
const NON_HISTORY_COMMANDS = new Set(["/exit", "/quit", "/clear"]);
const DESTRUCTIVE_AUTOCOMPLETE_COMMANDS = new Set(["/clear", "/exit", "/quit"]);
const TUI_SHUTDOWN_DRAIN_MS = 1_500;

interface ModelPresentation {
  provider: string;
  modelLabel: string;
  reasoningLabel: string;
  thinking: ThinkingSelection;
}

interface PermissionAnswerAttempt {
  runtime: RuntimeHostClient;
  request: PendingPermissionSnapshot;
  state: "pending" | "accepted" | "uncertain";
}

export const memoryPolicySelectOptions = [
  { value: "inherit", label: "Inherit", description: "Use the global memory defaults for this chat." },
  { value: "both", label: "Use and contribute", description: "Recall relevant memory and contribute successful turns." },
  { value: "use", label: "Use only", description: "Recall relevant memory without automatic contribution." },
  { value: "contribute", label: "Contribute only", description: "Contribute successful turns without recalling memory." },
  { value: "off", label: "All off", description: "Neither recall nor automatically contribute memory." }
] as const;

export function skillSlashCommandItems(
  skills: readonly Pick<SkillDefinition, "name" | "description">[]
): Array<{ name: string; description: string }> {
  const seen = new Set<string>();
  return skills
    .filter((skill) => {
      if (seen.has(skill.name)) return false;
      seen.add(skill.name);
      return true;
    })
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((skill) => ({ name: `skill:${skill.name}`, description: skill.description }));
}

export class BinyTui {
  private readonly ui: TUI;
  private readonly workspaceRoot: string;
  private readonly version: string | undefined;
  private readonly initialSession: string | undefined;
  private readonly launchMode: TuiLaunchMode;

  private state: TuiState;
  private runtime: RuntimeHostClient | undefined;
  private skills: readonly Pick<SkillDefinition, "name" | "description">[] = [];
  private runtimeSnapshot: InteractiveRuntimeSnapshot | undefined;
  private startupError: string | undefined;
  private startRuntimePromise: Promise<void> | undefined;
  private promptSubmissionQueue: Promise<void> = Promise.resolve();

  private readonly headerContainer = new Container();
  private readonly chatContainer = new TranscriptView();
  private readonly editorContainer = new Container();
  private readonly pendingAttachmentsView = new PendingAttachmentsComponent();
  private sessionWriterConflict: SessionWriterConflictInfo | undefined;
  private readonly ownedSessionIds = new Set<string>();
  private sessionWriterConflictView: SessionWriterConflictComponent | undefined;
  private readonly status: StatusIndicatorComponent;
  private readonly footer: FooterComponent;
  private readonly editor: Editor;

  private pendingAttachments: AgentAttachment[] = [];
  private permissionMode: PermissionMode = "ask";
  private thinking: ThinkingSelection = "off";
  private modelSwitchQueue: Promise<void> = Promise.resolve();
  private modelSwitchPromise: Promise<void> | undefined;
  private modelSwitchGeneration = 0;
  private confirmedModel: ModelPresentation | undefined;
  private gitBranch: string | undefined;
  private contextUsage: Pick<FooterData, "contextUsedTokens" | "contextMaxTokens" | "contextSource"> = {};
  private cacheHitRate: number | undefined;
  private sessionCacheHitRate: number | undefined;
  private overlay: OverlayHandle | undefined;
  private permissionDialog: PermissionDialog | undefined;
  private permissionDialogRequestId: string | undefined;
  private permissionDialogRuntime: RuntimeHostClient | undefined;
  private readonly permissionAnswers = new Map<string, PermissionAnswerAttempt>();
  private lastCtrlCAt = 0;
  private exiting = false;
  private exitSummary: TuiExitSummary | undefined;
  private unsubscribe: (() => void) | undefined;
  private pendingDeltaEvent: Extract<AgentHostEvent, { type: "assistant.delta" }> | undefined;
  private deltaFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly mcpStatusTracker = new McpStatusTracker();
  private mcpStatusRuntime: RuntimeHostClient | undefined;
  private mcpStatusRevision: number | undefined;
  private mcpStatusRefresh: Promise<void> | undefined;
  private resolveExit: (() => void) | undefined;

  constructor(ui: TUI, workspaceRoot: string, version?: string, initialSession?: string, launchMode: TuiLaunchMode = "new") {
    this.ui = ui;
    this.workspaceRoot = workspaceRoot;
    this.version = version;
    this.initialSession = initialSession;
    this.launchMode = launchMode;
    this.state = createInitialTuiState(workspaceRoot);
    this.status = new StatusIndicatorComponent(ui);
    this.footer = new FooterComponent(this.footerData());
    this.editor = new BinyEditor(ui, editorTheme());
    this.editorContainer.addChild(this.pendingAttachmentsView);
    this.editorContainer.addChild(this.editor);
  }

  get tuiState(): TuiState {
    return this.state;
  }

  async run(): Promise<TuiExitSummary | undefined> {
    this.ui.addChild(this.headerContainer);
    this.ui.addChild(this.chatContainer);
    this.ui.addChild(new Spacer(1));
    this.ui.addChild(this.status);
    this.ui.addChild(new Spacer(1));
    this.ui.addChild(this.editorContainer);
    this.ui.addChild(new Spacer(1));
    this.ui.addChild(this.footer);

    this.headerContainer.addChild(new Spacer(1));
    this.headerContainer.addChild(new WelcomeComponent(this.workspaceRoot, this.version));

    this.editor.onSubmit = (text) => {
      void this.submit(text);
    };
    this.ui.setFocus(this.editor);
    this.ui.addInputListener((data) => {
      const rawText = this.editor.getText();
      if (!this.overlay && this.editor.isShowingAutocomplete() && matchesKey(data, "enter") && /^\/\S*$/u.test(rawText)) {
        const before = rawText.trim();
        this.editor.handleInput("\t");
        const command = this.editor.getText().trim().split(/\s+/u)[0];
        if (before === "/" && command === "/clear") {
          this.setEditorText("");
          void this.submit("/");
          return { consume: true };
        }
        if (
          isSkillInvocationText(command ?? "")
          || TUI_SLASH_COMMANDS.find((entry) => entry.name === command)?.requiresArgs
          || (command && DESTRUCTIVE_AUTOCOMPLETE_COMMANDS.has(command) && before !== command)
        ) {
          this.ui.requestRender();
          return { consume: true };
        }
      }
      if (this.editor.isShowingAutocomplete() && matchesKey(data, "escape")) {
        this.dismissAutocomplete();
        return { consume: true };
      }
      return this.handleGlobalKey(data);
    });
    this.ui.start();

    await this.ensureRuntimeStarted();
    if (this.exiting) return this.exitSummary;
    this.refreshChrome();

    await new Promise<void>((resolve) => {
      this.resolveExit = resolve;
    });
    return this.exitSummary;
  }

  private ensureRuntimeStarted(): Promise<void> {
    if (this.exiting) return Promise.resolve();
    if (this.startRuntimePromise) return this.startRuntimePromise;
    if (this.runtime) return Promise.resolve();
    this.startRuntimePromise ??= this.startRuntime().finally(() => {
      this.startRuntimePromise = undefined;
    });
    return this.startRuntimePromise;
  }

  private async startRuntime(): Promise<void> {
    try {
      let runtime = await connectOrSpawnRuntimeHost(this.workspaceRoot, {
        workspaceRoot: this.workspaceRoot,
        configDir: globalConfigDir(),
        sessionId: this.initialSession,
        resumeInterrupted: false,
        clientId: `tui-${process.pid}`,
        surface: "tui"
      });
      if (!runtime) throw new Error("Runtime Host is unavailable.");
      if (this.exiting) { await runtime.close(); return; }
      this.runtime = runtime;
      await runtime.waitForReady();
      if (this.exiting) return;
      this.startupError = undefined;
      try {
        const skills = await runtime.listSkills().catch(() => [] as SkillDefinition[]);
        this.setAutocompleteProvider(skills, this.workspaceRoot);
      } catch {
        this.setAutocompleteProvider([], this.workspaceRoot);
      }
      if (this.exiting) return;

      if ((this.launchMode === "new" || this.launchMode === "resume-picker")
        && this.initialSession === undefined
        ) {
        await this.restartRuntimeForNewChat();
        runtime = this.runtime;
      }
      if (this.exiting) return;
      this.runtimeSnapshot = runtime.getSnapshot();
      const { info, permissionMode } = this.runtimeSnapshot;
      this.permissionMode = permissionMode;
      this.thinking = info.thinking;
      this.confirmedModel = modelPresentationFromInfo(info);
      this.editor.borderColor = theme.thinkingBorder(this.thinking);

      void readGitBranch(info.workspaceRoot).then((branch) => {
        this.gitBranch = branch;
        this.refreshChrome();
      });
      void loadInputHistory(info.workspaceRoot)
        .then((history) => {
          for (const entry of history.slice(-100)) this.editor.addToHistory(entry);
        })
        .catch((error) => this.notify(`读取输入历史失败：${describeError(error)}`));

      this.subscribeRuntime(runtime);
      this.dispatch({
        type: "session.started",
        sessionId: info.sessionId,
        sessionFile: info.sessionFile,
        cwd: info.workspaceRoot,
        provider: info.provider,
        modelLabel: info.modelLabel,
        reasoningLabel: info.reasoningLabel
      });
      if (this.initialSession) await this.resumeSession(this.initialSession);
      if (this.launchMode === "resume-picker" && this.initialSession === undefined) await this.showSessionPicker();
      void this.refreshContextUsage();
      void this.refreshUsage();
    } catch (error) {
      const failedRuntime = this.runtime;
      this.runtime = undefined;
      this.runtimeSnapshot = undefined;
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      this.ownedSessionIds.clear();
      await failedRuntime?.close().catch(() => undefined);
      if (this.exiting) return;
      this.startupError = describeError(error);
      this.setAutocompleteProvider([], this.workspaceRoot);
      this.notify(`TUI startup failed: ${describeError(error)}`);
    }
  }

  private subscribeRuntime(runtime: RuntimeHostClient): void {
    this.unsubscribe?.();
    if (this.exiting) {
      this.unsubscribe = undefined;
      return;
    }
    this.syncMcpStatus(runtime);
    this.unsubscribe = runtime.subscribe((update) => {
      if (this.exiting || this.runtime !== runtime) return;
      this.runtimeSnapshot = update.snapshot;
      this.syncMcpStatus(runtime);
      if (update.event?.type === "permission.resolved") {
        const attempt = this.permissionAnswers.get(update.event.requestId);
        if (attempt?.request.sessionId === update.event.sessionId && attempt.request.runId === update.event.runId) {
          this.permissionAnswers.delete(update.event.requestId);
        }
      }
      if (update.event) {
        if (update.event.type === "assistant.delta") {
          this.enqueueAssistantDelta(update.event);
        } else {
          this.flushPendingDelta();
          this.dispatch(update.event);
          if (update.event.type === "context.updated") this.applyLiveContextUsage(update.event);
        }
      }
      else if (update.snapshot.state.kind === "maintenance") {
        this.flushPendingDelta();
        this.dispatch({ type: "maintenance.started" });
      }
      else {
        this.syncPermissionDialog();
        this.refreshChrome();
      }
      if (isTerminalRunEvent(update.event)) {
        void this.refreshContextUsage();
        void this.refreshUsage();
      }
    });
  }

  private syncMcpStatus(runtime: RuntimeHostClient): void {
    const revision = this.runtimeSnapshot?.resourceReadiness?.revision;
    if (this.mcpStatusRuntime === runtime && this.mcpStatusRevision === revision) return;
    this.mcpStatusRuntime = runtime;
    this.mcpStatusRevision = revision;
    if (this.mcpStatusRefresh) return;
    if (this.runtimeSnapshot?.resourceReadiness?.state === "loading") {
      this.status.setMcpStatus({ message: "MCP loading…", loading: true, tone: "accent" });
    }
    this.mcpStatusRefresh = (async () => {
      while (!this.exiting && this.runtime) {
        const target = this.runtime;
        const targetRevision = this.mcpStatusRevision;
        try {
          const servers = await target.mcpStatus();
          if (this.exiting) return;
          if (this.runtime !== target || this.mcpStatusRevision !== targetRevision) continue;
          const presentation = this.mcpStatusTracker.update(servers);
          this.status.setMcpStatus(presentation.indicator);
          for (const message of presentation.notifications) this.notify(message);
        } catch (error) {
          if (this.exiting) return;
          if (this.runtime !== target || this.mcpStatusRevision !== targetRevision) continue;
          this.status.setMcpStatus({ message: "MCP status unavailable · /mcp", loading: false, tone: "warning" });
          this.notify(`读取 MCP 状态失败：${describeError(error)}`);
        }
        return;
      }
    })().finally(() => { this.mcpStatusRefresh = undefined; });
  }

  private async restartRuntimeForNewChat(isolation?: "shared" | "worktree"): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) throw new Error("TUI runtime is not ready.");
    await runtime.startDraft(isolation);
    this.runtimeSnapshot = runtime.getSnapshot();
  }

  private announceCurrentSession(): void {
    const runtime = this.runtime;
    if (!runtime) return;
    const info = runtime.getSnapshot().info;
    this.confirmedModel = modelPresentationFromInfo(info);
    this.dispatch({
      type: "session.started",
      sessionId: info.sessionId,
      sessionFile: info.sessionFile,
      cwd: info.workspaceRoot,
      provider: info.provider,
      modelLabel: info.modelLabel,
      reasoningLabel: info.reasoningLabel
    });
  }

  private async startNewChat(isolation?: "shared" | "worktree"): Promise<void> {
    try {
      await this.restartRuntimeForNewChat(isolation);
      this.clearSessionWriterConflict();
      this.chatContainer.reset();
      this.dispatch({ type: "transcript.replaced", items: [], viewingSessionId: this.runtimeSnapshot?.info.sessionId });
      this.announceCurrentSession();
      this.setEditorText("");
      await this.refreshContextUsage();
      await this.refreshUsage();
      this.notify("New chat started.");
    } catch (error) {
      this.showCommandResult("New chat", describeError(error));
    }
  }

  private async openCurrentSessionInDesktop(): Promise<void> {
    const info = this.runtime?.getSnapshot().info;
    if (!info) return;
    try {
      await openDesktopSession(info.workspaceRoot, info.sessionId);
      this.notify("已将当前会话交给 Biny Desktop。");
    } catch (error) {
      this.showCommandResult("Desktop", describeError(error));
    }
  }

  private setAutocompleteProvider(skills: readonly Pick<SkillDefinition, "name" | "description">[], workspaceRoot: string): void {
    this.skills = skills;
    const provider = new CombinedAutocompleteProvider(
      [
        ...TUI_AUTOCOMPLETE_COMMANDS.map((command) => ({
          name: command.name.replace(/^\//, ""),
          description: command.description
        })),
        ...skillSlashCommandItems(skills)
      ],
      workspaceRoot
    );
    this.editor.setAutocompleteProvider(provider);
  }

  private enqueueAssistantDelta(event: Extract<AgentHostEvent, { type: "assistant.delta" }>): void {
    const previous = this.pendingDeltaEvent;
    if (previous && previous.sessionId === event.sessionId && previous.runId === event.runId) {
      this.pendingDeltaEvent = { ...previous, content: previous.content + event.content };
    } else {
      if (previous) this.flushPendingDelta();
      this.pendingDeltaEvent = event;
    }
    if (!this.deltaFlushTimer) {
      // 合并高频流式文本片段，避免每个 token 全量重排 Markdown 和重复请求渲染。
      this.deltaFlushTimer = setTimeout(() => {
        this.deltaFlushTimer = undefined;
        this.flushPendingDelta();
      }, 33);
    }
  }

  private flushPendingDelta(): void {
    if (this.deltaFlushTimer) {
      clearTimeout(this.deltaFlushTimer);
      this.deltaFlushTimer = undefined;
    }
    const event = this.pendingDeltaEvent;
    if (!event) return;
    this.pendingDeltaEvent = undefined;
    this.dispatch(event);
  }

  private dispatch(event: Parameters<typeof tuiReducer>[1]): void {
    if (event.type === "skill_extraction.updated" && event.stage === "done" && event.skillName) {
      this.notify(`${event.updated ? "已更新技能" : "已提取新技能"} ${event.skillName}，下一回合可用。`);
    }
    const nextState = tuiReducer(this.state, event);
    if (nextState === this.state && (event.type === "reasoning.delta" || event.type === "tool.input" || event.type === "context.updated" || event.type === "preparation.updated")) return;
    const transcriptChanged = nextState.transcript !== this.state.transcript;
    this.state = nextState;
    this.syncPermissionDialog();
    if (transcriptChanged) this.chatContainer.sync(this.state.transcript);
    this.refreshChrome();
  }

  private notify(content: string): void {
    this.dispatch({ type: "system.message", content });
  }

  private refreshChrome(): void {
    if (this.exiting) return;
    const status = runtimeStatus(this.runtimeSnapshot);
    this.status.setState(status, this.state.turnStartedAt, this.state.lastWorkedMs, false);
    this.status.setQueuedCount(this.runtimeSnapshot?.queuedMessages?.length ?? 0);
    this.status.setGoal(this.runtimeSnapshot?.sessionGoal);
    this.footer.setData(this.footerData());
    this.ui.requestRender();
  }

  private footerData(): Parameters<FooterComponent["setData"]>[0] {
    return {
      cwd: this.state.cwd,
      sessionId: this.state.sessionId,
      viewingSessionId: this.state.viewingSessionId,
      gitBranch: this.gitBranch,
      modelLabel: this.state.modelLabel,
      thinkingLabel: this.state.reasoningLabel,
      permissionMode: this.permissionMode,
      ...this.contextUsage,
      cacheHitRate: this.cacheHitRate,
      sessionCacheHitRate: this.sessionCacheHitRate,
      status: runtimeStatus(this.runtimeSnapshot)
    };
  }

  private async refreshContextUsage(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const sessionId = runtime.getSnapshot().info.sessionId;
    try {
      const context = await runtime.contextStatus();
      if (runtime.getSnapshot().info.sessionId !== sessionId) return;
      this.contextUsage = footerUsageFromBudget(context.budget);
      this.refreshChrome();
    } catch {}
  }

  private applyLiveContextUsage(event: Extract<AgentHostEvent, { type: "context.updated" }>): void {
    const sessionId = this.runtime?.getSnapshot().info.sessionId;
    if (sessionId !== undefined && event.sessionId !== sessionId) return;
    this.contextUsage = footerUsageFromBudget(event.context.budget);
    this.refreshChrome();
  }

  private async refreshUsage(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const sessionId = runtime.getSnapshot().info.sessionId;
    try {
      const summary: UsageSummary = (await runtime.usage()).summary;
      if (runtime.getSnapshot().info.sessionId !== sessionId) return;
      const rates = readReportedCacheRates(summary) ?? summary;
      this.cacheHitRate = rates.latestCacheHitRate;
      this.sessionCacheHitRate = rates.sessionCacheHitRate;
      this.refreshChrome();
    } catch {}
  }

  submit(text: string, attachments = this.pendingAttachments): Promise<void> {
    const value = text.trim();
    if (isSlashCommandSubmission(value) && !isSkillInvocationText(value)) {
      const [cmdName = ""] = value.replace(/^\/+/, "/").split(/\s+/u);
      if (!NON_HISTORY_COMMANDS.has(cmdName)) {
        this.editor.addToHistory(value);
        void appendInputHistory(this.workspaceRoot, value)
          .catch((error) => this.notify(`写入输入历史失败：${describeError(error)}`));
      }
      return this.handleSlashCommand(value).catch((error) => this.dispatch({ type: "error.message", message: describeError(error) }));
    }
    this.setPendingAttachments([]);
    const submission = this.promptSubmissionQueue.then(() => this.submitPrompt(text, attachments));
    this.promptSubmissionQueue = submission.catch((error) => {
      this.restoreSubmittedInput(text, attachments);
      this.dispatch({ type: "error.message", message: describeError(error) });
    });
    return this.promptSubmissionQueue;
  }

  private async submitPrompt(text: string, attachments: AgentAttachment[]): Promise<void> {
    if (!text.trim() && !attachments.length) return;
    await this.ensureRuntimeStarted();
    const runtime = this.runtime;
    if (!runtime) {
      this.restoreSubmittedInput(text, attachments);
      this.notify(this.startupError
        ? `Runtime 尚未就绪：${this.startupError}。消息已保留在输入框，可稍后重试或 /exit 退出。`
        : "Runtime 尚未就绪，无法发送消息。");
      this.ui.requestRender();
      return;
    }
    const sessionId = runtime.getSnapshot().info.sessionId;
    const pendingModelSwitch = this.modelSwitchPromise;
    if (pendingModelSwitch) {
      try {
        await pendingModelSwitch;
      } catch {
        this.restoreSubmittedInput(text, attachments);
        return;
      }
    }
    const prompt = text;
    try {
      await this.ensureSessionWriteAccess(sessionId);
      if (runtimeIsBusy(runtime.getSnapshot(sessionId))) {
        const queued = await runtime.queueRunMessageForSession(sessionId, prompt, "queue", attachments);
        if (!queued.accepted) throw errorFromHostOperation(queued);
        this.notify("消息已加入待发送队列，将在当前任务结束后继续处理。");
      } else {
        const accepted = await runtime.submitRunForSession(sessionId, prompt, attachments);
        if (!accepted.accepted) throw errorFromHostOperation(accepted);
      }
      if (prompt.trim()) {
        this.editor.addToHistory(prompt);
        void appendInputHistory(this.workspaceRoot, prompt)
          .catch((error) => this.notify(`写入输入历史失败：${describeError(error)}`));
      }
    } catch (error) {
      if (isSessionWriterConflictError(error)) {
        await this.showSessionWriterConflict(error);
        this.restoreSubmittedInput(text, attachments);
        return;
      }
      this.restoreSubmittedInput(text, attachments);
      this.dispatch({ type: "error.message", message: describeError(error) });
    } finally {
      void this.refreshContextUsage();
    }
  }

  private handleGlobalKey(data: string): { consume?: boolean } | undefined {
    const busy = runtimeIsBusy(this.runtimeSnapshot);

    if (matchesKey(data, "ctrl+c")) {
      const now = Date.now();
      if (this.overlay) {
        if (ctrlCAction(this.lastCtrlCAt, now) === "exit") {
          this.lastCtrlCAt = 0;
          void this.exit();
          return { consume: true };
        }
        this.lastCtrlCAt = now;
        return undefined;
      }
      if (busy) {
        this.lastCtrlCAt = 0;
        this.dismissAutocomplete();
        this.runtime?.cancelCurrentRun("interrupted");
        return { consume: true };
      }
      const hasDraft = this.editor.getExpandedText().length > 0 || this.pendingAttachments.length > 0;
      if (hasDraft) {
        this.lastCtrlCAt = 0;
        this.setEditorText("");
        this.setPendingAttachments([]);
        return { consume: true };
      }
      if (ctrlCAction(this.lastCtrlCAt, now) === "exit") {
        this.lastCtrlCAt = 0;
        void this.exit();
      } else {
        this.lastCtrlCAt = now;
        this.status.showExitHint(ctrlCExitWindowMs);
      }
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+d") && !this.overlay && !busy && !this.sessionWriterConflict
      && this.editor.getExpandedText() === "" && this.pendingAttachments.length === 0) {
      const now = Date.now();
      if (ctrlCAction(this.lastCtrlCAt, now) === "exit") {
        this.lastCtrlCAt = 0;
        void this.exit();
      } else {
        this.lastCtrlCAt = now;
        this.status.showExitHint(ctrlCExitWindowMs);
      }
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+l") && !this.overlay) {
      this.ui.requestRender(true);
      return { consume: true };
    }
    if (this.sessionWriterConflict) {
      const lower = data.toLowerCase();
      if (matchesKey(data, "enter") || lower === "r" || lower === "s" || lower === "n" || matchesKey(data, "escape")) {
        this.sessionWriterConflictView?.handleInput(data);
      }
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+s") && busy && !this.overlay) {
      this.dismissAutocomplete();
      void this.steerCurrentInput();
      return { consume: true };
    }
    if (matchesKey(data, "escape")) {
      if (this.overlay) return undefined;
      if (busy) {
        this.runtime?.cancelCurrentRun("interrupted");
        return { consume: true };
      }
      return undefined;
    }
    if (this.overlay) return undefined;
    if (matchesKey(data, "backspace") && this.editor.getExpandedText() === "" && this.pendingAttachments.length > 0) {
      const removed = this.pendingAttachments.at(-1);
      this.setPendingAttachments(this.pendingAttachments.slice(0, -1));
      if (removed) this.notify(`已移除附件：${removed.name}`);
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+o")) {
      const candidates = [...this.state.transcript.committed, ...this.state.transcript.active].reverse();
      for (const item of candidates) {
        if (item.kind !== "tool" && item.kind !== "card") continue;
        const component = this.chatContainer.componentFor(item.id);
        if (component instanceof ToolExecutionComponent) {
          this.dismissAutocomplete();
          component.toggleDetails();
          this.ui.requestRender();
          return { consume: true };
        }
        if (component instanceof CardComponent && component.toggleDetails()) {
          this.dismissAutocomplete();
          this.ui.requestRender();
          return { consume: true };
        }
      }
    }
    const isClipboardPaste = process.platform === "win32" ? matchesKey(data, "alt+v") : matchesKey(data, "ctrl+v");
    if (isClipboardPaste) {
      this.dismissAutocomplete();
      void this.pasteClipboard();
      return { consume: true };
    }
    return undefined;
  }

  private async steerCurrentInput(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const sessionId = runtime.getSnapshot().info.sessionId;
    const text = this.editor.getExpandedText();
    if (!text.trim() && !this.pendingAttachments.length) return;
    if (isSlashCommandSubmission(text.trim()) && !isSkillInvocationText(text.trim())) {
      this.notify("斜杠命令不能通过 Ctrl+S 插话发送给模型，请按 Enter 执行或清空后输入指令。");
      return;
    }
    const prompt = text;
    const attachments = this.pendingAttachments;
    let inputTaken = false;
    try {
      const undo = editorSubmissionUndo(this.editor);
      this.setEditorText("");
      this.setPendingAttachments([]);
      inputTaken = true;
      undo.clear();
      await this.ensureSessionWriteAccess(sessionId);
      const queued = await runtime.queueRunMessageForSession(sessionId, prompt, "steer", attachments);
      if (!queued.accepted) throw errorFromHostOperation(queued);
      if (prompt.trim()) {
        this.editor.addToHistory(prompt);
        void appendInputHistory(this.workspaceRoot, prompt)
          .catch((error) => this.notify(`写入输入历史失败：${describeError(error)}`));
      }
      this.notify("消息已加入 steer 队列，将在当前模型步骤和工具批次结束后处理。");
    } catch (error) {
      if (inputTaken) this.restoreSubmittedInput(text, attachments);
      if (isSessionWriterConflictError(error)) {
        await this.showSessionWriterConflict(error);
        return;
      }
      this.dispatch({ type: "error.message", message: describeError(error) });
    }
  }

  private async ensureSessionWriteAccess(sessionId: string): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;

    await runtime.ensureSession({ sessionId, writeIntent: true, focus: false });
    this.ownedSessionIds.add(sessionId);
  }

  private async pasteClipboard(): Promise<void> {
    try {
      const pasted = await pasteTuiClipboard(this.workspaceRoot);
      if (pasted.kind === "image") {
        this.setPendingAttachments([...this.pendingAttachments, pasted.attachment]);
        this.notify(`已附加 [Image #${String(this.pendingAttachments.length)}]。按 Enter 发送。`);
        return;
      }
      if (pasted.kind === "text") {
        this.editor.insertTextAtCursor(pasted.text);
        this.ui.requestRender();
        return;
      }
      this.notify("剪贴板中没有可读取的图片或文本。");
    } catch (error) {
      this.notify(`读取剪贴板失败：${describeError(error)}`);
    }
  }

  private setPendingAttachments(attachments: AgentAttachment[]): void {
    this.pendingAttachments = attachments;
    this.pendingAttachmentsView.setAttachments(attachments);
    this.ui.requestRender();
  }

  private setEditorText(text: string): void {
    this.editor.setText(text);
  }

  private restoreSubmittedInput(text: string, attachments: AgentAttachment[]): void {
    const draft = this.editor.getExpandedText();
    this.setEditorText([text, draft].filter(Boolean).join("\n"));
    this.setPendingAttachments([...attachments, ...this.pendingAttachments]);
  }

  private dismissAutocomplete(): void {
    if (!this.editor.isShowingAutocomplete()) return;
    this.editor.handleInput("\x1b");
    this.ui.requestRender();
  }

  private showOverlay(component: Container, options?: {
    maxHeight?: `${number}%`;
    placement?: "below_editor";
  }): void {
    this.dismissAutocomplete();
    this.closeOverlay();
    const maxHeight = options?.maxHeight ?? "70%";
    const row = options?.placement === "below_editor"
      ? selectDialogRow(
        this.ui.render(this.ui.terminal.columns).length,
        Math.min(
          component.render(this.ui.terminal.columns).length,
          Math.max(1, Math.floor(this.ui.terminal.rows * Number.parseFloat(maxHeight) / 100))
        ),
        this.ui.terminal.rows,
        this.footer.render(this.ui.terminal.columns).length + 1
      )
      : undefined;
    this.overlay = this.ui.showOverlay(component, {
      width: "100%",
      anchor: row === undefined ? "bottom-center" : undefined,
      row,
      maxHeight
    });
    this.overlay.focus();
  }

  private closeOverlay(): void {
    this.overlay?.hide();
    this.overlay = undefined;
    this.permissionDialog = undefined;
    this.permissionDialogRequestId = undefined;
    this.permissionDialogRuntime = undefined;
    this.ui.setFocus(this.editor);
    this.ui.requestRender();
  }

  private showCommandResult(title: string, content: string, command = ""): void {
    this.dispatch({ type: "command.card", command, title, data: buildTextCard(title, content) });
  }

  private showSelect(options: {
    title: string;
    items: SelectItem[];
    selectedIndex?: number;
    hint?: string;
    searchable?: boolean;
    onSelect: (item: SelectItem) => void;
    onCancel?: () => void;
  }): void {
    const dialog = new SelectDialog({
      title: options.title,
      items: options.items,
      selectedIndex: options.selectedIndex,
      hint: options.hint,
      searchable: options.searchable,
      maxVisible: Math.max(4, Math.floor(this.ui.terminal.rows * 0.4)),
      onSelect: (item) => {
        this.closeOverlay();
        options.onSelect(item);
      },
      onCancel: () => {
        this.closeOverlay();
        options.onCancel?.();
      }
    });
    this.showOverlay(dialog, { placement: "below_editor" });
  }

  private syncPermissionDialog(): void {
    const runtime = this.runtime;
    if (!runtime) return;
    const pending = pendingPermission(this.runtimeSnapshot);
    const sessionId = this.runtimeSnapshot?.info.sessionId;
    for (const [requestId, attempt] of this.permissionAnswers) {
      if (attempt.runtime === runtime && attempt.request.sessionId === sessionId && pending?.requestId !== requestId) {
        this.permissionAnswers.delete(requestId);
      }
    }
    if (!pending) {
      if (this.permissionDialog) this.closeOverlay();
      return;
    }
    if (!runtime) return;
    if (this.permissionAnswers.has(pending.requestId)) {
      if (this.permissionDialog) this.closeOverlay();
      return;
    }
    if (this.permissionDialog) {
      if (pending.requestId !== this.permissionDialogRequestId || runtime !== this.permissionDialogRuntime) {
        this.closeOverlay();
      } else {
        this.permissionDialog.setDetailsExpanded(this.state.permissionDetailsExpanded);
        return;
      }
    }
    const request = { ...pending, request: { ...pending.request } };
    const dialog = new PermissionDialog(
      request.request,
      (choice, denialReason) => {
        if (this.permissionDialog !== dialog) return;
        void this.answerPermission(runtime, request, choice, denialReason);
      },
      () => {
        this.dispatch({ type: "permission.details.toggled" });
      },
      () => Math.max(10, this.ui.terminal.rows - 4)
    );
    dialog.setDetailsExpanded(this.state.permissionDetailsExpanded);
    this.showOverlay(dialog, { maxHeight: "100%" });
    this.permissionDialog = dialog;
    this.permissionDialogRequestId = pending.requestId;
    this.permissionDialogRuntime = runtime;
  }

  private isCurrentPermission(runtime: RuntimeHostClient, request: PendingPermissionSnapshot): boolean {
    const pending = pendingPermission(this.runtimeSnapshot);
    return !this.exiting && this.runtime === runtime
      && this.runtimeSnapshot?.info.sessionId === request.sessionId
      && pending?.sessionId === request.sessionId
      && pending.runId === request.runId
      && pending.requestId === request.requestId;
  }

  private async answerPermission(
    runtime: RuntimeHostClient,
    request: PendingPermissionSnapshot,
    choice: PermissionChoice,
    denialReason?: string
  ): Promise<void> {
    if (!this.isCurrentPermission(runtime, request)) return;
    if (this.permissionAnswers.has(request.requestId)) return;
    const attempt: PermissionAnswerAttempt = { runtime, request, state: "pending" };
    this.permissionAnswers.set(request.requestId, attempt);
    this.closeOverlay();
    const result = permissionChoiceToResult(choice, request.request, denialReason);
    try {
      const response = await runtime.answerPermissionRequest(request.requestId, result, request.sessionId);
      if (!response.accepted) {
        if (this.permissionAnswers.get(request.requestId) !== attempt) return;
        this.permissionAnswers.delete(request.requestId);
        if (this.isCurrentPermission(runtime, request)) {
          this.dispatch({ type: "error.message", message: describeError(errorFromHostOperation(response)) });
        }
        return;
      }
      attempt.state = "accepted";
    } catch (error) {
      if (this.permissionAnswers.get(request.requestId) !== attempt) return;
      attempt.state = "uncertain";
      if (this.isCurrentPermission(runtime, request)) {
        this.dispatch({ type: "error.message", message: `授权答复结果尚未确认：${describeError(error)}。请等待宿主状态更新，或取消当前任务。` });
      }
    }
  }

  private async handleSlashCommand(value: string): Promise<void> {
    let runtime = this.runtime;
    const [command = "", ...args] = value.trim().replace(/^\/+/, "/").split(/\s+/);

    if (command === "/") {
      this.showSelect({
        title: "Commands",
        items: TUI_SLASH_COMMANDS.map((entry) => ({
          value: entry.name,
          label: entry.name,
          description: entry.description
        })),
        hint: "↑↓ navigate · enter run · esc/ctrl+c cancel",
        onSelect: (item) => {
          if (TUI_SLASH_COMMANDS.find((entry) => entry.name === item.value)?.requiresArgs) {
            this.setEditorText(`${item.value} `);
            this.ui.requestRender();
          } else void this.submit(item.value);
        }
      });
      return;
    }

    if (command === "/help") {
      const shortcuts = [
        "Enter                发送消息（运行中按 Enter 加入队列）",
        "Shift+Enter / Ctrl+J 换行",
        "Ctrl+S               运行中插话（补充本轮指令）",
        "Esc                  中断当前运行 / 关闭弹层",
        "Ctrl+O               展开/收起最近的工具或卡片详情",
        process.platform === "win32" ? "Alt+V                粘贴剪贴板图片或文本" : "Ctrl+V               粘贴剪贴板图片或文本",
        "Ctrl+L               刷新重绘终端界面",
        "Ctrl+C (两次) / /exit 退出 Biny"
      ].join("\n");
      const commands = TUI_SLASH_COMMANDS.map((entry) => `${entry.name.padEnd(14)} ${entry.description}`).join("\n");
      this.showCommandResult("Help", `快捷键：\n${shortcuts}\n\n命令（输入 / 打开交互选择器）：\n${commands}`, "/help");
      return;
    }

    if (command === "/exit" || command === "/quit") {
      await this.exit();
      return;
    }

    if (command === "/clear") {
      this.dispatch({ type: "transcript.replaced", items: [] });
      this.chatContainer.reset();
      this.ui.requestRender();
      return;
    }

    if (command === "/theme") {
      const names = availableThemes();
      const apply = (name: string): void => {
        setTheme(name);
        this.editor.borderColor = theme.thinkingBorder(this.thinking);
        this.ui.invalidate();
        this.ui.requestRender();
      };
      if (args.length) {
        if (args.length !== 1 || !names.includes(args[0]!)) this.notify("Usage: /theme dark|light");
        else apply(args[0]!);
      } else {
        this.showSelect({
          title: "Terminal theme",
          items: names.map((name) => ({ value: name, label: name === "dark" ? "Dark" : "Light" })),
          selectedIndex: names.indexOf(getTheme().name),
          onSelect: (item) => apply(item.value)
        });
      }
      return;
    }

    if (!runtime || this.startRuntimePromise) {
      await this.ensureRuntimeStarted();
      runtime = this.runtime;
      if (!runtime) {
        this.notify(this.startupError
          ? `Runtime 尚未就绪，${command} 暂不可用：${this.startupError}`
          : `Runtime 尚未就绪，${command} 暂不可用。`);
        return;
      }
    }

    if (command === "/new") {
      if (args.length > 1 || args.length === 1 && args[0] !== "--isolated") {
        this.showCommandResult("New chat", "Usage: /new [--isolated]");
        return;
      }
      await this.startNewChat(args[0] === "--isolated" ? "worktree" : "shared");
      return;
    }

    if (command === "/app") {
      await this.openCurrentSessionInDesktop();
      return;
    }

    if (command === "/model") {
      await this.handleModelCommand(args);
      return;
    }

    if (command === "/skills") {
      if (!this.skills.length) {
        this.showCommandResult("Skills", "No skills available in this workspace.", value);
        return;
      }
      this.showSelect({
        title: "Skills",
        searchable: true,
        items: skillSlashCommandItems(this.skills).map((skill) => ({
          value: `/${skill.name}`, label: `/${skill.name}`, description: skill.description
        })),
        hint: "↑↓ navigate · enter insert · esc/ctrl+c cancel",
        onSelect: (item) => {
          const draft = this.editor.getExpandedText();
          this.setEditorText(`${item.value} ${draft}`);
          this.ui.requestRender();
        }
      });
      return;
    }

    if (command === "/subagent" && args.length === 0) {
      this.showSelect({
        title: "Subagents",
        items: [
          { value: "/subagent status", label: "Tasks", description: "Show submitted tasks and their status" },
          { value: "/subagent agents", label: "Agents", description: "Show available named agents" },
          { value: "/subagent start ", label: "Start a task", description: "Write a task before starting it" },
          { value: "/subagent cancel ", label: "Cancel a task", description: "Enter the task ID from task details" }
        ],
        onSelect: (item) => {
          if (item.value.endsWith(" ")) this.setEditorText(item.value);
          else void this.submit(item.value);
        }
      });
      return;
    }

    if (command === "/memories") {
      await this.handleMemoriesCommand(args);
      return;
    }

    if (command === "/sessions") {
      await this.showRuntimeSessionPicker();
      return;
    }

    if (command === "/worktree") {
      await this.handleWorktreeCommand(args);
      return;
    }

    if (command === "/resume" && !args[0]) {
      await this.showSessionPicker();
      return;
    }

    if (command === "/resume") {
      await this.resumeSession(args[0] ?? "");
      return;
    }

    if (command === "/fork") {
      const upTo = args[1] === undefined ? undefined : Number.parseInt(args[1], 10);
      if (args[1] !== undefined && !Number.isSafeInteger(upTo)) {
        this.showCommandResult("Fork", "Usage: /fork [session] [upToEvent]");
        return;
      }
      const forked = await runtime.forkSession(args[0], upTo);
      this.showCommandResult("Fork", `Forked ${forked.sourceSessionId} at ${String(forked.events)} event(s) into ${forked.sessionId}\n${forked.filePath}`);
      return;
    }

    if (command === "/permissions") {
      if (runtimeIsBusy(this.runtimeSnapshot)) {
        this.notify("当前任务仍在运行，请先取消后再修改权限设置。");
        return;
      }
      if (args.length === 0) {
        this.showPermissionModePicker();
        return;
      }
      const result = await runtime.runPermissionCommand(args);
      this.showCommandResult("Permissions", result);
      this.permissionMode = runtime.getSnapshot().permissionMode;
      this.refreshChrome();
      return;
    }

    if (command === "/automation" && args[0]?.toLowerCase() === "run") {
      const automationId = args[1]?.trim();
      if (!automationId) {
        this.notify("Usage: /automation run <automation-id>");
        return;
      }
      const fire = await runtime.automationRun(automationId);
      if (typeof fire !== "object" || fire === null || !("status" in fire) || typeof fire.status !== "string") {
        throw new Error("Automation run status is unavailable.");
      }
      const error = "error" in fire && typeof fire.error === "string" ? `\n${fire.error}` : "";
      this.showCommandResult("Automation", `Run ${fire.status}${error}`, value);
      return;
    }

    const sessionId = runtime.getSnapshot().info.sessionId;
    const sharedResult = await runtime.executeCommand(value, "tui");
    if (this.runtime !== runtime || runtime.getSnapshot().info.sessionId !== sessionId) return;
    if (sharedResult) {
      if (sharedResult.sessionGoal) {
        this.runtimeSnapshot = runtime.getSnapshot();
        this.refreshChrome();
        if (sharedResult.sessionGoal.action !== "get") {
          if (sharedResult.sessionGoal.action === "clear") this.notify("Goal cleared.");
          return;
        }
      }
      if (sharedResult.card) {
        this.dispatch({
          type: "command.card",
          command: value,
          title: sharedResult.card.title,
          data: sharedResult.card
        });
      } else {
        this.showCommandResult(sharedResult.title, sharedResult.content, value);
      }
      if (command === "/compact") await this.refreshContextUsage();
      return;
    }

    this.notify(`Unknown command: ${command}. Type / to see the list.`);
  }

  private async handleModelCommand(args: string[]): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    if (args[0]) {
      this.applyModel(args[0], parseThinkingSelection(args[1]));
      return;
    }
    await runtime.refreshModel();
    const info = runtime.getSnapshot().info;
    const models = await runtime.listModels();
    const pickerModels = filterPickerModelChoices(models);
    if (pickerModels.length === 0) {
      this.showCommandResult("Select model", "当前没有可用模型。请在桌面端设置 > 模型供应商中配置并启用模型，或在终端导出对应 API Key（如 DEEPSEEK_API_KEY / OPENAI_API_KEY）并使用 `biny provider add` / `biny doctor` 检查后重试。");
      return;
    }
    this.showSelect({
      title: "Select model",
      hint: "↑↓ navigate · enter select · esc cancel",
      selectedIndex: Math.max(0, pickerModels.findIndex((model) => model.alias === info.modelAlias)),
      items: pickerModels.map((model) => ({
        value: model.alias,
        label: model.alias === info.modelAlias ? `${model.alias} ← current` : model.alias,
        description: `${model.provider}  ${model.description ?? model.model}`
      })),
      onSelect: (item) => {
        void this.selectModel(item.value)
          .catch((error: unknown) => this.notify(`切换模型失败：${describeError(error)}`));
      }
    });
  }

  private async handleMemoriesCommand(args: string[]): Promise<void> {
    const action = args[0]?.toLowerCase();
    if (action !== undefined) {
      if (!memoryPolicySelectOptions.some((option) => option.value === action)) {
        this.showCommandResult("Memories", "Usage: /memories [inherit|both|use|contribute|off]");
        return;
      }
      await this.applyChatMemoryPolicy(action as typeof memoryPolicySelectOptions[number]["value"]);
      return;
    }
    const state = await this.readPersonalizationState();
    const selected = memoryPolicyOptionForOverride(state);
    this.showSelect({
      title: "Chat memory policy",
      hint: "↑↓ navigate · enter select · esc cancel",
      selectedIndex: Math.max(0, memoryPolicySelectOptions.findIndex((option) => option.value === selected)),
      items: memoryPolicySelectOptions.map((option) => ({
        ...option,
        label: option.value === selected ? `${option.label} ← current` : option.label
      })),
      onSelect: (item) => {
        void this.applyChatMemoryPolicy(item.value as typeof memoryPolicySelectOptions[number]["value"]);
      }
    });
  }

  private async applyChatMemoryPolicy(
    policy: typeof memoryPolicySelectOptions[number]["value"]
  ): Promise<void> {
    const patch: ChatPersonalizationOverridePatch = policy === "inherit"
      ? { useMemories: "inherit", contributeMemories: "inherit" }
      : policy === "both"
        ? { useMemories: true, contributeMemories: true }
        : policy === "use"
          ? { useMemories: true, contributeMemories: false }
          : policy === "contribute"
            ? { useMemories: false, contributeMemories: true }
            : { useMemories: false, contributeMemories: false };
    await this.applyChatPersonalization(patch);
  }

  private async readPersonalizationState(): Promise<AgentPersonalizationState> {
    const runtime = this.runtime;
    if (!runtime) throw new Error("TUI runtime is not ready.");
    return await runtime.getPersonalizationState();
  }

  private async applyChatPersonalization(patch: ChatPersonalizationOverridePatch): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const sessionId = runtime.getSnapshot().info.sessionId;
    try {
      const state = await runtime.getPersonalizationState(sessionId);
      if (!state.catalogRevision) throw new Error("Chat personalization revision is unavailable.");
      const updated = await runtime.updateChatPersonalization(patch, state.catalogRevision, sessionId);
      const memory = memoryPolicyOptionForOverride(updated);
      this.notify(`Chat settings saved (memory ${memory}). They apply from the next root turn.`);
    } catch (error) {
      this.showCommandResult("Personalization", describeError(error));
    }
  }

  private async selectModel(alias: string): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const models = await runtime.listModels();
    const model = models.find((candidate) => candidate.alias === alias);
    if (!model) {
      this.showCommandResult("Model", `Unknown model alias: ${alias}`);
      return;
    }
    if (!model.efforts.length) {
      this.applyModel(alias, "off", model);
      return;
    }

    const current = runtime.getSnapshot().info;
    const currentThinking = selectedThinkingForModel(current.modelAlias, current.thinking, model);
    const options = modelThinkingOptions(model);
    this.showSelect({
      title: "Thinking Level",
      hint: "↑↓ navigate · enter select · esc back",
      selectedIndex: Math.max(0, options.findIndex((option) => option.value === currentThinking)),
      items: options.map((option) => ({
        value: option.value,
        label: option.label
      })),
      onSelect: (item) => {
        this.applyModel(alias, item.value as ThinkingSelection, model);
      },
      onCancel: () => {
        void this.handleModelCommand([]);
      }
    });
  }

  private applyModel(alias: string, thinking?: ThinkingSelection, model?: ModelChoice): void {
    const runtime = this.runtime;
    if (!runtime) return;
    const sessionId = runtime.getSnapshot().info.sessionId;
    const requestId = ++this.modelSwitchGeneration;
    const optimistic = modelPresentationFromChoice(
      alias,
      thinking ?? model?.defaultThinking ?? "off",
      model,
      this.state.provider
    );
    this.applyModelPresentation(optimistic);

    const request = this.modelSwitchQueue
      .catch(() => undefined)
      .then(async () => {
        const info = await runtime.switchModel(alias, thinking, sessionId);
        const confirmed = modelPresentationFromInfo(info);
        if (this.modelSwitchGeneration === requestId && runtime.getSnapshot().info.sessionId === sessionId) {
          this.confirmedModel = confirmed;
          this.applyModelPresentation(confirmed);
          this.notify(`Model changed to ${info.modelLabel} ${info.reasoningLabel.toLowerCase()}`);
        }
      });
    this.modelSwitchQueue = request.catch(() => undefined);
    this.modelSwitchPromise = request;
    void request.then(
      () => {
        if (this.modelSwitchGeneration === requestId) this.modelSwitchPromise = undefined;
      },
      (error: unknown) => {
        if (this.modelSwitchGeneration !== requestId) return;
        this.modelSwitchPromise = undefined;
        if (runtime.getSnapshot().info.sessionId !== sessionId) return;
        this.applyModelPresentation(this.confirmedModel ?? modelPresentationFromInfo(runtime.getSnapshot().info));
        this.showCommandResult("Model", `Model switch failed: ${describeError(error)}`);
      }
    );
  }

  private applyModelPresentation(presentation: ModelPresentation): void {
    this.thinking = presentation.thinking;
    this.editor.borderColor = theme.thinkingBorder(this.thinking);
    this.dispatch({
      type: "model.changed",
      provider: presentation.provider,
      modelLabel: presentation.modelLabel,
      reasoningLabel: presentation.reasoningLabel
    });
  }

  private showPermissionModePicker(): void {
    this.showSelect({
      title: "Select permission mode",
      hint: "↑↓ navigate · enter select · esc cancel",
      selectedIndex: Math.max(0, permissionModeOptions.findIndex((option) => option.mode === this.permissionMode)),
      items: permissionModeOptions.map((option) => ({
        value: option.mode,
        label: option.mode === this.permissionMode ? `${option.label} ← current` : option.label,
        description: option.description
      })),
      onSelect: (item) => {
        void this.applyPermissionMode(item.value as PermissionMode)
          .catch((error: unknown) => this.notify(`切换权限模式失败：${describeError(error)}`));
      }
    });
  }

  private async applyPermissionMode(mode: PermissionMode): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    await runtime.setPermissionMode(mode);
    this.permissionMode = mode;
    this.notify(formatPermissionModeChanged(mode));
  }

  private async showSessionPicker(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    const summaries = (await (runtime.listSessions()))
      .filter((summary) => summary.firstUserMessage.trim())
      .slice();
    if (!summaries.length) {
      this.showCommandResult("Sessions", "No sessions yet.");
      return;
    }
    const nowMs = Date.now();
    this.showSelect({
      title: "Resume session",
      hint: "↑↓ navigate · enter resume · esc cancel",
      items: summaries.map((summary) => ({
        value: summary.fileName.replace(/\.jsonl$/, ""),
        label: sessionLabel(summary, nowMs),
        description: sanitizeTerminalText(summary.firstUserMessage.replace(/\s+/g, " ")).slice(0, 80)
      })),
      onSelect: (item) => {
        void this.resumeSession(item.value)
          .catch((error: unknown) => this.notify(`恢复会话失败：${describeError(error)}`));
      }
    });
  }

  private async showRuntimeSessionPicker(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;

    const summaries = await runtime.listRuntimeSessions();
    if (!summaries.length) {
      this.showCommandResult("Runtime sessions", "No active Runtime Host sessions.");
      return;
    }
    let worktreeSessionIds: Set<string>;
    try {
      worktreeSessionIds = new Set((await runtime.worktreeList()).map((record) => record.sessionId));
    } catch (error) {
      this.showCommandResult("Runtime sessions", formatTuiWorktreeError(error));
      return;
    }
    const focusedSessionId = runtime.getFocusedSessionId();
    this.showSelect({
      title: "Runtime sessions",
      hint: "↑↓ navigate · enter focus · esc cancel",
      selectedIndex: Math.max(0, summaries.findIndex((summary) => summary.sessionId === focusedSessionId)),
      items: summaries.map((summary) => ({
        value: summary.sessionId,
        label: runtimeSessionLabel(summary, worktreeSessionIds.has(summary.sessionId)),
        description: summary.snapshot.permissionMode === "read-only" ? "read-only session" : "writable session"
      })),
      onSelect: (item) => {
        void this.focusRuntimeSession(item.value)
          .catch((error: unknown) => this.notify(`切换 session 失败：${describeError(error)}`));
      }
    });
  }

  private async handleWorktreeCommand(args: string[]): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;

    const action = args[0]?.toLowerCase();
    if (action !== undefined && action !== "list" && action !== "status" && action !== "merge" && action !== "remove") {
      this.showCommandResult("Worktrees", "Usage: /worktree [list|status|merge <session>|remove <session>]");
      return;
    }
    if (action === "merge" || action === "remove") {
      const requestedSession = args[1];
      if (!requestedSession) {
        this.showCommandResult("Worktrees", `Usage: /worktree ${action} <session>`);
        return;
      }
      let statuses: WorktreeStatusView[];
      try {
        statuses = await runtime.worktreeStatus();
      } catch (error) {
        this.showCommandResult("Worktrees", formatTuiWorktreeError(error));
        return;
      }
      const status = resolveWorktreeStatus(statuses, requestedSession);
      if (!status) {
        this.showCommandResult("Worktrees", `No unique worktree matches session ${requestedSession}.`);
        return;
      }
      await this.runWorktreeAction(status, action === "merge" ? "merge" : removeActionForStatus(status));
      return;
    }
    await this.showWorktreePicker();
  }

  private async showWorktreePicker(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;

    let statuses: WorktreeStatusView[];
    try {
      statuses = await runtime.worktreeStatus();
    } catch (error) {
      this.showCommandResult("Worktrees", formatTuiWorktreeError(error));
      return;
    }
    if (!statuses.length) {
      this.showCommandResult("Worktrees", "No isolated worktrees.");
      return;
    }
    this.showSelect({
      title: "Isolated worktrees",
      hint: "↑↓ navigate · enter inspect · esc cancel",
      items: statuses.map((status) => {
        const view = tuiWorktreeView(status);
        return {
          value: status.sessionId,
          label: `${shortSessionId(status.sessionId)} · ${view.label}`,
          description: view.detail
        };
      }),
      onSelect: (item) => {
        const status = statuses.find((candidate) => candidate.sessionId === item.value);
        if (!status) return;
        void this.showWorktreeActions(status)
          .catch((error: unknown) => this.notify(formatTuiWorktreeError(error)));
      }
    });
  }

  private async showWorktreeActions(status: WorktreeStatusView): Promise<void> {
    const view = tuiWorktreeView(status);
    if (!view.actions.length) {
      this.showCommandResult(`Worktree ${shortSessionId(status.sessionId)}`, `${view.label}\n${view.detail}`);
      return;
    }
    this.showSelect({
      title: `Worktree ${shortSessionId(status.sessionId)}`,
      hint: "↑↓ navigate · enter confirm · esc back",
      items: view.actions.map((action) => ({
        value: action,
        label: tuiWorktreeActionLabel(action),
        description: tuiWorktreeActionDescription(action)
      })),
      onSelect: (item) => {
        void this.runWorktreeAction(status, item.value as TuiWorktreeAction)
          .catch((error: unknown) => this.notify(formatTuiWorktreeError(error)));
      },
      onCancel: () => {
        void this.showWorktreePicker();
      }
    });
  }

  private async runWorktreeAction(status: WorktreeStatusView, action: TuiWorktreeAction): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;

    const view = tuiWorktreeView(status);
    if (!view.actions.includes(action)) {
      this.showCommandResult("Worktrees", `${view.label}\n${view.detail}`);
      return;
    }
    try {
      if (action === "merge") {
        await runtime.worktreeMerge(status.sessionId, { strategy: "merge", deleteAfter: true });
        this.notify(`Worktree ${shortSessionId(status.sessionId)} merged and cleaned.`);
      } else {
        await runtime.worktreeRemove(status.sessionId, action === "remove-branch");
        this.notify(`Worktree ${shortSessionId(status.sessionId)} cleaned.`);
      }
    } catch (error) {
      this.showCommandResult("Worktrees", formatTuiWorktreeError(error));
      return;
    }
    const focusedSessionId = runtime.getFocusedSessionId();
    if (focusedSessionId !== undefined && focusedSessionId !== this.state.sessionId) {
      await this.focusRuntimeSession(focusedSessionId);
      return;
    }
    this.runtimeSnapshot = runtime.getSnapshot();
    this.refreshChrome();
  }

  private async focusRuntimeSession(sessionId: string): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;

    let snapshot: InteractiveRuntimeSnapshot;
    try {
      snapshot = await runtime.focusSession(sessionId);
    } catch (error) {
      if (!isSessionWriterConflictError(error)) throw error;
      await this.showSessionWriterConflict(error);
      return;
    }
    const { info } = snapshot;
    this.runtimeSnapshot = snapshot;
    this.permissionMode = snapshot.permissionMode;
    this.thinking = info.thinking;
    this.editor.borderColor = theme.thinkingBorder(this.thinking);
    this.confirmedModel = modelPresentationFromInfo(info);
    this.clearSessionWriterConflict();
    this.chatContainer.reset();
    this.dispatch({
      type: "session.started",
      sessionId: info.sessionId,
      sessionFile: info.sessionFile,
      cwd: info.workspaceRoot,
      provider: info.provider,
      modelLabel: info.modelLabel,
      reasoningLabel: info.reasoningLabel
    });
    const stored = await readStoredSessionEvents(runtime.persistenceRoot, sessionId);
    this.dispatch({
      type: "transcript.replaced",
      viewingSessionId: sessionId,
      items: sessionEventsToTranscript(stored.events)
    });
    if (snapshot.state.kind === "idle") {
      try {
        await runtime.claimSession(sessionId);
      } catch (error) {
        if (!isSessionWriterConflictError(error)) throw error;
        await this.showSessionWriterConflict(error);
        return;
      }
    }
    void readGitBranch(info.workspaceRoot).then((branch) => {
      this.gitBranch = branch;
      this.refreshChrome();
    });
    await this.refreshContextUsage();
    await this.refreshUsage();
    this.notify(`已切换到 session ${shortSessionId(sessionId)}。`);
  }

  private async resumeSession(session: string): Promise<void> {
    const runtime = this.runtime;
    if (!runtime || !session) return;
    try {
      const stored = await readStoredSessionEvents(runtime.persistenceRoot, session);
      await this.focusRuntimeSession(sessionIdFromFile(stored.filePath));
      return;
    } catch (error) {
      if (!isSessionWriterConflictError(error)) throw error;
      await this.showSessionWriterConflict(error);
    }
  }

  private async showSessionWriterConflict(conflict: SessionWriterConflictInfo): Promise<void> {
    const sessionId = conflict.sessionId;
    this.sessionWriterConflict = conflict;
    if (this.sessionWriterConflictView) {
      this.editorContainer.removeChild(this.sessionWriterConflictView);
      this.sessionWriterConflictView = undefined;
    }
    this.editorContainer.removeChild(this.pendingAttachmentsView);
    this.editorContainer.removeChild(this.editor);
    this.sessionWriterConflictView = new SessionWriterConflictComponent(
      this.sessionWriterConflict,
      () => {
        void this.retrySessionWriterConflict()
          .catch((error: unknown) => this.notify(`恢复会话失败：${describeError(error)}`));
      },
      {
        onSessions: () => {
          this.clearSessionWriterConflict();
          void this.submit("/sessions");
        },
        onNewSession: () => {
          this.clearSessionWriterConflict();
          void this.submit("/new");
        },
        onDismiss: () => {
          this.clearSessionWriterConflict();
        }
      }
    );
    this.editorContainer.addChild(this.sessionWriterConflictView);
    this.ui.setFocus(this.sessionWriterConflictView);
    this.chatContainer.reset();
    try {
      const root = this.runtime?.persistenceRoot ?? this.workspaceRoot;
      const stored = await readStoredSessionEvents(root, sessionId);
      this.dispatch({
        type: "transcript.replaced",
        viewingSessionId: sessionId,
        items: sessionEventsToTranscript(stored.events)
      });
    } catch (error) {
      this.dispatch({ type: "error.message", message: `读取只读会话失败：${describeError(error)}` });
    }
    this.ui.requestRender();
  }

  private clearSessionWriterConflict(): void {
    if (!this.sessionWriterConflict && !this.sessionWriterConflictView) return;
    if (this.sessionWriterConflictView) this.editorContainer.removeChild(this.sessionWriterConflictView);
    this.sessionWriterConflictView = undefined;
    this.sessionWriterConflict = undefined;
    this.editorContainer.addChild(this.pendingAttachmentsView);
    this.editorContainer.addChild(this.editor);
    this.ui.setFocus(this.editor);
    this.ui.requestRender();
  }

  private async retrySessionWriterConflict(): Promise<void> {
    const conflict = this.sessionWriterConflict;
    const view = this.sessionWriterConflictView;
    if (!conflict || !view) return;
    view.setRetrying(true);
    this.ui.requestRender();
    try {
      await this.resumeSession(conflict.sessionId);
    } finally {
      if (this.sessionWriterConflictView === view) view.setRetrying(false);
      this.ui.requestRender();
    }
  }

  async exit(): Promise<void> {
    if (this.exiting) return;
    this.exiting = true;
    if (this.deltaFlushTimer) { clearTimeout(this.deltaFlushTimer); this.deltaFlushTimer = undefined; }
    this.pendingDeltaEvent = undefined;
    this.status.dispose();
    try {
      const runtime = this.runtime;
      if (runtime) {
        let snapshot = this.runtimeSnapshot;
        try {
          snapshot ??= runtime.getSnapshot();
        } catch {}
        if (snapshot) {
          const { info } = snapshot;
          this.exitSummary = { sessionId: info.sessionId, sessionFile: info.sessionFile };
        }
        await Promise.all([...this.ownedSessionIds].map(async (sessionId) => await drainRuntimeBeforeExit(runtime, sessionId)));
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        await runtime.close();
      } else {
        this.unsubscribe?.();
        this.unsubscribe = undefined;
      }
    } catch {} finally {
      this.ui.stop();
      this.resolveExit?.();
    }
  }
}

function editorSubmissionUndo(editor: Editor): { clear(): void } {
  const undo = (editor as unknown as { undoStack?: unknown }).undoStack;
  if (typeof undo !== "object" || undo === null || !("clear" in undo) || typeof undo.clear !== "function") {
    throw new Error("TUI editor submission reset is unavailable. Input has been preserved.");
  }
  return undo as { clear(): void };
}

const ctrlCExitWindowMs = 1_500;

export function isDoubleCtrlC(lastCtrlCAt: number, now: number): boolean {
  return lastCtrlCAt > 0 && now >= lastCtrlCAt && now - lastCtrlCAt < ctrlCExitWindowMs;
}

export function ctrlCAction(lastCtrlCAt: number, now: number): "cancel" | "exit" {
  return isDoubleCtrlC(lastCtrlCAt, now) ? "exit" : "cancel";
}

async function drainRuntimeBeforeExit(runtime: RuntimeHostClient, sessionId?: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        const snapshot = runtime.getSnapshot(sessionId);
        if (snapshot.state.kind === "runs") await runtime.cancelRunRequest(snapshot.state.activeRun.runId, "cancelled", sessionId);
        await runtime.waitForIdle(sessionId);
      })(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, TUI_SHUTDOWN_DRAIN_MS);
      })
    ]);
  } catch {} finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function sessionLabel(summary: SessionSummary, nowMs: number): string {
  const id = summary.fileName.replace(/\.jsonl$/, "");
  return `${shortSessionId(id) ?? id} · ${formatSessionAge(summary.updatedAt, nowMs)}`;
}

function runtimeSessionLabel(summary: {
  sessionId: string;
  primary: boolean;
  snapshot: InteractiveRuntimeSnapshot;
}, isolated: boolean): string {
  const state = summary.snapshot.state.kind === "idle"
    ? "idle"
    : summary.snapshot.state.kind === "maintenance"
      ? "maintenance"
      : summary.snapshot.state.pendingPermission
        ? "permission"
        : "running";
  return `${summary.primary ? "●" : "○"} ${shortSessionId(summary.sessionId) ?? summary.sessionId.slice(0, 8)} · ${state}${isolated ? " · worktree" : ""}`;
}

function resolveWorktreeStatus(statuses: readonly WorktreeStatusView[], requestedSession: string): WorktreeStatusView | undefined {
  const exact = statuses.find((status) => status.sessionId === requestedSession);
  if (exact) return exact;
  const matches = statuses.filter((status) => status.sessionId.startsWith(requestedSession));
  return matches.length === 1 ? matches[0] : undefined;
}

function removeActionForStatus(status: WorktreeStatusView): TuiWorktreeAction {
  return status.status === "merged" || status.mergedIntoBase ? "remove-branch" : "remove-worktree";
}

function modelPresentationFromInfo(info: { provider: string; modelLabel: string; reasoningLabel: string; thinking: ThinkingSelection }): ModelPresentation {
  return {
    provider: info.provider,
    modelLabel: info.modelLabel,
    reasoningLabel: info.reasoningLabel,
    thinking: info.thinking
  };
}

function modelPresentationFromChoice(
  alias: string,
  thinking: ThinkingSelection,
  model: ModelChoice | undefined,
  fallbackProvider: string
): ModelPresentation {
  return {
    provider: model?.providerType ?? fallbackProvider,
    modelLabel: model?.displayName ?? alias,
    reasoningLabel: formatReasoningLabel(thinking),
    thinking
  };
}

function formatReasoningLabel(thinking: ThinkingSelection): string {
  if (thinking === "off") return "Off";
  return thinking === "xhigh"
    ? "XHigh"
    : `${thinking[0]?.toUpperCase() ?? ""}${thinking.slice(1)}`;
}

function isSlashCommandSubmission(value: string): boolean {
  if (!value.startsWith("/")) return false;
  const [command = ""] = value.replace(/^\/+/, "/").split(/\s+/u);
  return command === "/" || !command.slice(1).includes("/");
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSkillInvocationText(value: string): boolean {
  return /^\/skills?:[^\s]+/u.test(value.trim().replace(/\u00a0/g, " "));
}

export function memoryPolicyOptionForOverride(
  state: Pick<AgentPersonalizationState, "override" | "resolved">
): typeof memoryPolicySelectOptions[number]["value"] {
  const { useMemories, contributeMemories } = state.override;
  if (useMemories === "inherit" && contributeMemories === "inherit") return "inherit";
  if (state.resolved.useMemories && state.resolved.contributeMemories) return "both";
  if (state.resolved.useMemories) return "use";
  if (state.resolved.contributeMemories) return "contribute";
  return "off";
}

export function runtimeStatus(snapshot: InteractiveRuntimeSnapshot | undefined): TuiStatus {
  if (!snapshot || snapshot.state.kind === "idle") return "idle";
  if (snapshot.state.kind === "maintenance") {
    const op = snapshot.state.operation;
    return op === "switch_model" || op === "resume" || op === "draft" || op === "refresh_model" || op === "model_catalog"
      ? "idle"
      : "running";
  }
  if (snapshot.state.pendingPermission) return "waiting_permission";
  return snapshot.state.activeRun.status === "thinking" ? "thinking" : "running";
}

export function selectDialogRow(
  contentHeight: number,
  dialogHeight: number,
  terminalHeight: number,
  chromeTailHeight: number
): number {
  const belowEditor = Math.max(0, contentHeight - chromeTailHeight);
  return Math.min(belowEditor, Math.max(0, terminalHeight - dialogHeight));
}
