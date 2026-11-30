import React, { useEffect, useRef, useState } from "react";
import { copyToClipboard } from "../copyToClipboard.js";
import { Icon } from "./Icon.js";

interface CopyButtonProps {
  value: string;
  role?: "menuitem";
  label?: string;
  className?: string;
  size?: number;
  resolveValue?: () => string;
  preserveTrailingNewline?: boolean;
  preserveNonBreakingSpaces?: boolean;
  showLabel?: boolean;
  showTooltip?: boolean;
}

export function CopyButton({
  value,
  role,
  label = "复制",
  className = "copy-button",
  size = 12,
  resolveValue,
  preserveTrailingNewline = false,
  preserveNonBreakingSpaces = false,
  showLabel = false,
  showTooltip = true
}: CopyButtonProps): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const requestRef = useRef<object | undefined>(undefined);
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    setCopied(false);
    setFailed(false);
    return () => {
      requestRef.current = undefined;
      window.clearTimeout(timerRef.current);
    };
  }, [value]);
  const feedback = copied ? "已复制" : failed ? "复制失败，点击重试" : label;
  return (
    <button
      role={role}
      aria-label={feedback}
      className={`${className}${copied ? " is-copied" : ""}`}
      onClick={() => {
        if (requestRef.current) return;
        const request = {};
        requestRef.current = request;
        window.clearTimeout(timerRef.current);
        setCopied(false);
        setFailed(false);
        const original = resolveValue?.() ?? value;
        const text = preserveTrailingNewline ? original : original.replace(/\n$/, "");
        void copyToClipboard(text, { preserveNonBreakingSpaces }).then((ok) => {
          if (requestRef.current !== request) return;
          requestRef.current = undefined;
          if (!ok) { setFailed(true); return; }
          setCopied(true);
          timerRef.current = window.setTimeout(() => setCopied(false), 1_200);
        });
      }}
      title={showTooltip ? feedback : undefined}
      type="button"
    >
      <Icon name={copied ? "check" : "copy"} size={size} />
      {showLabel ? <span className="copy-button-text button-state-label" data-copied={copied || undefined}>
        <span aria-hidden={copied}>{label}</span>
        <span aria-hidden={!copied}>已复制</span>
      </span> : null}
    </button>
  );
}
