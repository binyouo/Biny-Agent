import React from "react";
import type { TimelineToolStatus } from "../../sessionTimeline.js";
import { toolStatusLabels } from "../../chatModel.js";
import { Icon } from "../Icon.js";

export function ToolExecutionStatus({ status }: { status: TimelineToolStatus }): React.JSX.Element | null {
  if (status === "failed") return null;
  return <span className="tool-execution-status" data-status={status} aria-label={toolStatusLabels[status]} title={toolStatusLabels[status]}>
    <Icon name={status === "success" ? "circle-check" : status === "running" || status === "waiting" ? "timer" : "circle-close"} size={12} />
    {toolStatusLabels[status]}
  </span>;
}
