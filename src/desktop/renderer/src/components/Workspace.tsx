import { ProjectSuggestionBanner } from "../threadBrief/ProjectSuggestionBanner.js";
import type { PermissionResult } from "../../../../permission/PermissionManager.js";
import { useCallback, useMemo, useState } from "react";
import { ThinkingOrb } from "thinking-orbs";
import type { DesktopRuntimeError, DesktopRuntimeMutation, DesktopRuntimeProjection, DesktopPlanProjection, DesktopSessionDocument, DesktopSessionLimits, DesktopSessionWriterConflict } from "../../../protocol.js";
import type { AttachmentReference } from "../../../../attachments/store.js";
import type { RecipeNotice, SkillExtractionCardState } from "../app/useDesktopEventBridge.js";
import { hasSubmittedUserMessage } from "../chatModel.js";
import type { TimelineTurn } from "../sessionTimeline.js";
import { Icon } from "./Icon.js";
import { GenerationErrorBanner } from "./chat/GenerationErrorBanner.js";
import { MessageTimeline } from "./MessageTimeline.js";
import { SessionContext } from "./SessionContext.js";
import { WidgetContext } from "./WidgetContext.js";
import { RuntimePanel } from "./RuntimePanel.js";
import { RecipeReadyBanner } from "./RecipeReadyBanner.js";
import { SkillExtractionCard } from "./SkillExtractionCard.js";
import { ChatScroll } from "./workspace/ChatScroll.js";
import { PlanPanel } from "./workspace/PlanPanel.js";
import { TodoProgressPanel } from "./workspace/TodoProgressPanel.js";
import { SessionGoalPanel } from "./workspace/SessionGoalPanel.js";
import { RuntimeRecoveryBanner } from "./workspace/RuntimeRecoveryBanner.js";
import { PendingApprovalsBanner, type PendingApprovalItem } from "./workspace/PendingApprovalsBanner.js";
import type { CompactionCommandState } from "../app/useCompactionCommand.js";
import { CompactionStatus } from "./chat/CompactionStatus.js";
import { ActivitySuggestions } from "./workspace/ActivitySuggestions.js";
import { ChatHero } from "./workspace/ChatHero.js";
import { useChatStartTransition } from "./workspace/useChatStartTransition.js";

export interface PendingPrompt {
  id: string;
  projectId: string;
  text: string;
  attachments?: AttachmentReference[];
  sessionId?: string;
  messageId: string;
}

interface WorkspaceProps {
  externalAgent?: boolean;
  /** 只在个人助手主对话里传入：其它项目中等待授权的会话。 */
  pendingApprovals?: PendingApprovalItem[];
  onOpenPendingApproval?(projectId: string, sessionId: string): void;
  onWidgetDraftPrompt?(text: string): void;
  projectId?: string;
  sessionId?: string;
  sessionTitle?: string;
  sessionIsolation?: "shared" | "worktree";
  turns: TimelineTurn[];
  loading: boolean;
  runtimeError?: DesktopRuntimeError;
  runtimeProjection?: DesktopRuntimeProjection;
  planProjection?: DesktopPlanProjection;
  onOpenProject(): void;
  modelSetupRequired?: boolean;
  onOpenModelSettings?(): void;
  onPreviewFile(path: string): void;
  runtimePanelOpen: boolean;
  onRuntimePanelOpenChange(open: boolean): void;
  thinking: boolean;
  running: boolean;
  compacting?: boolean;
  compactionState?: CompactionCommandState;
  onDismissCompaction?(): void;
  onRetryCompaction?(): void;
  runtimeActiveRunId?: string;
  recipeNotices?: RecipeNotice[];
  onDismissRecipe?(notice: RecipeNotice): void;
  onExtractRecipe?(notice: RecipeNotice): void;
  skillExtraction?: SkillExtractionCardState;
  onDismissSkillExtraction?(): void;
  onOpenExternal(url: string): void;
  onReferenceMessage(messageId: string): void;
  onShowMessageReferences(messageId: string): void;
  onAddQuoteToConversation(messageId: string, quote: string): Promise<void>;
  onResolvePermission(requestId: string, result: PermissionResult): Promise<void>;
  onRetry(targetMessageId: string, input: string, attachments: AttachmentReference[], idempotencyKey: string): Promise<void>;
  onSwitchVersion(messageId: string, direction: "prev" | "next"): Promise<void>;
  onRetryRuntime(): Promise<void>;
  writerConflict?: DesktopSessionWriterConflict;
  sessionLimits?: DesktopSessionLimits;
  onLoadEarlier?(targetId?: string): Promise<boolean>;
  /** 点「编辑」用户消息：文本回填到底部输入框。 */
  onEditRequest(turn: TimelineTurn): void;
  editInFlight?: { turnId: string; user: string; userMessageIndex?: number };
  generationError?: string;
  recovery?: DesktopSessionDocument["recovery"];
  onResumeInterrupted?(): Promise<void>;
  onDismissGenerationError(): void;
  onCreateBranch(): Promise<void>;
  onRollbackFiles?(turn: TimelineTurn): void;
  onRuntimeError(error: unknown): void;
  onRuntimeMutation(operation: DesktopRuntimeMutation, payload: Record<string, unknown>): Promise<void>;
  onRuntimeRefresh(): Promise<void>;
  workspaceContext?: React.ReactNode;
  inspectorRail?: React.ReactNode;
  pendingPrompt?: PendingPrompt;
  skillDescriptions?: ReadonlyMap<string, string>;
  skillLabels?: ReadonlyMap<string, string>;
  onOpenRuntime(): void;
  onSendActivitySuggestion?(text: string): Promise<void>;
  heroStart?: boolean;
  /** 个人助手主对话：标题栏居中换成「对话 / 今日 / 例行任务」。 */
  personalSwitch?: React.ReactNode;
  /** 今日或例行任务：整页替换对话区和输入框。 */
  personalPage?: React.ReactNode;
  children?: React.ReactNode;
}

