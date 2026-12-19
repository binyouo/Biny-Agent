import { useAnchoredMenu } from "./chat/useAnchoredMenu.js";
import { MessageReactions, ReactionButton } from "./chat/MessageReactions.js";
import { summarizeToolOptimizations } from "../../../../session/toolOptimization.js";
import { useChatResponseSettings } from "../chatResponseSettings.js";
/**
 * 对话时间线：逐轮渲染用户消息、思考过程、助手回复和工具活动。
 *
 * 数据由 `buildSessionTimeline` 算好，这里只做渲染和局部交互（展开思考、复制、编辑重发、
 * 回滚文件等）。整体用 memo 包住，因为流式输出期间父组件会高频重渲染。
 */
import React, { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PermissionResult } from "../../../../permission/PermissionManager.js";
import type { SessionUsage } from "../../../../session/metadata.js";
import { splitAttachmentReferences, type AttachmentReference } from "../../../attachmentReferences.js";
import { markdownPlainText } from "../markdownPlainText.js";
import { copyToClipboard } from "../copyToClipboard.js";
import { AttachmentCard } from "./AttachmentCard.js";
import { checkpointPageStart, listChangedFiles, type TimelineStep, type TimelineTurn } from "../sessionTimeline.js";
import { generationErrorSummary, hasSubmittedUserMessage, buildUsageDetailRows, finishReasonTone, formatDuration, formatMessageClock, parseCompactionNotice, turnMetrics, type TurnMetrics } from "../chatModel.js";
import { speak, speechSupported } from "../speech.js";
import { CopyButton } from "./CopyButton.js";
import { Icon } from "./Icon.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { useTypewriter } from "./useTypewriter.js";
import { ActivitySegment, type ActivitySegmentStep } from "./chat/ActivitySegment.js";
import { CompactionDivider } from "./chat/CompactionDivider.js";
import { CompactionStatus } from "./chat/CompactionStatus.js";
import { MessageClock } from "./chat/MessageClock.js";
import { MessageContextMenu } from "./chat/MessageContextMenu.js";
import { ExecutionTraceDialog } from "./chat/ExecutionTraceDialog.js";
import { ChangesSummary } from "./chat/ChangesSummary.js";
import { ProjectNoticeSource, ProjectTaskCards } from "./personal/ProjectTaskCards.js";
import { RunStatus } from "./chat/RunStatus.js";
import { SubagentActivity } from "./chat/SubagentActivity.js";
import { UserInputCard } from "./chat/UserInputCard.js";
import type { SavedQueuedMessage } from "../../../../session/queuedMessages.js";

interface MessageTimelineProps {
  externalAgent?: boolean;
  sessionId?: string;
  readOnly?: boolean;
  projectId: string;
  turns: TimelineTurn[];
  skillDescriptions?: ReadonlyMap<string, string>;
  skillLabels?: ReadonlyMap<string, string>;
  pendingUserMessage?: PendingUserMessage;
  runtimeActiveRunId?: string;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
  onReferenceMessage?(messageId: string): void;
  onShowMessageReferences?(messageId: string): void;
  onAddQuoteToConversation?(messageId: string, quote: string): Promise<void>;
  onResolvePermission(requestId: string, result: PermissionResult): Promise<void>;
  thinking: boolean;
  compacting?: boolean;
  onRetry?(targetMessageId: string, input: string, attachments: AttachmentReference[], idempotencyKey: string): Promise<void>;
  onSwitchVersion?(messageId: string, direction: "prev" | "next"): Promise<void>;
  onEditRequest?(turn: TimelineTurn): void;
  editInFlight?: { turnId: string; user: string; userMessageIndex?: number };
  onCreateBranch?(): void;
  onRollbackFiles?(turn: TimelineTurn): void;
  recovery?: { canContinue: boolean; message: string; paused: boolean };
  onResume?(): Promise<void>;
  /** 个人助手主对话：从最近一个检查点开始显示，更早的按页展开，用几个月也不会一次渲染整条对话。 */
  pageFromCheckpoint?: boolean;
  onLoadEarlier?(targetId?: string): Promise<boolean>;
}

/** 每次「显示更早的」多展开的轮数。 */
const earlierPageSize = 30;

/** 「回复自」跳到的消息可能还在没展开的更早部分里：先展开到那一轮再滚过去。 */
const RevealMessageContext = createContext<(messageId: string) => void>(() => undefined);

/** 失败、阻塞和无正文的未完成回合在时间线内保留原因；重发新消息后仍能看出上一条为何没有回复。 */
function turnOutcomeNotice(turn: Pick<TimelineTurn, "status" | "error" | "assistant">): string | undefined {
  if (turn.status === "failed") return generationErrorSummary(turn.error ?? "");
  if (turn.status === "blocked") return turn.error?.trim() || "本轮已阻塞，需要处理后再继续。";
  if (turn.status === "incomplete" && !turn.assistant.trim()) return turn.error || "本轮未完成，尚未生成回复正文。";
  return undefined;
}

interface PendingUserMessage {
  id: string;
  messageId: string;
  content: string;
  attachments?: AttachmentReference[];
}

interface OptimisticRewrite {
  turnId: string;
  user: string;
  userMessageIndex?: number;
  assistantMessageId?: string;
  mode: "retry" | "edit";
  settled: boolean;
}

interface QuoteSelectionOwner {
  messageId: string;
  quote: string;
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
}

function turnIsRunning(turn: TimelineTurn, runtimeActiveRunId: string | undefined): boolean {
  if (turn.status === "running" || turn.status === "waiting_permission") return true;
  return runtimeActiveRunId !== undefined && ((turn.status === "idle" && turn.id === runtimeActiveRunId)
    || turn.tools.some((tool) => tool.runId === runtimeActiveRunId && (tool.status === "running" || tool.status === "waiting")));
}

function christmasSeasonActive(now = new Date()): boolean {
  return now.getMonth() === 11 && (now.getDate() === 25
    || now.getDate() === 24 && (now.getHours() > 18 || now.getHours() === 18 && now.getMinutes() >= 30));
}

function messageQuoteSource(markdown: Element | null | undefined): { element: HTMLElement; messageId: string } | undefined {
  const userSource = markdown?.closest<HTMLElement>('.execution-user-step[data-quote-source="user"]');
  if (userSource) {
    const messageId = userSource.dataset.quoteMessageId;
    return messageId ? { element: userSource, messageId } : undefined;
  }
  const article = markdown?.closest<HTMLElement>("article[data-message-id]");
  const messageId = article?.dataset.messageId;
  return article && messageId ? { element: article, messageId } : undefined;
}

