import React, { memo } from "react";
import { ThinkingOrb, type OrbState } from "thinking-orbs";
import { modelRetryLabel } from "../../chatModel.js";
import type { TimelineTurn } from "../../sessionTimeline.js";
import { useSteadyValue } from "./useSteadyValue.js";

const PREPARATION_PRESENTATION: Partial<Record<NonNullable<TimelineTurn["preparationStage"]>, { label: string; orb: OrbState }>> = {
  memory: { label: "正在检索记忆", orb: "searching" },
  skills: { label: "正在分析 Skill", orb: "shaping" },
  tools: { label: "正在分析工具", orb: "connecting" },
  compacting: { label: "正在压缩上下文", orb: "weaving" }
};

export const RunStatus = memo(function RunStatus({ turn }: { turn?: TimelineTurn }): React.JSX.Element {
  const preparation = turn?.preparationStage === undefined ? undefined : PREPARATION_PRESENTATION[turn.preparationStage];
  const waiting = turn?.status === "waiting_permission" || turn?.tools.some((tool) => tool.permission && !tool.permission.resolved);
  const activeTool = turn?.tools.findLast((tool) => tool.status === "running" || tool.status === "waiting");
  const lastStep = turn?.steps.at(-1);
  const inFlight = Boolean(activeTool
    || (lastStep?.kind === "reasoning" && !lastStep.completed && lastStep.content.trim())
    || (lastStep?.kind === "assistant" && !lastStep.completed && lastStep.content.trim()));
  const suppressed = Boolean(waiting || inFlight);
  let label: string;
  let orb: OrbState = "working";
  let following = false;
  if (preparation) {
    label = preparation.label;
    orb = preparation.orb;
  } else if (turn?.preparationStage === "retrying") {
    label = modelRetryLabel(turn);
    orb = "connecting";
  } else if (!turn || turn.steps.length === 0
    || (lastStep?.kind === "reasoning" && !lastStep.completed && !lastStep.content.trim())) {
    label = "思考中";
    orb = "solving";
  } else {
    label = "继续推进中";
    orb = "working";
    following = true;
  }
  const shown = useSteadyValue({ label, orb, following }, label);
  return (
    <div aria-hidden={suppressed || undefined} className={`chat-run-status${shown.following ? " is-following" : ""}${suppressed ? " is-suppressed" : ""}`}>
      <div className={`chat-run-status-line${shown.following ? " is-orb-appear" : ""}`}>
        <ThinkingOrb aria-hidden="true" className="chat-run-status-orb" paused={suppressed} size={20} state={shown.orb} style={shown.following ? undefined : { width: 16, height: 16 }} />
        <span className="chat-run-status-label chat-shimmer-text" role={suppressed ? undefined : "status"} title={shown.label}>{shown.label}</span>
      </div>
    </div>
  );
});
