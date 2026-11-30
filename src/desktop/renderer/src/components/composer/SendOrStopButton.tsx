/** Composer 的发送、暂停和继续状态切换。 */
import React from "react";
import { ComposerActionButton } from "./ComposerActionButton.js";
import { Icon } from "../Icon.js";

export function SendOrStopButton({
  disabled,
  disabledReason,
  editing = false,
  hasDraft,
  onSend,
  onStop,
  running,
  resume = false,
  resumePending = false,
  stopPending
}: {
  disabled: boolean;
  disabledReason?: string;
  /** 编辑历史消息时提交会替换原消息并重新生成，运行中也不是排队。 */
  editing?: boolean;
  hasDraft: boolean;
  onSend(): void;
  onStop(): void;
  running: boolean;
  resume?: boolean;
  resumePending?: boolean;
  stopPending: boolean;
}): React.JSX.Element {
  // 生成中始终保留暂停入口；出现新草稿时再并列显示排队发送。
  const showSend = !running || hasDraft;
  // 暂停请求发出后运行态可能还要等待 provider/tool 收尾；这段时间仍要允许用户重试暂停。
  const sendLabel = resume ? (resumePending ? "正在继续上次任务" : "继续上次任务") : running ? (editing ? "保存并重新生成" : "加入队列") : "发送消息";
  const sendTooltip = disabledReason ?? (resume ? "任务已暂停，点击继续上次任务" : disabled
    ? "输入内容或附件后发送消息"
    : editing ? (running ? "停止当前任务，替换这条消息并重新生成" : "替换这条消息并重新生成") : running ? `Enter 排队，${typeof document !== "undefined" && document.documentElement.dataset.platform === "darwin" ? "⌘" : "Ctrl+"}Enter 补充本轮` : "发送消息");

  return (
    <span className="biny-send-button-group">
      {running ? (
        <span className={`biny-send-button-anchor${stopPending ? " is-pending" : ""}`} aria-busy={stopPending || undefined}>
          <ComposerActionButton
            active
            className="biny-send-button is-stop"
            label={stopPending ? "正在暂停" : "暂停生成"}
            loading={stopPending}
            onClick={onStop}
            tooltip={stopPending ? "正在暂停当前任务，点击可重试" : "暂停当前任务"}
          >
            <Icon name="pause" size={15} />
          </ComposerActionButton>
        </span>
      ) : null}
      {showSend ? (
        <span className="biny-send-button-anchor">
          <ComposerActionButton
            className="biny-send-button"
            disabled={disabled}
            disabledReason={disabled ? disabledReason ?? "输入内容或附件后发送消息" : undefined}
            label={sendLabel}
            loading={resumePending}
            onClick={onSend}
            tooltip={sendTooltip}
          >
            <Icon name={resume ? "play" : "arrow-up"} size={15} />
          </ComposerActionButton>
        </span>
      ) : null}
    </span>
  );
}