export const MessageTimeline = memo(function MessageTimeline({ sessionId, readOnly = false, externalAgent = false, projectId, turns, skillDescriptions, skillLabels, pendingUserMessage, runtimeActiveRunId, onPreviewFile, onOpenExternal, onReferenceMessage, onShowMessageReferences, onAddQuoteToConversation, onResolvePermission, thinking, compacting = false, onRetry, onSwitchVersion, onEditRequest, editInFlight, onCreateBranch, onRollbackFiles, recovery, onResume, onLoadEarlier, pageFromCheckpoint = false }: MessageTimelineProps): React.JSX.Element {
  // 重试会先把目标之后的消息从视图中撤掉，再等待新回合流入；这里保留同样的乐观投影。
  // 编辑的重写投影来自 App（editInFlight），提交入口在底部输入框，不经过本组件状态。
  const [optimisticRewrite, setOptimisticRewrite] = useState<OptimisticRewrite>();
  const [quoteSelection, setQuoteSelection] = useState<{ owner: QuoteSelectionOwner; top: number; left: number }>();
  const [addingQuote, setAddingQuote] = useState(false);
  const addingQuoteRef = useRef(false);
  const timelineRef = useRef<HTMLDivElement>(null);
  const dismissedQuoteSelection = useRef<{
    startContainer: Node; startOffset: number; endContainer: Node; endOffset: number; quote: string;
  } | undefined>(undefined);
  const dismissQuoteSelection = useCallback((): void => {
    const selection = window.getSelection();
    const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : undefined;
    dismissedQuoteSelection.current = range ? {
      startContainer: range.startContainer, startOffset: range.startOffset,
      endContainer: range.endContainer, endOffset: range.endOffset, quote: selection!.toString().trim()
    } : undefined;
    setQuoteSelection(undefined);
  }, []);
  const isDismissedQuoteSelection = useCallback((selection: Selection | null): boolean => {
    const dismissed = dismissedQuoteSelection.current;
    if (!dismissed || !selection || selection.isCollapsed || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    return dismissed.startContainer === range.startContainer && dismissed.startOffset === range.startOffset
      && dismissed.endContainer === range.endContainer && dismissed.endOffset === range.endOffset
      && dismissed.quote === selection.toString().trim();
  }, []);
  const quoteSelectionOwnerRef = useRef<QuoteSelectionOwner | undefined>(undefined);
  const captureQuoteSelection = useCallback((): { owner: QuoteSelectionOwner; range: Range } | undefined => {
    const selection = window.getSelection();
    const timeline = timelineRef.current;
    if (readOnly || !onAddQuoteToConversation || !selection || selection.isCollapsed || !selection.rangeCount || !timeline) {
      quoteSelectionOwnerRef.current = undefined;
      dismissedQuoteSelection.current = undefined;
      return;
    }
    const range = selection.getRangeAt(0);
    if (isDismissedQuoteSelection(selection)) return;
    dismissedQuoteSelection.current = undefined;
    const element = (node: Node): Element | null => node instanceof Element ? node : node.parentElement;
    const start = element(range.startContainer)?.closest(".markdown-body");
    const end = element(range.endContainer)?.closest(".markdown-body");
    const source = messageQuoteSource(start);
    const quote = selection.toString().trim();
    if (!start || start.closest(".subagent-card") || start !== end || !source || !timeline.contains(source.element)
      || !quote || quote.length > 4_000) {
      quoteSelectionOwnerRef.current = undefined;
      return;
    }
    const current = quoteSelectionOwnerRef.current;
    const owner = current?.messageId === source.messageId && current.quote === quote
      && current.startContainer === range.startContainer && current.startOffset === range.startOffset
      && current.endContainer === range.endContainer && current.endOffset === range.endOffset ? current : {
        messageId: source.messageId, quote,
        startContainer: range.startContainer, startOffset: range.startOffset,
        endContainer: range.endContainer, endOffset: range.endOffset
      };
    quoteSelectionOwnerRef.current = owner;
    return { owner, range };
  }, [isDismissedQuoteSelection, onAddQuoteToConversation, readOnly]);
  const updateQuoteSelection = useCallback((): void => {
    const selection = captureQuoteSelection();
    if (!selection) { setQuoteSelection(undefined); return; }
    const bounds = selection.range.getBoundingClientRect();
    if ((bounds.width === 0 && bounds.height === 0) || bounds.bottom < 0 || bounds.top > window.innerHeight
      || bounds.right < 0 || bounds.left > window.innerWidth) { setQuoteSelection(undefined); return; }
    const next = {
      owner: selection.owner,
      top: Math.max(8, Math.min(bounds.top - 38, window.innerHeight - 42)),
      left: Math.max(8, Math.min(bounds.left, window.innerWidth - 124))
    };
    setQuoteSelection((current) => current?.owner === next.owner
      && Math.abs(current.top - next.top) < 1 && Math.abs(current.left - next.left) < 1 ? current : next);
  }, [captureQuoteSelection]);
  useEffect(() => {
    dismissQuoteSelection();
    let selectionTimer: number | undefined;
    const scheduleSelectionUpdate = (): void => {
      if (!isDismissedQuoteSelection(window.getSelection())) dismissedQuoteSelection.current = undefined;
      captureQuoteSelection();
      if (selectionTimer !== undefined) window.clearTimeout(selectionTimer);
      selectionTimer = window.setTimeout(updateQuoteSelection, 120);
    };
    const closeOutside = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node) || target instanceof Element && target.closest(".message-selection-reference")) return;
      if (!timelineRef.current?.contains(target)) {
        dismissQuoteSelection();
      } else if (event.button === 0 && target instanceof Element && target.closest(".markdown-body")
        && !target.closest("a, button, input, textarea, select, [contenteditable='true']")) {
        dismissedQuoteSelection.current = undefined;
        quoteSelectionOwnerRef.current = undefined;
      }
    };
    let scrollFrame: number | undefined;
    const updateQuoteSelectionOnScroll = (): void => {
      if (!quoteSelectionOwnerRef.current) {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed) return;
      }
      if (scrollFrame !== undefined) return;
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = undefined;
        updateQuoteSelection();
      });
    };
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape") dismissQuoteSelection(); };
    document.addEventListener("selectionchange", scheduleSelectionUpdate);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", escape);
    window.addEventListener("scroll", updateQuoteSelectionOnScroll, { capture: true, passive: true });
    window.addEventListener("resize", updateQuoteSelectionOnScroll, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", scheduleSelectionUpdate);
      if (selectionTimer !== undefined) window.clearTimeout(selectionTimer);
      if (scrollFrame !== undefined) window.cancelAnimationFrame(scrollFrame);
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("scroll", updateQuoteSelectionOnScroll, true);
      window.removeEventListener("resize", updateQuoteSelectionOnScroll);
    };
  }, [captureQuoteSelection, dismissQuoteSelection, isDismissedQuoteSelection, projectId, sessionId, updateQuoteSelection]);

  const startOptimisticRewrite = useCallback((turn: TimelineTurn, mode: OptimisticRewrite["mode"], user = turn.user): void => {
    setOptimisticRewrite({
      turnId: turn.id,
      user,
      userMessageIndex: turn.userMessageIndex,
      assistantMessageId: turn.assistantMessageId,
      mode,
      settled: false
    });
  }, []);

  const settleOptimisticRewrite = useCallback((turnId: string, succeeded: boolean): void => {
    setOptimisticRewrite((current) => {
      if (!current || current.turnId !== turnId) return current;
      return succeeded ? { ...current, settled: true } : undefined;
    });
  }, []);

  const rewrite: OptimisticRewrite | undefined = useMemo(
    () => optimisticRewrite ?? (editInFlight
      ? { turnId: editInFlight.turnId, user: editInFlight.user, userMessageIndex: editInFlight.userMessageIndex, mode: "edit", settled: false }
      : undefined),
    [optimisticRewrite, editInFlight]
  );

  useEffect(() => {
    const pending = optimisticRewrite;
    if (!pending?.settled || pending.mode !== "retry") return;
    const target = turns.find((turn) => turn.id === pending.turnId);
    const hasRetryReplacement = target !== undefined
      && (target.retryOfMessageId !== undefined
        || target.assistantMessageId !== pending.assistantMessageId);
    if (hasRetryReplacement) {
      setOptimisticRewrite((current) => current?.turnId === pending.turnId ? undefined : current);
    }
  }, [optimisticRewrite, turns]);

  const hasRealPendingMessage = pendingUserMessage !== undefined
    && hasSubmittedUserMessage(turns, pendingUserMessage.messageId);
  const displayedTurns = useMemo(() => {
    const pending = rewrite;
    if (!pending) return turns;
    const targetIndex = turns.findIndex((turn) => turn.id === pending.turnId);
    const replacementIndex = targetIndex >= 0
      ? targetIndex
      : pending.userMessageIndex === undefined
        ? -1
        : turns.findIndex((turn) => turn.userMessageIndex === pending.userMessageIndex && turn.user === pending.user);
    if (replacementIndex >= 0) {
      const target = turns[replacementIndex];
      if (!target) return turns;
      return [...turns.slice(0, replacementIndex), optimisticRewriteTurn(target, pending.user)];
    }
    return [...turns, optimisticRewriteTurn({
      id: pending.turnId,
      user: pending.user,
      userMessageIndex: pending.userMessageIndex,
      userMessageId: undefined,
      assistant: "",
      assistantMessageId: undefined,
      versionSlotId: undefined,
      versionIndex: undefined,
      versionCount: undefined,
      retryOfMessageId: undefined,
      reasoning: "",
      reasoningStatus: undefined,
      reasoningDurationMs: undefined,
      reasoningStartedAt: undefined,
      skills: [],
      status: "running",
      model: undefined,
      tools: [],
      steps: [],
      error: undefined,
      durationMs: undefined,
      usage: undefined,
      timestamp: undefined,
      resumable: undefined,
      firstTokenAt: undefined,
      startedAt: undefined,
      ttftMs: undefined,
      decodeMs: undefined,
      decodeTokens: undefined,
      finishReason: undefined
    }, pending.user)];
  }, [rewrite, turns]);

  // 临时消息和确认事件共用消息 ID、回合结构与气泡节点，确认时只更新数据。
  const visibleTurns = useMemo((): TimelineTurn[] => pendingUserMessage && !hasRealPendingMessage
    ? [...displayedTurns, {
      id: pendingUserMessage.id,
      userMessageId: pendingUserMessage.messageId,
      user: pendingUserMessage.content,
      userAttachments: pendingUserMessage.attachments,
      assistant: "",
      reasoning: "",
      skills: [],
      status: "running",
      tools: [],
      steps: []
    }]
    : displayedTurns, [displayedTurns, hasRealPendingMessage, pendingUserMessage]);
  const busy = compacting || thinking || Boolean(rewrite) || visibleTurns.some((turn) => turnIsRunning(turn, runtimeActiveRunId));
  const resumeAction = useMemo(
    () => !busy && !readOnly && !externalAgent && onResume && recovery?.canContinue && !recovery.paused
      ? { message: recovery.message, onResume } : undefined,
    [busy, externalAgent, onResume, readOnly, recovery?.canContinue, recovery?.message, recovery?.paused]
  );
  const lastTurnId = visibleTurns.at(-1)?.id;
  const christmasThread = christmasSeasonActive() && visibleTurns.some((turn) => turn.assistant.includes("<--Christmas-->"));
  // 换会话时回到首屏的分页。
  const [earlier, setEarlier] = useState({ sessionId, count: 0 });
  const earlierCount = earlier.sessionId === sessionId ? earlier.count : 0;
  const pageStart = pageFromCheckpoint ? checkpointPageStart(visibleTurns, earlierCount) : 0;
  const pagedTurns = pageStart > 0 ? visibleTurns.slice(pageStart) : visibleTurns;
  const [revealing, setRevealing] = useState<string>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadEarlier = useCallback(async (messageId?: string): Promise<void> => {
    if (!onLoadEarlier || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      if (!await onLoadEarlier(messageId)) return;
      setEarlier({ sessionId, count: messageId ? Number.MAX_SAFE_INTEGER : earlierCount + earlierPageSize });
      if (messageId) setRevealing(messageId);
    } finally {
      setLoadingEarlier(false);
    }
  }, [earlierCount, loadingEarlier, onLoadEarlier, sessionId]);
  const visibleTurnsRef = useRef(visibleTurns);
  visibleTurnsRef.current = visibleTurns;
  const pageStartRef = useRef(pageStart);
  pageStartRef.current = pageStart;
  const earlierCountRef = useRef(earlierCount);
  earlierCountRef.current = earlierCount;
  const reveal = useCallback((messageId: string): void => {
    const index = visibleTurnsRef.current.findIndex((turn) => turn.userMessageId === messageId || turn.assistantMessageId === messageId);
    if (index < 0 && onLoadEarlier) {
      void loadEarlier(messageId);
      return;
    }
    if (index >= 0 && index < pageStartRef.current) setEarlier({ sessionId, count: earlierCountRef.current + pageStartRef.current - index });
    setRevealing(messageId);
  }, [loadEarlier, onLoadEarlier, sessionId]);
  useEffect(() => {
    if (!revealing) return;
    const target = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(revealing)}"]`);
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
    target?.focus({ preventScroll: true });
    setRevealing(undefined);
  }, [pageStart, revealing]);
  // 失败状态跟随对应消息，切会话、重启后仍可定位和重试。
  return (
    <RevealMessageContext value={reveal}>
    <div className="message-timeline" data-christmas={christmasThread ? "true" : undefined} ref={timelineRef} onMouseUp={updateQuoteSelection}>
      {pageStart > 0 ? (
        <button className="message-timeline-earlier" onClick={() => setEarlier({ sessionId, count: earlierCount + earlierPageSize })} type="button">
          显示更早的 {Math.min(earlierPageSize, pageStart)} 轮
        </button>
      ) : onLoadEarlier ? (
        <button className="message-timeline-earlier" disabled={loadingEarlier} onClick={() => void loadEarlier()} type="button">
          {loadingEarlier ? "正在加载…" : "显示更早的消息"}
        </button>
      ) : null}
      {pagedTurns.map((turn) => (
        turn.recoveryOnly ? <SavedMessageRecovery key={turn.id} messages={turn.savedMessages ?? []} detached /> :
        <Turn
          busy={busy}
          suppressRunStatus={compacting}
          readOnly={readOnly}
          externalAgent={externalAgent}
          pending={pendingUserMessage !== undefined && pendingUserMessage.messageId === turn.userMessageId && !hasRealPendingMessage}
          skillDescriptions={skillDescriptions}
          skillLabels={skillLabels}
          key={turn.userMessageId ?? turn.id}
          onCreateBranch={onCreateBranch}
          onEditRequest={onEditRequest}
          onPreviewFile={onPreviewFile}
          onOpenExternal={onOpenExternal}
          onReferenceMessage={onReferenceMessage}
          onShowMessageReferences={onShowMessageReferences}
          onResolvePermission={onResolvePermission}
          onRollbackFiles={onRollbackFiles}
          onRetry={onRetry}
          onRetryStart={startOptimisticRewrite}
          onRetrySettled={settleOptimisticRewrite}
          onSwitchVersion={onSwitchVersion}
          projectId={projectId}
          sessionId={sessionId}
          runtimeActiveRunId={runtimeActiveRunId}
          turn={turn}
          resumeAction={turn.id === lastTurnId ? resumeAction : undefined}
        />
      ))}
      {compacting
        ? <CompactionStatus state={{ status: "pending", message: "正在压缩上下文" }} />
        : thinking && !visibleTurns.some((turn) => turnIsRunning(turn, runtimeActiveRunId)) ? <RunStatus /> : null}
      {!readOnly && onAddQuoteToConversation && quoteSelection ? createPortal(<button aria-label="将选中文字添加到对话" aria-busy={addingQuote} className="message-selection-reference" disabled={addingQuote} style={{ top: quoteSelection.top, left: quoteSelection.left }}
        onMouseDown={(event) => event.preventDefault()} onClick={() => {
          if (addingQuoteRef.current || !onAddQuoteToConversation) return;
          addingQuoteRef.current = true;
          setAddingQuote(true);
          const owner = quoteSelection.owner;
          void onAddQuoteToConversation(owner.messageId, owner.quote).finally(() => {
            addingQuoteRef.current = false;
            setAddingQuote(false);
            setQuoteSelection((current) => current?.owner === owner ? undefined : current);
          });
        }} type="button"><Icon name="quote" size={14} />添加到对话</button>, document.body) : null}
    </div>
    </RevealMessageContext>
  );
});

