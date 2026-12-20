import React from "react";
import type { TimelineToolStatus } from "../../sessionTimeline.js";
import { toolStatusLabels } from "../../chatModel.js";
import { Icon } from "../Icon.js";

export function ToolExecutionStatus({ status, hideFailed = false }: { status: TimelineToolStatus; hideFailed?: boolean }): React.JSX.Element | null {
  if (hideFailed && status === "failed") return null;
  return <span className="tool-execution-status" data-status={status} aria-label={toolStatusLabels[status]} title={toolStatusLabels[status]}>
    <Icon name={status === "success" ? "circle-check" : status === "running" || status === "waiting" ? "timer" : "circle-close"} size={12} />
    {toolStatusLabels[status]}
  </span>;
}
