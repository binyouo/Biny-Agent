import { useRef, useState } from "react";
import type { DesktopRuntimeError, DesktopSessionWriterConflict } from "../../../../protocol.js";
import { errorMessage } from "../../app/desktopApi.js";
import { Icon } from "../Icon.js";

interface RuntimeRecoveryBannerProps {
  writerConflict?: DesktopSessionWriterConflict;
  runtimeError?: DesktopRuntimeError;
  onRetry(): Promise<void>;
  onCreateBranch?(): Promise<void>;
  onOpenProject(): void;
}

export function RuntimeRecoveryBanner({ writerConflict, runtimeError, onRetry, onCreateBranch, onOpenProject }: RuntimeRecoveryBannerProps): React.JSX.Element {
  const [action, setAction] = useState<"retry" | "branch">();
  const [failure, setFailure] = useState<string>();
  const inFlight = useRef(false);
  const run = async (nextAction: "retry" | "branch", operation: () => Promise<void>): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setAction(nextAction);
    setFailure(undefined);
    try {
      await operation();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      inFlight.current = false;
      setAction(undefined);
    }
  };
  const executing = writerConflict?.conflictKind === "execution";
  const owner = writerConflict?.ownerSurface === "tui" ? "终端 TUI"
    : writerConflict?.ownerSurface === "cli" ? "命令行"
    : writerConflict?.ownerSurface === "desktop" ? "桌面端" : "另一个执行入口";
  const title = writerConflict ? executing ? "此会话正在执行" : "此会话的写入权被占用"
    : runtimeError?.kind === "startup_timeout" ? "运行时启动超时"
    : runtimeError?.kind === "protocol_mismatch" ? "运行时版本不一致"
    : runtimeError?.kind === "host_unavailable" ? "运行时连接不可用"
    : runtimeError?.kind === "session_failed" ? "此会话暂时无法加载"
    : "暂时无法启动运行时";
  const description = writerConflict ? executing
    ? `${owner}正在执行此会话。等待本轮结束后刷新状态，或创建聊天分支继续；同目录的其他会话仍可使用。`
    : `${writerConflict.ownerPid === undefined ? "另一个进程" : `进程 ${String(writerConflict.ownerPid)}`}持有此会话的写入权。等待它完成或在该进程中关闭会话后刷新状态。其他会话仍可使用。`
    : runtimeError?.kind === "protocol_mismatch" ? "旧运行时仍在使用另一版本。等待旧任务结束并退出旧运行时后，点击重试连接；不会中断旧任务或自动发送消息。历史记录仍可查看。"
    : runtimeError?.kind === "host_unavailable" ? "已发现后台运行时进程，但暂时无法连接。请检查技术详情中的进程状态，再重试连接；历史和未发送的输入仍会保留。"
    : "历史记录和未发送的输入仍会保留。重试只重新连接运行时，不会自动发送消息。";
  return (
    <div className="biny-runtime-recovery-container">
      <aside aria-busy={action !== undefined} aria-live="polite" className="biny-runtime-recovery" role="alert">
        <Icon name={writerConflict ? "lock" : "warning"} size={18} />
        <div className="biny-runtime-recovery-copy">
          <h3>{title}</h3>
          <span>{description}</span>
          {runtimeError ? <details><summary>技术详情</summary><p>{runtimeError.message}</p></details> : null}
          {writerConflict ? <details><summary>占用详情</summary>
            <p>会话：{writerConflict.sessionId}{writerConflict.runId ? `；运行：${writerConflict.runId}` : ""}{writerConflict.ownerPid === undefined ? "" : `；${executing ? "运行时" : "占用"}进程：${String(writerConflict.ownerPid)}`}</p>
          </details> : null}
          {failure ? <span className="biny-runtime-recovery-failure">{failure}</span> : null}
        </div>
        <div className="biny-runtime-recovery-actions">
          {writerConflict || runtimeError?.retryable ? <button disabled={action !== undefined} onClick={() => void run("retry", onRetry)} type="button">{writerConflict ? "刷新状态" : "重试"}</button> : null}
          {writerConflict && onCreateBranch ? <button disabled={action !== undefined} onClick={() => void run("branch", onCreateBranch)} type="button">创建聊天分支</button> : null}
          {!writerConflict ? <button disabled={action !== undefined} onClick={onOpenProject} type="button">打开其他项目</button> : null}
        </div>
      </aside>
    </div>
  );
}