function SavedMessageRecovery({ messages, detached = false }: { messages: SavedQueuedMessage[]; detached?: boolean }): React.JSX.Element {
  const unknown = detached && messages.some((message) => message.targetMessageId === undefined);
  return <section className="saved-message-recovery" aria-label={unknown ? "恢复区域：原目标未知" : "已保存但未投递的消息"}>
    <h3>{unknown ? "原目标未知" : "已保存但未投递"}</h3>
    <p>以下消息已保存，尚未投递。不会自动执行。</p>
    {messages.map((message) => <div className="saved-message-recovery-entry" data-saved-message-id={message.messageId} key={message.messageId}>
      <span className="saved-message-recovery-label">{message.targetMessageId === undefined ? "原目标未知 · " : ""}{message.delivery === "steer" ? "插话" : "排队消息"}</span>
      {message.content ? <div className="saved-message-recovery-body">{message.content}</div> : null}
      {message.attachments.length ? <ul className="saved-message-recovery-attachments">{message.attachments.map((attachment) =>
        <li key={attachment.path}><span>{attachment.name}</span><code>{attachment.path}</code></li>)}</ul> : null}
    </div>)}
  </section>;
}

function optimisticRewriteTurn(turn: TimelineTurn, user: string): TimelineTurn {
  return {
    ...turn,
    user,
    assistant: "",
    reasoning: "",
    reasoningStatus: undefined,
    reasoningDurationMs: undefined,
    reasoningStartedAt: undefined,
    skills: [],
    memoryInjectedCount: undefined,
    memoryInjectedSummaries: undefined,
    memoryRecallDegraded: undefined,
    preparationStage: undefined,
    capabilitySelection: undefined,
    status: "running",
    model: undefined,
    tools: [],
    steps: [],
    error: undefined,
    durationMs: undefined,
    usage: undefined,
    firstTokenAt: undefined,
    startedAt: undefined,
    timestamp: undefined,
    ttftMs: undefined,
    decodeMs: undefined,
    decodeTokens: undefined,
    finishReason: undefined
  };
}

