/**
 * 运行中追加消息的可见队列。
 *
 * 排序和操作都回写 Runtime 权威状态；组件只保留编辑框、拖拽反馈和请求中状态。
 */
import React, { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { QueuedRunMessageSnapshot } from "../../../../../runtime/agentEvents.js";
import { Icon } from "../Icon.js";

interface QueuedMessagesProps {
  lastQueuedRef?: React.RefObject<HTMLButtonElement | null>;
  onReturnToDraft?(): void;
  messages: readonly QueuedRunMessageSnapshot[];
  running: boolean;
  onRemove(messageId: string): Promise<void>;
  onMove(messageId: string, targetMessageId: string, placeAfter: boolean): Promise<void>;
  onSteer(messageId: string): Promise<void>;
  onSendNow(): Promise<void>;
  onUpdate(messageId: string, input: string): Promise<void>;
  onError(message: string): void;
}

export function QueuedMessages({ messages, running, lastQueuedRef, onReturnToDraft, onRemove, onMove, onSteer, onSendNow, onUpdate, onError }: QueuedMessagesProps): React.JSX.Element | null {
  const [editing, setEditing] = useState<{ messageId: string; content: string }>();
  const [draggingId, setDraggingId] = useState<string>();
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const composing = useRef(false);
  const editPending = useRef(false);
  const lastMoveRef = useRef<string | undefined>(undefined);

  if (!messages.length && !editing) return null;

  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    setBusyIds((current) => new Set(current).add(key));
    try {
      await action();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyIds((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const commitEdit = async (): Promise<boolean> => {
    const current = editing;
    if (!current || editPending.current) return false;
    if (!messages.some(message => message.messageId === current.messageId)) return false;
    const content = current.content.trim();
    editPending.current = true;
    try {
      await onUpdate(current.messageId, content);
      setEditing((latest) => latest?.messageId === current.messageId && latest.content === current.content ? undefined : latest);
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      editPending.current = false;
    }
  };
  // 运行中先停止当前任务再发送；暂停后队列被保留，直接按原顺序发送。
  const sendLabel = running ? "停止当前任务并发送队列" : "按顺序发送队列";

  return (
    <section aria-label={`${String(messages.length)} 条待发送消息`} className="biny-queued-messages">
      <header className="biny-queued-messages-header">
        <span><Icon name="timer" size={17} />{messages.length} 条待发送消息{running ? null : <small className="biny-queued-messages-held" title="发送新消息时会先发出这些消息">任务已暂停</small>}</span>
        <button
          aria-label={sendLabel}
          className="biny-queued-send-now"
          disabled={busyIds.has("all")}
          onClick={() => { void run("all", onSendNow); }}
          title={sendLabel}
          type="button"
        >
          <Icon name="arrow-up" size={17} /><span>{running ? "停止并发送" : "发送"}</span>
        </button>
      </header>
      <div className="biny-queued-message-list">
        {editing && !messages.some(message => message.messageId === editing.messageId) ? <div role="status">
          原消息已离开队列，修改未发送。
          <textarea aria-label="未发送的修改" readOnly value={editing.content} />
          <button type="button" onClick={() => { setEditing(undefined); onReturnToDraft?.(); }}>关闭</button>
        </div> : null}
        {messages.map((message, index) => {
          const isEditing = editing?.messageId === message.messageId;
          const pending = busyIds.has(message.messageId);
          return (
            <div
              className={`biny-queued-message-row${draggingId === message.messageId ? " is-dragging" : ""}`}
              draggable={!isEditing && !pending}
              key={message.messageId}
              onDragEnd={() => {
                setDraggingId(undefined);
                lastMoveRef.current = undefined;
              }}
              onDragOver={(event) => {
                if (!draggingId || draggingId === message.messageId) return;
                event.preventDefault();
                const bounds = event.currentTarget.getBoundingClientRect();
                const placeAfter = event.clientY > bounds.top + bounds.height / 2;
                const moveKey = `${draggingId}:${message.messageId}:${placeAfter ? "after" : "before"}`;
                if (lastMoveRef.current === moveKey) return;
                lastMoveRef.current = moveKey;
                void onMove(draggingId, message.messageId, placeAfter).catch((error: unknown) => {
                  onError(error instanceof Error ? error.message : String(error));
                });
              }}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", message.messageId);
                const row = event.currentTarget;
                row.classList.add("is-drag-preview");
                window.requestAnimationFrame(() => {
                  row.classList.remove("is-drag-preview");
                  setDraggingId(message.messageId);
                });
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDraggingId(undefined);
                lastMoveRef.current = undefined;
              }}
            >
              <span aria-hidden="true" className="biny-queued-message-grip" title="拖动或按 Alt+↑/↓ 重新排序">
                <Icon name="grip-vertical" size={14} />
              </span>
              {isEditing ? (
                <textarea
                  aria-label="编辑待发送消息"
                  autoFocus
                  onBlur={() => { if (!composing.current) void commitEdit(); }}
                  onCompositionStart={() => { composing.current = true; }}
                  onCompositionEnd={() => { composing.current = false; }}
                  onChange={(event) => setEditing({ messageId: message.messageId, content: event.target.value })}
                  onKeyDown={(event) => {
                    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      flushSync(() => setEditing(undefined));
                      onReturnToDraft?.();
                    } else if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      // 保存后编辑框卸载，焦点回到主输入框，不落到页面 body。
                      void commitEdit().then((committed) => { if (committed) onReturnToDraft?.(); });
                    }
                  }}
                  rows={Math.min(6, Math.max(1, editing.content.split("\n").length))}
                  value={editing.content}
                />
              ) : (
                <button
                  ref={index === messages.length - 1 ? lastQueuedRef : undefined}
                  className="biny-queued-message-content"
                  disabled={pending}
                  onClick={() => setEditing({ messageId: message.messageId, content: message.content })}
                  onKeyDown={(event) => {
                    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                    const up = event.key === "ArrowUp";
                    const target = messages[up ? index - 1 : index + 1];
                    event.preventDefault();
                    if (target) void run(message.messageId, async () => await onMove(message.messageId, target.messageId, !up));
                  }}
                  title="点击编辑；Alt+↑/↓ 调整顺序"
                  type="button"
                >
                  {message.content || `[${String(message.attachmentCount)} 个文件]`}
                </button>
              )}
              {running && !isEditing ? (
                <button className="biny-queued-message-steer" disabled={pending} onClick={() => { void run(message.messageId, async () => await onSteer(message.messageId)); }} title="立即把这条消息注入正在生成的回答" type="button">
                  <Icon name="corner-down-right" size={14} />
                  <span>插话</span>
                </button>
              ) : null}
              <button aria-label="删除" className="biny-queued-message-delete" disabled={pending} onMouseDown={(event) => { event.preventDefault(); }} onClick={() => { void run(message.messageId, async () => await onRemove(message.messageId)); }} title="删除" type="button"><Icon name="trash" size={14} /></button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