export function Workspace({
  personalSwitch,
  personalPage,
  externalAgent = false,
  pendingApprovals,
  onOpenPendingApproval,
  projectId,
  sessionId,
  sessionTitle,
  sessionIsolation,
  turns,
  loading,
  runtimeError,
  runtimeProjection,
  planProjection,
  onOpenProject,
  modelSetupRequired = false,
  onOpenModelSettings,
  onPreviewFile,
  runtimePanelOpen,
  onRuntimePanelOpenChange,
  thinking,
  running,
  compacting = false,
  compactionState,
  onDismissCompaction,
  onRetryCompaction,
  runtimeActiveRunId,
  recipeNotices,
  skillExtraction,
  onDismissSkillExtraction,
  onDismissRecipe,
  onExtractRecipe,
  onOpenExternal,
  onReferenceMessage,
  onShowMessageReferences,
  onAddQuoteToConversation,
  onResolvePermission,
  onRetry,
  onSwitchVersion,
  onRetryRuntime,
  writerConflict,
  sessionLimits,
  onLoadEarlier,
  onEditRequest,
  editInFlight,
  generationError,
  recovery,
  onResumeInterrupted,
  onDismissGenerationError,
  onCreateBranch,
  onRollbackFiles,
  onRuntimeError,
  onRuntimeMutation,
  onRuntimeRefresh,
  pendingPrompt,
  skillDescriptions,
  skillLabels,
  workspaceContext,
  inspectorRail,
  onOpenRuntime: _onOpenRuntime,
  onSendActivitySuggestion,
  heroStart = false,
  onWidgetDraftPrompt,
  children
}: WorkspaceProps): React.JSX.Element {
  const widgetContext = useMemo(() => ({ onDraftPrompt: onWidgetDraftPrompt }), [onWidgetDraftPrompt]);
  const visiblePendingPrompt = pendingPrompt && pendingPrompt.projectId === projectId
    && (pendingPrompt.sessionId === undefined || pendingPrompt.sessionId === sessionId)
    && !hasSubmittedUserMessage(turns, pendingPrompt.messageId)
    ? pendingPrompt
    : undefined;
  const streaming = running || visiblePendingPrompt !== undefined || turns.some((turn) => turn.status === "running" || turn.status === "waiting_permission");
  const lastTurn = turns.at(-1);
  const displayedGenerationError = generationError ? generationErrorWithToolCause(generationError, lastTurn) : undefined;
  const [limitBannerDismissedFor, setLimitBannerDismissedFor] = useState<string>();
  const showLimitBanner = Boolean(sessionLimits?.nearSizeLimit && sessionId && limitBannerDismissedFor !== sessionId);
  const hasConversation = (turns.length > 0 || streaming || compacting) && Boolean(projectId);
  const showHero = heroStart && !hasConversation && !loading;
  const { bodyRef, composerRef, heroRef, keepHero } = useChatStartTransition({ hero: showHero, projectId, sessionId, pendingPrompt });
  const branchFromTimeline = useCallback((): void => {
    void onCreateBranch().catch(onRuntimeError);
  }, [onCreateBranch, onRuntimeError]);

  return (
    <SessionContext.Provider value={sessionId}><WidgetContext.Provider value={widgetContext}><div className="workspace biny-workspace biny-workspace-chat">
      <div className={`biny-workspace-main${showHero ? " is-hero" : ""}`}>
        {runtimePanelOpen ? null : inspectorRail}
        <header className="biny-chat-toolbar">
          <div className="biny-chat-drag-region">
            {/* 居中元信息落在顶部软边缘的满强度区内，不画底色或描边，与虚化层融为一体。
              会话名只在侧栏非展开态补出，展开时由侧栏选中行承担。 */}
            {personalSwitch ?? (sessionTitle || workspaceContext ? (
              <div className="biny-chat-meta">
                {sessionTitle ? <div className="biny-chat-title">{sessionTitle}</div> : null}
                {workspaceContext}
              </div>
            ) : null)}
          </div>
        </header>
        <RuntimePanel
          projectId={projectId}
          onClose={() => onRuntimePanelOpenChange(false)}
          onError={onRuntimeError}
          onMutation={onRuntimeMutation}
          onRefresh={onRuntimeRefresh}
          open={runtimePanelOpen}
          projection={runtimeProjection}
          selectedSessionId={sessionId}
          worktreeSession={sessionIsolation === "worktree"}
        />
        {personalPage}
        <div className="biny-chat-body" hidden={personalPage !== undefined} ref={bodyRef}>
          {showLimitBanner && sessionLimits && sessionId ? (
            <div className="biny-session-limit-banner" role="status">
              <span>
                这个会话已写入 {(sessionLimits.sizeBytes / 1048576).toFixed(1)} MB / {Math.round(sessionLimits.maxSizeBytes / 1048576)} MB（{sessionLimits.eventCount.toLocaleString()} 个事件）。
                {personalSwitch ? "接近上限后可能无法继续，请在个人助手设置中新建主对话。" : "越大打开和回放越慢，建议分叉出新会话继续。"}
              </span>
              {!personalSwitch && <button onClick={onCreateBranch} type="button">分叉新会话</button>}
              <button aria-label="忽略" className="biny-session-limit-dismiss" onClick={() => setLimitBannerDismissedFor(sessionId)} type="button"><Icon name="close" size={14} /></button>
            </div>
          ) : null}
          {loading ? <LoadingState /> : hasConversation && projectId ? (
            <ChatScroll
              followBottom={compactionState?.status === "pending"}
              scrollTrigger={visiblePendingPrompt?.id ?? turns.at(-1)?.userMessageId}
              sessionId={sessionId}
              streaming={streaming || compacting}
            >
              <MessageTimeline
                externalAgent={externalAgent}
                compacting={compacting}
                sessionId={sessionId}
                readOnly={Boolean(writerConflict || runtimeError)}
                onCreateBranch={branchFromTimeline}
                editInFlight={editInFlight}
                onEditRequest={onEditRequest}
                onOpenExternal={onOpenExternal}
                onReferenceMessage={onReferenceMessage}
                onShowMessageReferences={onShowMessageReferences}
                onAddQuoteToConversation={onAddQuoteToConversation}
                onPreviewFile={onPreviewFile}
                onResolvePermission={onResolvePermission}
                onRollbackFiles={onRollbackFiles}
                onRetry={onRetry}
                onSwitchVersion={onSwitchVersion}
                pendingUserMessage={visiblePendingPrompt
                  ? { id: visiblePendingPrompt.id, messageId: visiblePendingPrompt.messageId, content: visiblePendingPrompt.text, attachments: visiblePendingPrompt.attachments }
                  : undefined}
                runtimeActiveRunId={runtimeActiveRunId}
                skillDescriptions={skillDescriptions}
                skillLabels={skillLabels}
                thinking={streaming || thinking}
                projectId={projectId}
                turns={turns}
                recovery={recovery}
                onResume={onResumeInterrupted}
                pageFromCheckpoint={personalSwitch !== undefined}
                onLoadEarlier={onLoadEarlier}
              />
            </ChatScroll>
          ) : showHero ? null : (
            <div className="biny-chat-empty">
              <Icon name="message" size={20} />
              <span>{projectId ? "开始一段新的对话" : "先打开一个项目，即可开始对话"}</span>
              {!projectId ? <button className="settings-action settings-primary-button" onClick={onOpenProject} type="button">打开项目…</button> : null}
            </div>
          )}
          {showHero || keepHero ? (
            <ChatHero ref={heroRef} leaving={!showHero}>
              {showHero && !projectId ? (
                <div className="biny-hero-actions biny-hero-fade">
                  <button className="settings-action settings-primary-button" onClick={onOpenProject} type="button">打开项目…</button>
                </div>
              ) : showHero && modelSetupRequired && onOpenModelSettings ? (
                <div className="biny-hero-actions biny-hero-fade">
                  <button className="settings-action settings-primary-button" onClick={onOpenModelSettings} type="button">配置模型供应商…</button>
                </div>
              ) : null}
              {showHero && projectId && !running && !visiblePendingPrompt && !writerConflict && !runtimeError && onSendActivitySuggestion
                ? <ActivitySuggestions onSend={onSendActivitySuggestion} onError={onRuntimeError} /> : null}
            </ChatHero>
          ) : null}
        </div>
        <div ref={composerRef} className={`biny-chat-composer${writerConflict || runtimeError ? " has-runtime-recovery" : ""}`} hidden={personalPage !== undefined} inert={loading} aria-busy={loading}>
            {sessionId && !writerConflict && !runtimeError ? <>
              <SessionGoalPanel key={`${sessionId}:${planProjection?.goal?.goalId ?? ""}`} sessionId={sessionId} projection={planProjection} onMutation={onRuntimeMutation} onError={onRuntimeError} />
              <TodoProgressPanel sessionId={sessionId} projection={planProjection} running={running} />
              <PlanPanel sessionId={sessionId} busy={running} projection={planProjection} onMutation={onRuntimeMutation} onError={onRuntimeError} />
            </> : null}
            {pendingApprovals && onOpenPendingApproval ? <PendingApprovalsBanner items={pendingApprovals} onOpen={onOpenPendingApproval} /> : null}
            {recipeNotices && recipeNotices.length > 0 && projectId ? (
              <div className="biny-recipe-ready-notices">
                <RecipeReadyBanner
                  notice={recipeNotices[0]!}
                  onDismiss={(notice) => onDismissRecipe?.(notice)}
                  onExtract={(notice) => onExtractRecipe?.(notice)}
                />
              </div>
            ) : null}
            <ProjectSuggestionBanner key={sessionId} sessionId={sessionId} />
            {skillExtraction ? <SkillExtractionCard state={skillExtraction} onDismiss={() => onDismissSkillExtraction?.()} /> : null}
            {compactionState && compactionState.status !== "pending" ? <CompactionStatus state={compactionState} onDismiss={onDismissCompaction} onRetry={onRetryCompaction} /> : null}
            {generationError && !writerConflict && !runtimeError ? (
              <GenerationErrorBanner
                error={displayedGenerationError ?? generationError}
                title={displayedGenerationError !== generationError ? "操作结果未知" : undefined}
                model={lastTurn?.error && lastTurn.status !== "completed" && lastTurn.error.trim() === generationError.trim() && displayedGenerationError === generationError ? lastTurn.model?.label : undefined}
                onDismiss={onDismissGenerationError}
              />
            ) : null}
            {writerConflict || runtimeError ? <RuntimeRecoveryBanner
              key={`${projectId}:${sessionId}:${writerConflict ? "conflict" : runtimeError?.kind}`}
              writerConflict={writerConflict}
              runtimeError={writerConflict ? undefined : runtimeError}
              onRetry={onRetryRuntime}
              onCreateBranch={sessionId === undefined ? undefined : onCreateBranch}
              onOpenProject={onOpenProject}
            /> : children}
        </div>
      </div>
      {streaming ? <span className="biny-streaming-state" aria-hidden="true" /> : null}
    </div></WidgetContext.Provider></SessionContext.Provider>
  );
}

function generationErrorWithToolCause(error: string, turn: TimelineTurn | undefined): string {
  if (!turn || turn.status !== "failed" || turn.error?.trim() !== error.trim()) return error;
  const tool = turn.tools.find(candidate => candidate.executionStatus === "unknown" && candidate.operationId && candidate.error
    && error.trim() === `Cannot continue: tool ${candidate.tool} (${candidate.operationId}) has an unknown side effect. Inspect its outcome before retrying.`);
  return tool?.error ? `工具 ${tool.tool} 的执行结果未知，请先检查实际结果，再决定是否重试。\n原因：${tool.error}` : error;
}

function LoadingState(): React.JSX.Element {
  return <div className="biny-status-state" role="status"><ThinkingOrb aria-label="正在恢复会话" className="thinking-orb" size={20} state="connecting" theme="auto" /><span>正在恢复会话…</span></div>;
}