const Turn = memo(function Turn({
  sessionId,
  busy,
  suppressRunStatus,
  readOnly,
  externalAgent,
  pending = false,
  skillDescriptions,
  skillLabels,
  projectId,
  runtimeActiveRunId,
  turn,
  onPreviewFile,
  onOpenExternal,
  onReferenceMessage,
  onShowMessageReferences,
  onResolvePermission,
  onRetry,
  onRetryStart,
  onRetrySettled,
  onSwitchVersion,
  onEditRequest,
  onCreateBranch,
  onRollbackFiles,
  resumeAction,
}: {
  sessionId?: string;
  busy: boolean;
  suppressRunStatus: boolean;
  readOnly: boolean;
  externalAgent: boolean;
  pending?: boolean;
  skillDescriptions?: ReadonlyMap<string, string>;
  skillLabels?: ReadonlyMap<string, string>;
  projectId: string;
  runtimeActiveRunId?: string;
  turn: TimelineTurn;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
  onReferenceMessage?(messageId: string): void;
  onShowMessageReferences?(messageId: string): void;
  onResolvePermission(requestId: string, result: PermissionResult): Promise<void>;
  onRetry?(targetMessageId: string, input: string, attachments: AttachmentReference[], idempotencyKey: string): Promise<void>;
  onRetryStart(turn: TimelineTurn, mode: "retry" | "edit", user?: string): void;
  onRetrySettled(turnId: string, succeeded: boolean): void;
  onSwitchVersion?(messageId: string, direction: "prev" | "next"): Promise<void>;
  onEditRequest?(turn: TimelineTurn): void;
  onCreateBranch?(): void;
  onRollbackFiles?(turn: TimelineTurn): void;
  resumeAction?: { message: string; onResume(): Promise<void> };
}): React.JSX.Element {
  const running = turnIsRunning(turn, runtimeActiveRunId);
  const retryPromiseRef = useRef<Promise<void> | undefined>(undefined);
  const retry = useCallback((): Promise<void> => {
    if (externalAgent || readOnly || running || busy || !onRetry) return Promise.resolve();
    const targetMessageId = turn.assistantMessageId ?? turn.userMessageId;
    if (!turn.user || !targetMessageId) return Promise.resolve();
    const existing = retryPromiseRef.current;
    if (existing) return existing;
    onRetryStart(turn, "retry");
    const pending = Promise.resolve().then(() => onRetry(targetMessageId, turn.user, turn.userAttachments ?? [], globalThis.crypto.randomUUID()));
    retryPromiseRef.current = pending;
    void pending.then(
      () => {
        if (retryPromiseRef.current === pending) retryPromiseRef.current = undefined;
        onRetrySettled(turn.id, true);
      },
      () => {
        if (retryPromiseRef.current === pending) retryPromiseRef.current = undefined;
        onRetrySettled(turn.id, false);
      }
    );
    return pending;
  }, [busy, onRetry, onRetrySettled, onRetryStart, readOnly, externalAgent, running, turn]);
  const switchVersion = useCallback((direction: "prev" | "next"): Promise<void> => {
    if (readOnly || !onSwitchVersion || !turn.assistantMessageId) return Promise.resolve();
    return onSwitchVersion(turn.assistantMessageId, direction);
  }, [onSwitchVersion, readOnly, turn.assistantMessageId]);
  const canRetry = Boolean(onRetry) && !externalAgent && !readOnly && !running && !busy && Boolean(turn.user && (turn.assistantMessageId ?? turn.userMessageId));
  const dispatchMessageIds = useMemo(() => [turn.userMessageId, ...turn.steps.flatMap((step) => step.kind === "user" ? [step.messageId] : [])], [turn]);
  const executionSteps = turn.steps.filter((step) => {
    if (step.kind === "reasoning") return step.notice || step.content.trim();
    if (step.kind === "assistant") return step.content.trim();
    return true;
  });
  const completedChangedFiles = useMemo(
    () => running ? [] : listChangedFiles(turn).filter((file) => file.status === "completed"),
    [running, turn]
  );
  const emptyCompletedTurn = !running && turn.status === "completed" && !turn.assistant.trim()
    && !executionSteps.some((step) => step.kind === "reasoning" && step.notice === "compaction");
  const outcomeNotice = running ? undefined : turnOutcomeNotice(turn) ?? resumeAction?.message;
  const continueAction = !running && resumeAction && !(turn.status === "failed" && !turn.tools.length && !turn.assistant.trim())
    ? resumeAction.onResume : undefined;
  const retryAction = turn.status === "failed" && canRetry ? retry : undefined;
  return (
    <section className={`timeline-turn is-${turn.status}`}>
      {/* 定时触发的提示词不是用户说的话，只留一行标记，悬停可看原文。 */}
      {turn.notice?.project ? (
        <ProjectNoticeSource project={turn.notice.project} title={turn.notice.title} time={turn.timestamp ? formatMessageClock(Date.parse(turn.timestamp)) : undefined} />
      ) : turn.notice ? (
        <div className="automated-turn-label">{noticeLabel(turn.notice)}{turn.timestamp ? ` · ${formatMessageClock(Date.parse(turn.timestamp))}` : ""}</div>
      ) : turn.automated ? (
        <div className="automated-turn-label" title={turn.user}>定时触发{turn.timestamp ? ` · ${formatMessageClock(Date.parse(turn.timestamp))}` : ""}</div>
      ) : turn.user || turn.userAttachments?.length ? (
        <UserMessage
          steering={turn.userSteering}
          content={turn.user}
          attachments={turn.userAttachments}
          messageId={turn.userMessageId}
          pending={pending}
          hasChangedFiles={listChangedFiles(turn).length > 0}
          onCreateBranch={externalAgent || readOnly || pending ? undefined : onCreateBranch}
          onEdit={externalAgent || readOnly || pending || !onEditRequest ? undefined : () => onEditRequest(turn)}
          onOpenExternal={onOpenExternal}
          onReference={!readOnly && !pending && onReferenceMessage && turn.userMessageId ? () => onReferenceMessage(turn.userMessageId!) : undefined}
          onShowReferences={!readOnly && !pending && onShowMessageReferences && turn.userMessageId ? () => onShowMessageReferences(turn.userMessageId!) : undefined}
          onPreviewFile={onPreviewFile}
          onRegenerate={canRetry ? retry : undefined}
          onRollbackFiles={readOnly || pending || !onRollbackFiles ? undefined : () => onRollbackFiles(turn)}
          projectId={projectId}
          time={turn.timestamp}
        />
      ) : null}
      {running || executionSteps.length > 0 || turn.assistant.trim() || completedChangedFiles.length > 0 || emptyCompletedTurn ? (
      <article className="chat-message desktop-assistant-message" data-message-id={turn.assistantMessageId} data-sender="assistant" tabIndex={-1}>
        <div className="agent-response">
        {turn.notice?.replyTo ? <ReplyTo messageId={turn.notice.replyTo.messageId} text={turn.notice.replyTo.text} /> : null}
        {executionSteps.length ? (
          <ExecutionTimeline
            readOnly={readOnly}
            sessionId={sessionId}
            onPreviewFile={onPreviewFile}
            onOpenExternal={onOpenExternal}
            onResolvePermission={onResolvePermission}
            projectId={projectId}
            running={running}
            steps={executionSteps}
            thinkingSeconds={turn.reasoningDurationMs !== undefined ? Math.max(1, Math.round(turn.reasoningDurationMs / 1000)) : undefined}
          />
        ) : null}
        {emptyCompletedTurn ? <div className="execution-empty-response" role="status">本轮已结束，但没有生成回复正文。</div> : null}
        {!executionSteps.some((step) => step.kind === "assistant") && turn.assistant ? <TypewriterMarkdown active={running} content={turn.assistant} onOpenExternal={onOpenExternal} onPreviewFile={onPreviewFile} projectId={projectId} /> : null}
        {running && !suppressRunStatus ? <RunStatus turn={turn} /> : null}
        {!running && completedChangedFiles.length > 0 ? (
          <ChangesSummary files={completedChangedFiles} onPreviewFile={onPreviewFile} />
        ) : null}

        {!running ? <MessageReactions messageId={turn.assistantMessageId} side="assistant" /> : null}
        {!running && (turn.assistant.trim() || (turn.status === "completed" && turn.tools.length > 0)) ? (
          <AssistantActions
            projectId={projectId}
            sessionId={sessionId}
            turn={turn}
            skillDescriptions={skillDescriptions}
            skillLabels={skillLabels}
            content={turn.assistant}
            finishReason={turn.finishReason}
            metrics={turnMetrics(turn)}
            onCreateBranch={externalAgent || readOnly ? undefined : onCreateBranch}
            onReference={!readOnly && onReferenceMessage && turn.assistantMessageId ? () => onReferenceMessage(turn.assistantMessageId!) : undefined}
            onShowReferences={!readOnly && onShowMessageReferences && turn.assistantMessageId ? () => onShowMessageReferences(turn.assistantMessageId!) : undefined}
            onRegenerate={canRetry ? retry : undefined}
            onSwitchVersion={!readOnly && onSwitchVersion && turn.versionCount && turn.versionCount > 1 ? switchVersion : undefined}
            runMs={turn.durationMs}
            timestamp={turn.timestamp}
            usage={turn.usage}
            versionCount={turn.versionCount}
            versionIndex={turn.versionIndex}
          />
        ) : null}

        </div>
      </article>
      ) : null}
      <ProjectTaskCards messageIds={dispatchMessageIds} />
      {outcomeNotice ? <TurnOutcomeNotice message={outcomeNotice} onContinue={continueAction} onRetry={retryAction} /> : null}
      {turn.savedMessages?.length ? <SavedMessageRecovery messages={turn.savedMessages} /> : null}
      {running && turn.pendingSteering?.length ? <section aria-label="待补充本轮" aria-live="polite">{turn.pendingSteering.map(message => <div key={message.messageId} className="user-message"><small className="steering-message-label">待补充本轮</small><div className="user-bubble">{message.content}</div></div>)}</section> : null}
      {!readOnly && !running && !(turn.status === "completed" && turn.tools.length > 0) && !turn.assistant.trim() && turn.versionCount && turn.versionCount > 1 && turn.versionIndex !== undefined ? (
        <VersionSwitcher onSwitchVersion={switchVersion} versionCount={turn.versionCount} versionIndex={turn.versionIndex} />
      ) : null}
    </section>
  );
});

