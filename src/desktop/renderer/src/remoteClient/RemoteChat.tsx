/**
 * 远程会话页：直接复用桌面端 MessageTimeline / ChatScroll，按主机推送的同一套 TimelineTurn 渲染
 * 工具卡、思考、diff 与授权，保证远程与本地客户端展示一致。
 * 重试、编辑、分叉、回滚与引用需要本机能力，远程端隐藏或明确拒绝。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RemoteView } from "../../../../remote/api.js";
import type { RemoteHostConnection } from "../../../../remote/client.js";
import type { TimelineTurn } from "../sessionTimeline.js";
import { MessageTimeline } from "../components/MessageTimeline.js";
import { ChatScroll } from "../components/workspace/ChatScroll.js";
import { remotePermissionRequest, remoteUnsupported, setRemoteBridgeTarget } from "./remoteBridge.js";
import { mergeRemoteTurn } from "./remoteTurns.js";

const terminalEvents = new Set(["run.completed", "run.blocked", "run.incomplete", "run.cancelled", "run.aborted", "run.failed"]);

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function RemoteChat({ connection, projectId, sessionId }: { connection?: RemoteHostConnection; projectId: string; sessionId: string }): React.JSX.Element {
  const [view, setView] = useState<RemoteView>();
  const [turns, setTurns] = useState<TimelineTurn[]>();
  const [totalTurns, setTotalTurns] = useState<number>();
  const [turnLimit, setTurnLimit] = useState(20);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const turnLimitRef = useRef(turnLimit);
  useEffect(() => { turnLimitRef.current = turnLimit; }, [turnLimit]);

  const refresh = useCallback(async (limit = turnLimitRef.current): Promise<void> => {
    if (!connection) return;
    try {
      const page = await connection.request<{ turns: TimelineTurn[]; total?: number }>({ method: "timeline", sessionId, turns: limit });
      setTurns(page.turns);
      setTotalTurns(page.total);
    } catch (cause) { setError(message(cause, "读取会话失败。")); }
  }, [connection, sessionId]);

  useEffect(() => {
    setTurns(undefined);
    setTotalTurns(undefined);
    setTurnLimit(20);
    setView(undefined);
  }, [projectId, sessionId]);

  useEffect(() => {
    if (!connection) {
      setRemoteBridgeTarget(undefined);
      return;
    }
    setRemoteBridgeTarget({ connection, sessionId });
    void connection.request<RemoteView>({ method: "open", projectId, sessionId }).then(setView, cause => setError(message(cause, "打开会话失败。")));
    void refresh();
    const offTurn = connection.onTurn(update => { if (update.sessionId === sessionId) setTurns(current => mergeRemoteTurn(current ?? [], update.turn)); });
    const offUpdate = connection.onUpdate(update => {
      if (update.view.sessionId !== sessionId) return;
      setView(update.view);
      // 回合结束后以落盘结果为准重读一次，合并实时投影与历史的身份差异。
      if (update.event && terminalEvents.has(update.event) && !refreshTimer.current) {
        refreshTimer.current = setTimeout(() => { refreshTimer.current = undefined; void refresh(); }, 300);
      }
    });
    return () => {
      offTurn(); offUpdate(); setRemoteBridgeTarget(undefined);
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = undefined;
    };
  }, [connection, projectId, sessionId, refresh]);

  const run = view?.state.kind === "runs" ? view.state : undefined;
  const act = async (work: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    setBusy(true); setError("");
    try { await work(); return true; }
    catch (cause) { setError(message(cause, fallback)); return false; }
    finally { setBusy(false); }
  };
  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (!connection || busy || run || !text) return;
    if (await act(() => connection.request({ method: "send", sessionId, text }), "发送失败；结果未知时请先确认会话记录再重发。")) setDraft("");
  };
  const loadOlder = async (): Promise<void> => {
    if (!connection || loadingOlder) return;
    const nextLimit = turnLimit + 20;
    setTurnLimit(nextLimit);
    setLoadingOlder(true);
    try { await refresh(nextLimit); }
    finally { setLoadingOlder(false); }
  };
  const unsupported = (): Promise<void> => { setError(remoteUnsupported); return Promise.resolve(); };
  const hasOlderTurns = turns !== undefined && totalTurns !== undefined && turns.length < totalTurns;

  return <div className="rc-chat">
    <div className="biny-chat-body rc-chat-body">
      {turns === undefined ? <p className="rc-muted rc-pad">正在读取会话…</p> : turns.length === 0 ? <p className="rc-muted rc-pad">这个会话还没有消息。</p> :
        <ChatScroll sessionId={sessionId} streaming={Boolean(run)}>
          {hasOlderTurns ? (
            <div className="rc-history-more">
              <button type="button" className="rc-button rc-ghost" disabled={!connection || loadingOlder} aria-busy={loadingOlder} onClick={() => void loadOlder()}>
                {loadingOlder ? "正在加载…" : `加载更早消息（还有 ${totalTurns! - turns.length} 轮）`}
              </button>
            </div>
          ) : null}
          <MessageTimeline
            externalAgent
            readOnly={!connection}
            projectId={projectId}
            sessionId={sessionId}
            turns={turns}
            thinking={Boolean(run)}
            runtimeActiveRunId={run?.activeRun.runId}
            onResolvePermission={async (requestId, result) => {
              if (!connection) { setError("连接已断开，重连后再处理授权。"); return; }
              try { await connection.request(remotePermissionRequest(sessionId, requestId, result)); }
              catch (cause) { setError(message(cause, "授权提交失败；请刷新确认状态。")); throw cause; }
            }}
            onPreviewFile={() => void unsupported()}
            onOpenExternal={(url) => { window.open(url, "_blank", "noopener,noreferrer"); }}
          />
        </ChatScroll>}
    </div>
    {error ? <p className="rc-error rc-pad" role="alert">{error} <button type="button" className="rc-button rc-ghost" disabled={!connection} onClick={() => { setError(""); void refresh(); }}>刷新</button></p> : null}
    <form className="rc-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      <textarea
        value={draft}
        onChange={event => setDraft(event.target.value)}
        placeholder={!connection ? "连接已断开，重连后可继续发送…" : run ? "当前回合运行中，可提前编辑下一条消息…" : "发送消息到主机 Biny"}
        rows={Math.min(5, Math.max(2, draft.split("\n").length))}
        disabled={!connection}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            void send();
          }
        }}
      />
      {run ? <button type="button" className="rc-button rc-danger" disabled={busy || !connection} onClick={() => { if (connection) void act(() => connection.request({ method: "cancel", sessionId, runId: run.activeRun.runId }), "停止失败；请刷新确认状态。"); }}>停止</button>
        : <button type="submit" className="rc-button rc-primary" disabled={busy || !connection || !draft.trim()}>发送</button>}
    </form>
  </div>;
}
