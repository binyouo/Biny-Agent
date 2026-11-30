import React, { memo } from "react";
import {
  formatDuration,
  formatLatencySeconds,
  formatMessageClock,
  formatTokensPerSecond,
} from "../../chatModel.js";

export interface MessageClockProps {
  time: number;
  llmMs?: number;
  runMs?: number;
  ttftMs?: number;
  tokensPerSecond?: number;
}

export const MessageClock = memo(function MessageClock({ time, llmMs, runMs, ttftMs, tokensPerSecond }: MessageClockProps): React.JSX.Element {
  const duration = llmMs !== undefined
    ? <>{" "}LLM {formatDuration(llmMs)}</>
    : runMs !== undefined
      ? <>{" "}用时 {formatDuration(runMs)}</>
      : null;
  return (
    <span className="chat-clock">
      {formatMessageClock(time)}
      {duration ? <><span aria-hidden="true" className="chat-clock-dot">·</span>{duration}</> : null}
      {ttftMs !== undefined ? (
        <>{" "}<span aria-hidden="true" className="chat-clock-dot">·</span>{" "}首 token {formatLatencySeconds(ttftMs)}s</>
      ) : null}
      {tokensPerSecond !== undefined ? (
        <>{" "}<span aria-hidden="true" className="chat-clock-dot">·</span>{" "}{formatTokensPerSecond(tokensPerSecond)} tok/s</>
      ) : null}
    </span>
  );
});