function TurnOutcomeNotice({ message, onContinue, onRetry }: {
  message: string;
  onContinue?(): Promise<void>;
  onRetry?(): Promise<void>;
}): React.JSX.Element {
  const [pending, setPending] = useState(false);
  const run = (action: () => Promise<void>): void => {
    if (pending) return;
    setPending(true);
    void action().catch(() => undefined).finally(() => setPending(false));
  };
  return (
    <div className="execution-empty-response turn-outcome-notice" role="status">
      <span className="turn-outcome-notice-text">{message}</span>
      {onContinue || onRetry ? (
        <span className="turn-outcome-notice-actions">
          {onContinue ? <button disabled={pending} onClick={() => run(onContinue)} title="保留已完成的步骤，接着执行上次任务" type="button"><Icon name="play" size={12} />继续</button> : null}
          {onRetry ? <button disabled={pending} onClick={() => run(onRetry)} title="重新生成本轮回复" type="button"><Icon name="refresh" size={12} />重试</button> : null}
        </span>
      ) : null}
    </div>
  );
}

const TypewriterMarkdown = memo(function TypewriterMarkdown({ active, content, onOpenExternal, onPreviewFile, projectId }: {
  active: boolean;
  content: string;
  onOpenExternal(url: string): void;
  onPreviewFile(path: string): void;
  projectId: string;
}): React.JSX.Element | null {
  const { streaming } = useChatResponseSettings();
  const typed = useTypewriter(!streaming && active ? "" : content, streaming && active);
  if (!streaming && active) return null;
  return (
    <div className={active ? "with-streaming-cursor" : undefined}>
      <MarkdownContent content={typed} streaming={active || typed !== content} onOpenExternal={onOpenExternal} onPreviewFile={onPreviewFile} projectId={projectId} />
    </div>
  );
});

