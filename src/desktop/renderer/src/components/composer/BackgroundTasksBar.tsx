/**
 * 输入框下方的后台 Shell 任务状态条与按需详情浮层。
 *
 * 状态快照由 Runtime 推送（无全局轮询）；日志正文和停止控制只在用户展开或点击时按需请求，
 * 收起、关闭或切换会话时立即取消在途轮询并丢弃迟到结果。
 */
import React, { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { BackgroundProcessSnapshot, BackgroundProcessState } from "../../../../../runtime/agentEvents.js";
import type {
  DesktopBackgroundProcessOutputOptions,
  DesktopBackgroundProcessOutputResult
} from "../../../../protocol.js";
import { useClosingPresence } from "../../useClosingPresence.js";
import { Icon } from "../Icon.js";
import { ComposerPopover } from "./ComposerPopover.js";
import {
  backgroundTaskSummaryText,
  formatBackgroundProcessDuration,
  isBackgroundProcessActive,
  sortBackgroundProcesses
} from "./backgroundTaskPresentation.js";

const LOG_POLL_INTERVAL_MS = 1_000;
const LOG_PAGE_BYTES = 32 * 1024;
const MAX_DISPLAY_LOG_CHARS = 64 * 1024;

interface BackgroundTasksBarProps {
  sessionId?: string;
  processes: readonly BackgroundProcessSnapshot[];
  onReadOutput?(processId: string, options?: DesktopBackgroundProcessOutputOptions): Promise<DesktopBackgroundProcessOutputResult>;
  onStopProcess?(processId: string): Promise<BackgroundProcessSnapshot>;
  onOpenExternal?(url: string): void;
  onError?(message: string): void;
}

interface ProcessLogState {
  content: string;
  nextOffset: number;
  omittedBefore: boolean;
  gap?: { startOffset: number; endOffset: number };
  logError?: string;
  loading: boolean;
  error?: string;
}

export const BackgroundTasksBar = memo(function BackgroundTasksBar({
  sessionId,
  processes,
  onReadOutput,
  onStopProcess,
  onOpenExternal,
  onError
}: BackgroundTasksBarProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string>();
  const [dismissedSignature, setDismissedSignature] = useState<string>();
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [stopErrors, setStopErrors] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const presence = useClosingPresence(open);

  const sorted = useMemo(() => sortBackgroundProcesses(processes), [processes]);
  const summary = useMemo(() => backgroundTaskSummaryText(sorted), [sorted]);
  const finishedSignature = useMemo(
    () => `${sessionId ?? ""}:${sorted.map((item) => `${item.processId}:${item.state}:${item.exitedAt ?? ""}`).join(",")}`,
    [sessionId, sorted]
  );

  // 切换会话时收起浮层并重置展开项。
  useEffect(() => {
    setOpen(false);
    setExpandedId(undefined);
    setStopErrors({});
  }, [sessionId]);

  // 有新的运行中任务时清除之前的已结束收起标记。
  useEffect(() => {
    if (summary.runningCount > 0) setDismissedSignature(undefined);
  }, [summary.runningCount]);

  // 浮层打开且存在运行中任务时每秒刷新耗时；关闭或全部结束后不启动计时器。
  useEffect(() => {
    if (!open || summary.runningCount === 0) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [open, summary.runningCount]);

  // 外部点击与 Escape 关闭浮层。
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(".biny-bg-tasks-popover") || event.target.closest(".biny-bg-tasks-bar")) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const toggleOpen = useCallback((): void => {
    const next = !open;
    setOpen(next);
    if (next && sorted.length === 1) {
      setExpandedId(sorted[0]!.processId);
    }
  }, [open, sorted]);

  const handleStop = useCallback(async (processId: string): Promise<void> => {
    if (!onStopProcess || stoppingIds.has(processId)) return;
    setStoppingIds((current) => new Set(current).add(processId));
    setStopErrors((current) => {
      if (!(processId in current)) return current;
      const next = { ...current };
      delete next[processId];
      return next;
    });
    try {
      await onStopProcess(processId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStopErrors((current) => ({ ...current, [processId]: message }));
      onError?.(message);
    } finally {
      setStoppingIds((current) => {
        const next = new Set(current);
        next.delete(processId);
        return next;
      });
    }
  }, [onError, onStopProcess, stoppingIds]);

  if (sorted.length === 0) return null;
  if (!open && summary.runningCount === 0 && dismissedSignature === finishedSignature) return null;

  const toneClass = summary.runningCount > 0
    ? "is-running"
    : summary.failedCount > 0
      ? "is-failed"
      : "is-finished";

  return (
    <div className={`biny-bg-tasks-bar ${toneClass}`} ref={anchorRef}>
      <button
        aria-controls={open ? popoverId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="biny-bg-tasks-trigger"
        onClick={toggleOpen}
        ref={triggerRef}
        type="button"
      >
        <span className={summary.runningCount > 0 ? "biny-bg-tasks-label biny-bg-tasks-shimmer" : "biny-bg-tasks-label"} role="status">
          {summary.label}
        </span>
      </button>
      {summary.runningCount === 0 && !open ? (
        <button
          aria-label="收起后台任务提示"
          className="biny-bg-tasks-dismiss"
          onClick={() => setDismissedSignature(finishedSignature)}
          title="收起"
          type="button"
        >
          <Icon name="close" size={12} />
        </button>
      ) : null}
      {presence.present ? (
        <ComposerPopover
          align="start"
          anchorRef={anchorRef}
          className="composer-popover biny-composer-popover biny-bg-tasks-popover"
          phase={presence.phase}
        >
          <div aria-label="后台任务" className="biny-bg-tasks-panel" id={popoverId} role="dialog">
            <header className="biny-bg-tasks-header">
              <div className="biny-bg-tasks-header-title">
                <Icon name="terminal" size={14} />
                <strong>后台任务</strong>
                <span className="biny-bg-tasks-count">
                  {summary.runningCount > 0 ? `${summary.runningCount} 运行中` : `共 ${sorted.length} 个`}
                </span>
              </div>
              <button
                aria-label="关闭后台任务列表"
                className="biny-bg-tasks-close"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                title="关闭"
                type="button"
              >
                <Icon name="close" size={14} />
              </button>
            </header>
            <div className="biny-bg-tasks-list">
              {sorted.map((item) => (
                <BackgroundTaskRow
                  key={item.processId}
                  expanded={expandedId === item.processId}
                  nowMs={nowMs}
                  onOpenExternal={onOpenExternal}
                  onReadOutput={onReadOutput}
                  onStop={() => void handleStop(item.processId)}
                  onToggleExpand={() => setExpandedId((current) => current === item.processId ? undefined : item.processId)}
                  process={item}
                  sessionId={sessionId}
                  stopError={stopErrors[item.processId]}
                  stopping={stoppingIds.has(item.processId)}
                />
              ))}
            </div>
          </div>
        </ComposerPopover>
      ) : null}
    </div>
  );
});

interface BackgroundTaskRowProps {
  sessionId?: string;
  process: BackgroundProcessSnapshot;
  expanded: boolean;
  nowMs: number;
  stopping: boolean;
  stopError?: string;
  onToggleExpand(): void;
  onReadOutput?(processId: string, options?: DesktopBackgroundProcessOutputOptions): Promise<DesktopBackgroundProcessOutputResult>;
  onStop(): void;
  onOpenExternal?(url: string): void;
}

function BackgroundTaskRow({
  sessionId,
  process,
  expanded,
  nowMs,
  stopping,
  stopError,
  onToggleExpand,
  onReadOutput,
  onStop,
  onOpenExternal
}: BackgroundTaskRowProps): React.JSX.Element {
  const active = isBackgroundProcessActive(process.state);
  const title = process.description?.trim() || process.command;
  const showCommandLine = Boolean(process.description?.trim() && process.description.trim() !== process.command.trim());
  const duration = formatBackgroundProcessDuration(process.startedAt, process.exitedAt, nowMs);
  const statusText = stateLabel(process);
  const readinessText = readinessLabel(process.readiness);

  return (
    <div className={`biny-bg-task-item is-${process.state}${expanded ? " is-expanded" : ""}`}>
      <div className="biny-bg-task-row">
        <button
          aria-expanded={expanded}
          className="biny-bg-task-summary"
          onClick={onToggleExpand}
          type="button"
        >
          <span className={`biny-bg-task-status-icon is-${process.state}`} aria-hidden="true">
            {active ? <Icon className="biny-bg-task-spinner" name="loader" size={14} />
              : process.state === "exited" ? <Icon name="circle-check" size={14} />
                : process.state === "failed" ? <Icon name="circle-close" size={14} />
                  : <Icon name="stop" size={11} />}
          </span>
          <span className="biny-bg-task-copy">
            <span className="biny-bg-task-title" title={title}>{title}</span>
            {showCommandLine ? <code className="biny-bg-task-command" title={process.command}>{process.command}</code> : null}
            <span className="biny-bg-task-meta">
              <span>{statusText}</span>
              {duration ? <span>{duration}</span> : null}
              {readinessText ? <span>{readinessText}</span> : null}
            </span>
          </span>
        </button>
        <div className="biny-bg-task-actions">
          {process.url && onOpenExternal ? (
            <button
              aria-label={`打开 ${process.url}`}
              className="biny-bg-task-action"
              onClick={() => onOpenExternal(process.url!)}
              title={process.url}
              type="button"
            >
              <Icon name="external" size={13} />
            </button>
          ) : null}
          {active ? (
            <button
              aria-busy={stopping || undefined}
              aria-label={`停止 ${title}`}
              className="biny-bg-task-stop"
              disabled={stopping}
              onClick={onStop}
              type="button"
            >
              {stopping ? "停止中…" : "停止"}
            </button>
          ) : null}
          <button
            aria-expanded={expanded}
            aria-label={expanded ? "收起日志" : "查看日志"}
            className="biny-bg-task-action biny-bg-task-chevron"
            onClick={onToggleExpand}
            title={expanded ? "收起日志" : "查看日志"}
            type="button"
          >
            <Icon name="chevron" size={13} />
          </button>
        </div>
      </div>
      {stopError ? <p className="biny-bg-task-error" role="alert">{stopError}</p> : null}
      {expanded ? (
        <BackgroundTaskLog
          active={active}
          onReadOutput={onReadOutput}
          processId={process.processId}
          sessionId={sessionId}
          state={process.state}
        />
      ) : null}
    </div>
  );
}

function BackgroundTaskLog({
  sessionId,
  processId,
  state,
  active,
  onReadOutput
}: {
  sessionId?: string;
  processId: string;
  state: BackgroundProcessState;
  active: boolean;
  onReadOutput?(processId: string, options?: DesktopBackgroundProcessOutputOptions): Promise<DesktopBackgroundProcessOutputResult>;
}): React.JSX.Element {
  const [log, setLog] = useState<ProcessLogState>({
    content: "",
    nextOffset: 0,
    omittedBefore: false,
    loading: true
  });
  const [reloadToken, setReloadToken] = useState(0);
  const preRef = useRef<HTMLPreElement>(null);
  const stickToBottom = useRef(true);
  const cursorRef = useRef<{ identity: string; initialized: boolean; nextOffset: number }>({
    identity: `${sessionId ?? ""}:${processId}`,
    initialized: false,
    nextOffset: 0
  });

  useEffect(() => {
    const identity = `${sessionId ?? ""}:${processId}`;
    if (cursorRef.current.identity !== identity) {
      cursorRef.current = { identity, initialized: false, nextOffset: 0 };
      setLog({ content: "", nextOffset: 0, omittedBefore: false, loading: true });
    }
  }, [sessionId, processId]);

  useEffect(() => {
    if (!onReadOutput) {
      setLog((current) => ({ ...current, loading: false, error: "当前环境不支持读取后台日志。" }));
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const pull = async (): Promise<void> => {
      const cursor = cursorRef.current;
      const options: DesktopBackgroundProcessOutputOptions = cursor.initialized
        ? { offset: cursor.nextOffset, maxBytes: LOG_PAGE_BYTES }
        : { fromEnd: true, maxBytes: LOG_PAGE_BYTES };
      try {
        const result = await onReadOutput(processId, options);
        if (cancelled) return;
        const { output, process } = result;
        const isInitial = !cursor.initialized;
        cursor.initialized = true;
        cursor.nextOffset = output.nextOffset;
        setLog((current) => {
          const nextContent = isInitial || output.gap
            ? trimLogTail(output.content)
            : trimLogTail(`${current.content}${output.content}`);
          return {
            content: nextContent,
            nextOffset: output.nextOffset,
            omittedBefore: isInitial ? output.omittedBefore : current.omittedBefore || output.omittedBefore,
            gap: output.gap,
            logError: output.logError,
            loading: false,
            error: undefined
          };
        });
        const stillRunning = isBackgroundProcessActive(process.state);
        if (output.hasMore) {
          timer = setTimeout(() => { void pull(); }, 50);
        } else if (stillRunning) {
          timer = setTimeout(() => { void pull(); }, LOG_POLL_INTERVAL_MS);
        }
      } catch (error) {
        if (cancelled) return;
        setLog((current) => ({
          ...current,
          loading: false,
          error: error instanceof Error ? error.message : String(error)
        }));
      }
    };

    void pull();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active, onReadOutput, processId, reloadToken, sessionId, state]);

  useEffect(() => {
    const element = preRef.current;
    if (!element || !stickToBottom.current) return;
    element.scrollTop = element.scrollHeight;
  }, [log.content]);

  return (
    <div className="biny-bg-task-log">
      {log.omittedBefore || log.gap ? (
        <div className="biny-bg-task-log-note">仅展示最近一段输出</div>
      ) : null}
      {log.logError ? (
        <div className="biny-bg-task-log-note is-warning">{log.logError}</div>
      ) : null}
      {log.error ? (
        <div className="biny-bg-task-log-error" role="alert">
          <span>{log.error}</span>
          <button
            onClick={() => {
              cursorRef.current.initialized = false;
              setLog((current) => ({ ...current, loading: true, error: undefined }));
              setReloadToken((value) => value + 1);
            }}
            type="button"
          >
            重试
          </button>
        </div>
      ) : (
        <pre
          className="biny-bg-task-log-output"
          onScroll={(event) => {
            const element = event.currentTarget;
            stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
          }}
          ref={preRef}
        >
          {log.loading && !log.content ? "正在读取日志…" : log.content || "暂无输出"}
        </pre>
      )}
    </div>
  );
}

function stateLabel(process: BackgroundProcessSnapshot): string {
  switch (process.state) {
    case "starting":
      return "启动中";
    case "running":
      return "运行中";
    case "exited":
      return "已完成";
    case "stopped":
      return "已停止";
    case "failed":
      return process.exitCode !== undefined ? `失败 (退出码 ${process.exitCode})`
        : process.signal ? `失败 (${process.signal})` : "失败";
  }
}

function readinessLabel(readiness: BackgroundProcessSnapshot["readiness"]): string | undefined {
  if (!readiness) return undefined;
  switch (readiness.status) {
    case "ready":
      return "已就绪";
    case "pending":
      return "等待就绪";
    case "timed_out":
      return "就绪超时";
    case "failed":
      return "就绪失败";
  }
}

function trimLogTail(text: string): string {
  return text.length <= MAX_DISPLAY_LOG_CHARS ? text : text.slice(-MAX_DISPLAY_LOG_CHARS);
}