export function ExecutionTimeline({ readOnly, keepActivitiesOpen = false,
  sessionId,
  onPreviewFile,
  onOpenExternal,
  onResolvePermission,
  projectId,
  running,
  steps,
  thinkingSeconds
}: {
  sessionId?: string;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
  onResolvePermission(requestId: string, result: PermissionResult): Promise<void>;
  projectId: string;
  readOnly: boolean;
  keepActivitiesOpen?: boolean;
  running: boolean;
  steps: TimelineStep[];
  thinkingSeconds?: number;
}): React.JSX.Element {
  const entries = groupExecutionSteps(steps);
  return (
    <div className="execution-timeline">
      {entries.map((entry, index) => {
        if (Array.isArray(entry)) {
          return (
            <ActivitySegment
              key={entry[0]?.id ?? "activity-segment"}
              onOpenExternal={onOpenExternal}
              onPreviewFile={onPreviewFile}
              onResolvePermission={readOnly ? undefined : onResolvePermission}
              projectId={projectId}
              running={running && (keepActivitiesOpen || index === entries.length - 1)}
              steps={entry}
              thinkingSeconds={thinkingSeconds}
            />
          );
        }
        const step = entry;
        if (step.kind === "tool" && step.tool.tool === "Task" && !readOnly) {
          return <SubagentActivity key={step.id} tool={step.tool} projectId={projectId} sessionId={sessionId} onPreviewFile={onPreviewFile} onOpenExternal={onOpenExternal} onResolvePermission={onResolvePermission} />;
        }
        if (step.kind === "reasoning") {
          if (step.notice === "compaction") {
            const notice = step.compaction ?? parseCompactionNotice(step.status);
            return <CompactionDivider count={notice.count} key={step.id} savedTokens={notice.savedTokens} summary={step.content || undefined} projectId={projectId} onPreviewFile={onPreviewFile} onOpenExternal={onOpenExternal} />;
          }
          return (
            <ActivitySegment
              key={step.id}
              onOpenExternal={onOpenExternal}
              onPreviewFile={onPreviewFile}
              onResolvePermission={readOnly ? undefined : onResolvePermission}
              projectId={projectId}
              running={running && (keepActivitiesOpen || index === entries.length - 1)}
              steps={[step]}
              thinkingSeconds={thinkingSeconds}
            />
          );
        }
        if (step.kind === "user") {
          return (
            <div className="execution-step execution-user-step user-message" data-quote-source="user" data-quote-message-id={step.messageId} key={step.id}>
              {step.delivery === "steer" ? <small className="steering-message-label">↳ 补充本轮</small> : null}
              <div className="user-bubble">
                <MarkdownContent breaks content={step.content} onOpenExternal={onOpenExternal} onPreviewFile={onPreviewFile} projectId={projectId} />
                {step.attachments?.length ? <MessageAttachments attachments={step.attachments} projectId={projectId} /> : null}
              </div>
            </div>
          );
        }
        if (step.kind === "tool" && readOnly) return <ActivitySegment key={step.id} projectId={projectId} steps={[step]} running={false} onPreviewFile={onPreviewFile} onOpenExternal={onOpenExternal} onResolvePermission={readOnly ? undefined : onResolvePermission} />;
        if (step.kind === "tool") return step.tool.tool === "AskUserQuestion"
          ? <UserInputCard key={`${sessionId}:${step.tool.runId}:${step.id}`} tool={step.tool} projectId={projectId} sessionId={sessionId} running={running} />
          : <SubagentActivity key={step.id} tool={step.tool} projectId={projectId} sessionId={sessionId} readOnly={readOnly} onPreviewFile={onPreviewFile} onOpenExternal={onOpenExternal} onResolvePermission={onResolvePermission} />;
        return <div className="execution-step execution-assistant-step" key={step.id}><TypewriterMarkdown active={running && index === entries.length - 1 && !step.completed && !step.summary} content={step.content} onOpenExternal={onOpenExternal} onPreviewFile={onPreviewFile} projectId={projectId} /></div>;
      })}
    </div>
  );
}

function groupExecutionSteps(steps: TimelineStep[]): Array<TimelineStep | ActivitySegmentStep[]> {
  const grouped: Array<TimelineStep | ActivitySegmentStep[]> = [];
  for (const step of steps) {
    if (!isGroupableStep(step)) {
      grouped.push(step);
      continue;
    }
    const last = grouped.at(-1);
    if (Array.isArray(last)) last.push(step);
    else grouped.push([step]);
  }
  return grouped;
}

function isGroupableStep(step: TimelineStep): step is ActivitySegmentStep {
  if (step.kind === "tool") return step.tool.tool !== "Task" && step.tool.tool !== "AskUserQuestion";
  return step.kind === "reasoning" && step.notice !== "compaction";
}

function UserMessage({
  steering,
  content,
  messageId,
  pending = false,
  hasChangedFiles,
  onCreateBranch,
  onEdit,
  onOpenExternal,
  onPreviewFile,
  onRegenerate,
  onRollbackFiles,
  onReference,
  onShowReferences,
  projectId,
  time,
  attachments
}: {
  steering?: boolean;
  content: string;
  messageId?: string;
  pending?: boolean;
  hasChangedFiles: boolean;
  onCreateBranch?(): void;
  onEdit?(): void;
  onOpenExternal(url: string): void;
  onPreviewFile(path: string): void;
  onRegenerate?(): Promise<void>;
  onRollbackFiles?(): void;
  onReference?(): void;
  onShowReferences?(): void;
  projectId: string;
  time?: string;
  attachments?: AttachmentReference[];
}): React.JSX.Element {
  const [animateEntry] = useState(pending);
  const { open: menuOpen, position: menuPosition, anchorRef: moreAnchorRef, menuRef, toggle, close: closeMenu } = useAnchoredMenu({ width: 248, estimatedHeight: 196, align: "end" });
  const message = useMemo(() => {
    const legacy = splitAttachmentReferences(content);
    return { text: legacy.text, attachments: attachments?.length ? attachments : legacy.attachments };
  }, [attachments, content]);
  const clock = time ? <MessageClock time={Date.parse(time)} /> : null;
  return (
    <article aria-label={pending ? "发送中" : undefined} aria-busy={pending || undefined} className={`chat-message user-message${animateEntry ? " is-entering" : ""}`} data-message-id={messageId} data-sender="user" tabIndex={-1}>
      {steering ? <small className="steering-message-label">↳ 补充本轮</small> : null}
      <div className="user-bubble">
        {message.text ? <MarkdownContent content={message.text} onOpenExternal={onOpenExternal} onPreviewFile={onPreviewFile} projectId={projectId} /> : null}
        {message.attachments.length ? <MessageAttachments attachments={message.attachments} projectId={projectId} /> : null}
      </div>
      {pending ? null : <MessageReactions messageId={messageId} side="user" />}
      <div className={`user-message-actions${menuOpen ? " is-open" : ""}`} data-time-hover-root>
        {clock}
        {!pending && <ReactionButton messageId={messageId} side="user" />}
        <CopyButton className="user-message-action" label="复制消息" size={16} value={message.text} />
        {onRegenerate ? <button aria-label="重新生成" className="user-message-action" onClick={() => { void onRegenerate(); }} title="重新生成" type="button"><Icon name="refresh" size={16} /></button> : null}
        {onEdit ? <button aria-label="编辑消息" className="user-message-action" onClick={onEdit} title="编辑消息" type="button"><Icon name="edit" size={16} /></button> : null}
        <button aria-expanded={menuOpen} aria-haspopup="menu" aria-label="更多消息操作" className="user-message-action" onClick={toggle} ref={moreAnchorRef} title="更多" type="button"><Icon name="more" size={16} /></button>
      </div>
      {menuOpen && menuPosition ? createPortal(
        <div className="message-menu" data-direction={menuPosition.direction} ref={menuRef} role="menu" style={menuPosition.style}>
          <button className="message-menu-item" onClick={() => { copyText(message.text, true); closeMenu(); }} role="menuitem" type="button"><Icon name="copy" size={14} /><span>复制为 Markdown</span></button>
          <button className="message-menu-item" onClick={() => { copyText(plainTextFromMarkdown(message.text)); closeMenu(); }} role="menuitem" type="button"><Icon name="copy" size={14} /><span>复制为纯文本</span></button>
          {onCreateBranch ? <button className="message-menu-item" onClick={() => { onCreateBranch(); closeMenu(); }} role="menuitem" type="button"><Icon name="branch" size={14} /><span>复制整个会话</span></button> : null}
          {onReference ? <button className="message-menu-item" onClick={() => { onReference(); closeMenu(); }} role="menuitem" type="button"><Icon name="at" size={14} /><span>引用消息</span></button> : null}
          {onShowReferences ? <button className="message-menu-item" onClick={() => { onShowReferences(); closeMenu(); }} role="menuitem" type="button"><Icon name="network" size={14} /><span>查看引用来源</span></button> : null}
          {onRollbackFiles ? <button className="message-menu-item" disabled={!hasChangedFiles} onClick={() => { onRollbackFiles(); closeMenu(); }} role="menuitem" title={hasChangedFiles ? "回滚本条消息产生的文件修改" : "当前消息没有可回滚的文件修改"} type="button"><Icon name="arrow-left" size={14} /><span>回滚文件</span></button> : null}
        </div>,
        document.body
      ) : null}
    </article>
  );
}

function noticeLabel(notice: NonNullable<TimelineTurn["notice"]>): string {
  // 外部消息的标题就是来源和发信人（「Telegram · 某人」）。
  if (notice.kind === "message") return notice.title ? `来自 ${notice.title}` : "来自外部消息";
  const source = notice.kind === "task" ? "后台运行" : notice.kind === "heartbeat" ? "例行检查" : "例行任务";
  return notice.title ? `来自${source} · ${notice.title}` : `来自${source}`;
}

/** 后台结论回应的那句话；点了滚到那条消息。那条不在当前时间线里时只显示文字。 */
function ReplyTo({ messageId, text }: { messageId: string; text: string }): React.JSX.Element {
  const reveal = useContext(RevealMessageContext);
  return (
    <button className="biny-reply-to" onClick={() => reveal(messageId)} title={text} type="button">
      <Icon name="corner-down-right" size={12} /><span>回复自「{text}」</span>
    </button>
  );
}

function copyText(content: string, preserveNonBreakingSpaces = false): void {
  void copyToClipboard(content, { preserveNonBreakingSpaces });
}

function plainTextFromMarkdown(content: string): string {
  return markdownPlainText(content);
}

function AssistantActions({ projectId, sessionId, turn, skillDescriptions, skillLabels, content, timestamp, metrics, runMs, usage, finishReason, onCreateBranch, onReference, onShowReferences, onRegenerate, onSwitchVersion, versionIndex, versionCount }: {
  projectId?: string;
  sessionId?: string;
  turn: TimelineTurn;
  skillDescriptions?: ReadonlyMap<string, string>;
  skillLabels?: ReadonlyMap<string, string>;
  content: string;
  timestamp?: string;
  metrics?: TurnMetrics;
  runMs?: number;
  usage?: SessionUsage;
  finishReason?: string;
  onCreateBranch?(): void;
  onReference?(): void;
  onShowReferences?(): void;
  onRegenerate?(): Promise<void>;
  onSwitchVersion?(direction: "prev" | "next"): Promise<void>;
  versionIndex?: number;
  versionCount?: number;
}): React.JSX.Element {
  const [traceOpen, setTraceOpen] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const stopSpeechRef = useRef<() => void>(undefined);
  const { showTokenUsage } = useChatResponseSettings();
  const usageRows = showTokenUsage ? buildUsageDetailRows(usage, metrics ?? {}) : [];
  const optimization = summarizeToolOptimizations(turn.tools);
  if (showTokenUsage && optimization.runs) {
    usageRows.push({ key: "optimization", label: optimization.savedTokens < 0 ? "增加上下文（估算）" : "减少上下文（估算）", value: `${Math.abs(optimization.savedTokens).toLocaleString()} tokens` },
      { key: "rtk", label: "命令输出压缩", value: `${optimization.rtkTokens.toLocaleString()} tokens` },
      { key: "ptc", label: "脚本筛选与聚合", value: `${optimization.ptcTokens.toLocaleString()} tokens` });
  }
  const tone = finishReason ? finishReasonTone(finishReason) : undefined;
  const menuItemCount = 5 + Number(Boolean(onReference)) + Number(Boolean(onShowReferences)) + (usageRows.length ? 1 : 0) + (finishReason ? 1 : 0) + ((usageRows.length || finishReason) ? 1 : 0);
  const { open: menuOpen, position: menuPosition, anchorRef: moreButtonRef, menuRef, toggle: toggleMenu, close: closeMenu } = useAnchoredMenu({ width: 248, estimatedHeight: menuItemCount * 28 + 8 });
  const usageItemRef = useRef<HTMLButtonElement>(null);
  const [usagePopover, setUsagePopover] = useState<{ top: number; left: number }>();
  const usageHideTimerRef = useRef<number | undefined>(undefined);
  const [copiedKind, setCopiedKind] = useState<"markdown" | "plain">();
  const [copyFailed, setCopyFailed] = useState(false);
  const [copyingKind, setCopyingKind] = useState<"markdown" | "plain">();
  const copyRequestRef = useRef<{ pending: boolean } | undefined>(undefined);
  const copyCloseTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    setCopiedKind(undefined);
    setCopyingKind(undefined);
    setCopyFailed(false);
    return () => {
      copyRequestRef.current = undefined;
      if (copyCloseTimerRef.current !== undefined) window.clearTimeout(copyCloseTimerRef.current);
      copyCloseTimerRef.current = undefined;
    };
  }, [menuOpen, content, projectId, sessionId, turn.assistantMessageId]);

  useEffect(() => () => {
    stopSpeechRef.current?.();
    stopSpeechRef.current = undefined;
  }, [content, projectId, sessionId, turn.assistantMessageId]);

  useEffect(() => () => {
    if (usageHideTimerRef.current !== undefined) window.clearTimeout(usageHideTimerRef.current);
  }, []);

  const toggleSpeech = (): void => {
    if (speaking) {
      stopSpeechRef.current?.();
      return;
    }
    setSpeaking(true);
    stopSpeechRef.current = speak(plainTextFromMarkdown(content), () => setSpeaking(false));
  };

  const cancelUsageHide = useCallback((): void => {
    if (usageHideTimerRef.current === undefined) return;
    window.clearTimeout(usageHideTimerRef.current);
    usageHideTimerRef.current = undefined;
  }, []);

  const scheduleUsageHide = useCallback((): void => {
    cancelUsageHide();
    usageHideTimerRef.current = window.setTimeout(() => {
      usageHideTimerRef.current = undefined;
      setUsagePopover(undefined);
    }, 80);
  }, [cancelUsageHide]);

  const showUsagePopover = useCallback((): void => {
    if (!usageRows.length) return;
    cancelUsageHide();
    const anchor = usageItemRef.current?.getBoundingClientRect();
    if (!anchor) return;
    const gap = 10;
    const width = 240;
    let left = anchor.right + gap + width <= window.innerWidth ? anchor.right + gap : anchor.left - gap - width;
    left = Math.min(Math.max(gap, left), Math.max(gap, window.innerWidth - width - gap));
    const top = Math.min(Math.max(anchor.top + anchor.height / 2, gap), window.innerHeight - gap);
    setUsagePopover({ top, left });
  }, [usageRows.length, cancelUsageHide]);

  useEffect(() => {
    if (menuOpen) return;
    cancelUsageHide();
    setUsagePopover(undefined);
  }, [menuOpen, cancelUsageHide]);

  const copyAs = async (kind: "markdown" | "plain"): Promise<void> => {
    if (copyRequestRef.current?.pending) return;
    if (copyCloseTimerRef.current !== undefined) window.clearTimeout(copyCloseTimerRef.current);
    copyCloseTimerRef.current = undefined;
    const request = { pending: true };
    copyRequestRef.current = request;
    setCopyingKind(kind);
    setCopiedKind(undefined);
    setCopyFailed(false);
    const copied = await copyToClipboard(kind === "markdown" ? content : plainTextFromMarkdown(content), { preserveNonBreakingSpaces: kind === "markdown" });
    if (copyRequestRef.current !== request) return;
    request.pending = false;
    setCopyingKind(undefined);
    if (!copied) {
      setCopyFailed(true);
      return;
    }
    setCopiedKind(kind);
    copyCloseTimerRef.current = window.setTimeout(() => {
      copyCloseTimerRef.current = undefined;
      if (copyRequestRef.current !== request) return;
      setCopiedKind(undefined);
      closeMenu();
    }, 800);
  };

  const durationText = useMemo(() => {
    const parts: string[] = [];
    if (timestamp) {
      parts.push(formatMessageClock(Date.parse(timestamp)));
    }
    if (runMs !== undefined) {
      parts.push(`Worked for ${formatDuration(runMs)}`);
    } else if (metrics?.llmMs !== undefined) {
      parts.push(`LLM ${formatDuration(metrics.llmMs)}`);
    }
    return parts.join(" · ");
  }, [runMs, metrics, timestamp]);
  const hasContent = content.trim().length > 0;
  const hasInfoSection = usageRows.length > 0 || Boolean(finishReason);
  return (
    <div className={`assistant-actions${menuOpen ? " is-open" : ""}`}>
      <div className="assistant-actions-duration">
        <Icon name="activity" size={14} />
        <span>{durationText}</span>
      </div>
      <div className="assistant-actions-buttons">
        <ReactionButton messageId={turn.assistantMessageId} side="assistant" />
        {hasContent ? <CopyButton className="assistant-action" label="复制回复" size={16} value={content} /> : null}
        {hasContent && speechSupported() ? (
          <button aria-label={speaking ? "停止朗读" : "朗读回复"} className={`assistant-action${speaking ? " is-active" : ""}`} onClick={toggleSpeech} title={speaking ? "停止朗读" : "朗读回复"} type="button"><Icon name={speaking ? "volume-off" : "volume"} size={16} /></button>
        ) : null}
        {onRegenerate ? (
          <button aria-label="重新生成" className="assistant-action" onClick={() => { void onRegenerate(); }} title="重新生成" type="button"><Icon name="refresh" size={16} /></button>
        ) : null}
        {onSwitchVersion && versionCount !== undefined && versionCount > 1 && versionIndex !== undefined ? (
          <VersionSwitcher
            onSwitchVersion={onSwitchVersion}
            versionCount={versionCount}
            versionIndex={versionIndex}
          />
        ) : null}
        <button aria-expanded={menuOpen} aria-haspopup="menu" aria-label="更多回复操作" className="assistant-action" onClick={toggleMenu} ref={moreButtonRef} title="更多" type="button"><Icon name="more" size={16} /></button>
      </div>
      {menuOpen && menuPosition ? createPortal(
        <div
          className="message-menu"
          data-direction={menuPosition.direction}
          onClick={(event) => event.stopPropagation()}
          ref={menuRef}
          role="menu"
          style={menuPosition.style}
        >
          <MessageContextMenu
            tools={turn.tools.map((tool) => tool.tool)}
            skills={turn.skills}
            selectedSkills={turn.capabilitySelection?.skills}
            skillCalls={turn.tools}
            skillLabels={skillLabels}
            descriptions={skillDescriptions}
            memoryRecallDegraded={turn.memoryRecallDegraded}
          />
          {hasInfoSection ? (
            <>
              {usageRows.length ? (
                <button
                  className="message-menu-item"
                  onBlur={scheduleUsageHide}
                  onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
                  onFocus={showUsagePopover}
                  onMouseEnter={showUsagePopover}
                  onMouseLeave={scheduleUsageHide}
                  ref={usageItemRef}
                  role="menuitem"
                  type="button"
                >
                  <Icon name="info" size={14} /><span>用量</span>
                </button>
              ) : null}
              {finishReason && tone ? (
                <div className="message-menu-item is-static" role="menuitem">
                  <span aria-hidden="true" className={`finish-reason-dot is-${tone}`} />
                  <span className="finish-reason-label">结束原因</span>
                  <span className="finish-reason-value">{finishReason}</span>
                </div>
              ) : null}
              <div className="message-menu-separator" />
            </>
          ) : null}
          {hasContent ? (
            <>
              <button aria-label="复制为 Markdown" aria-busy={copyingKind === "markdown"} disabled={copyingKind !== undefined} className={`message-menu-item${copiedKind === "markdown" ? " is-success" : ""}`} onClick={() => { void copyAs("markdown"); }} role="menuitem" type="button">
                <Icon name={copiedKind === "markdown" ? "check" : "copy"} size={14} /><span>复制为 Markdown</span>
              </button>
              <button aria-label="复制为纯文本" aria-busy={copyingKind === "plain"} disabled={copyingKind !== undefined} className={`message-menu-item${copiedKind === "plain" ? " is-success" : ""}`} onClick={() => { void copyAs("plain"); }} role="menuitem" type="button">
                <Icon name={copiedKind === "plain" ? "check" : "file-text"} size={14} /><span>复制为纯文本</span>
              </button>
            </>
          ) : null}
          {copyFailed ? <div className="message-menu-item is-static is-danger" role="alert">复制失败，请重试或手动复制</div> : null}
          <button className="message-menu-item" role="menuitem" type="button" onClick={() => { closeMenu(); setTraceOpen(true); }}><Icon name="activity" size={14} /><span>查看 Trace</span></button>
          <div className="message-menu-separator" role="separator" />
          {onCreateBranch ? <button className="message-menu-item" onClick={() => { onCreateBranch(); closeMenu(); }} role="menuitem" type="button"><Icon name="branch" size={14} /><span>复制整个会话</span></button> : null}
          {onReference ? <button className="message-menu-item" onClick={() => { onReference(); closeMenu(); }} role="menuitem" type="button"><Icon name="at" size={14} /><span>引用消息</span></button> : null}
          {onShowReferences ? <button className="message-menu-item" onClick={() => { onShowReferences(); closeMenu(); }} role="menuitem" type="button"><Icon name="network" size={14} /><span>查看引用来源</span></button> : null}
        </div>,
        document.body
      ) : null}
      {traceOpen ? <ExecutionTraceDialog projectId={projectId} sessionId={sessionId} turn={turn} onClose={() => setTraceOpen(false)} /> : null}
      {usagePopover && usageRows.length ? createPortal(
        <div
          className="usage-detail-popover"
          onMouseEnter={cancelUsageHide}
          onMouseLeave={scheduleUsageHide}
          role="status"
          style={{ top: usagePopover.top, left: usagePopover.left }}
        >
          <div className="usage-detail-title">用量</div>
          <div className="usage-detail-rows">
            {usageRows.map((row) => (
              <div className="usage-detail-row" key={row.key}>
                <span className="usage-detail-label">{row.label}</span>
                <span className="usage-detail-value">{row.value}</span>
              </div>
            ))}
          </div>
        </div>,
        document.body
      ) : null}
    </div>
  );
}

function VersionSwitcher({ onSwitchVersion, versionIndex, versionCount }: {
  onSwitchVersion(direction: "prev" | "next"): Promise<void>;
  versionIndex: number;
  versionCount: number;
}): React.JSX.Element {
  const [pending, setPending] = useState<"prev" | "next">();
  const switchVersion = async (direction: "prev" | "next"): Promise<void> => {
    if (pending) return;
    setPending(direction);
    try {
      await onSwitchVersion(direction);
    } finally {
      setPending(undefined);
    }
  };
  return (
    <div aria-label="回复版本" className="message-version-switcher">
      <button
        aria-label="上一版本"
        className="assistant-action message-version-button"
        disabled={pending !== undefined}
        onClick={() => { void switchVersion("prev"); }}
        title="上一版本"
        type="button"
      >‹</button>
      <span className="message-version-count">{versionIndex + 1} / {versionCount}</span>
      <button
        aria-label="下一版本"
        className="assistant-action message-version-button"
        disabled={pending !== undefined}
        onClick={() => { void switchVersion("next"); }}
        title="下一版本"
        type="button"
      >›</button>
    </div>
  );
}

function MessageAttachments({ attachments, projectId }: { attachments: AttachmentReference[]; projectId: string }): React.JSX.Element {
  return (
    <div className="message-attachments">
      {attachments.map((attachment) => (
        <AttachmentCard attachment={attachment} key={attachment.path} projectId={projectId} />
      ))}
    </div>
  );
}
