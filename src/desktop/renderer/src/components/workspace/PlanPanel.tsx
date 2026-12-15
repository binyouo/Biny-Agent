import React, { useId, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { DesktopRuntimeMutation, DesktopPlanProjection } from "../../../../protocol.js";
import { copyToClipboard } from "../../copyToClipboard.js";
import { Icon, type IconName } from "../Icon.js";
import { presentPlan, type Plan, type PlanNode } from "./planPresentation.js";

export function PlanPanel({ sessionId, busy, projection, onMutation, onError }: {
  sessionId: string; busy: boolean; projection?: DesktopPlanProjection;
  onMutation(operation: DesktopRuntimeMutation, payload: Record<string, unknown>): Promise<void>;
  onError(error: unknown): void;
}): React.JSX.Element | null {
  const [pending, setPending] = useState(false);
  const plans = projection?.sessionId === sessionId ? projection.plans.filter((plan) => plan.nodes.length > 0) : [];
  const plan = plans.findLast((plan) => ["draft", "running", "paused"].includes(plan.status)) ?? plans.at(-1);
  if (!plan) return null;
  const change = async (operation: DesktopRuntimeMutation, payload: Record<string, unknown>): Promise<void> => {
    setPending(true);
    try { await onMutation(operation, { ...payload, sessionId }); } catch (error) { onError(error); } finally { setPending(false); }
  };
  return <section className="biny-plan-panel" aria-label="执行计划">
    <PlanCard key={plan.graphId} plan={plan} generating={busy || plan.nodes.some((node) => node.taskStatus === "running")} />
    {plan.status === "draft" ? <div className="biny-plan-actions">
      <button type="button" disabled={busy || pending} onClick={() => { void change("plan.start", { graphId: plan.graphId, revision: plan.revision }); }}>确认并开始</button>
    </div> : null}
    {plan.pendingApprovals.map((approval) => {
      const cliCommand = `biny task approve ${approval.taskRunId} --approval-id ${approval.approvalId}`;
      return <details className="biny-plan-approval" key={approval.approvalId} open>
        <summary>等待验收授权 · {approval.key}</summary>
        <p>{approval.reason}</p><pre>{approval.command}</pre><p>cwd: {approval.cwd}</p>
        <div className="biny-plan-actions">
          <button
            type="button"
            disabled={pending}
            onClick={() => { void change("task.approve", { taskRunId: approval.taskRunId, approvalId: approval.approvalId }); }}
          >批准验收</button>
          <button
            type="button"
            onClick={() => { void copyToClipboard(cliCommand); }}
          >复制 CLI 命令</button>
        </div>
        <code>{cliCommand}</code>
      </details>;
    })}
  </section>;
}

function PlanCard({ plan, generating }: { plan: Plan; generating: boolean }): React.JSX.Element {
  const view = presentPlan(plan);
  const [expansion, setExpansion] = useState({ allDone: view.allDone, expanded: !view.allDone });
  const expanded = expansion.allDone === view.allDone ? expansion.expanded : !view.allDone;
  if (expansion.allDone !== view.allDone) setExpansion({ allDone: view.allDone, expanded });
  const reducedMotion = useReducedMotion();
  const contentId = useId();
  const currentLabel = view.feedback ? `正在返工 ${view.feedback.key} 的评审反馈` : view.active?.title ?? view.active?.key;
  return <div className="biny-plan-card">
    <button type="button" className="biny-plan-heading" aria-expanded={expanded} aria-controls={contentId}
      onClick={() => setExpansion({ allDone: view.allDone, expanded: !expanded })}>
      <span className="biny-plan-heading-main"><PlanGlyph name="waypoints" />
        <span className={`biny-plan-title${!expanded && currentLabel ? " is-current" : ""}`}>{!expanded && currentLabel ? currentLabel : plan.objective ?? "执行计划"}</span>
        <span className="biny-plan-progress">({view.done}/{view.total})</span>
      </span>
      <PlanGlyph name="chevron" className={`biny-plan-chevron${expanded ? "" : " is-collapsed"}`} />
    </button>
    {view.feedback ? <div className="biny-plan-feedback" role="status"><PlanGlyph name="warning" size={14} /><span>评审 {view.feedback.key} 要求返工</span></div> : null}
    <AnimatePresence initial={false}>
      {expanded ? <motion.div id={contentId} className="biny-plan-reveal" key="content"
        initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
        transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.33, 1, 0.68, 1] }}>
        <div className="biny-plan-content">{view.tasks.map((task) => <div className="biny-plan-task" key={task.key}>
          <div className={`biny-plan-task-heading is-${task.status}`}>
            <span className={`biny-plan-task-dot is-${task.status}`} />
            <span className="biny-plan-task-title">{task.title}</span>
            {task.status === "pending" && task.dependencies.length > 0 ? <span className="biny-plan-deps">先做 {task.dependencies.join(", ")}</span> : null}
          </div>
          <div className="biny-plan-blocks">{task.blocks.map(({ node, status }) => {
            const exhausted = status === "blocked" && plan.replans.used >= plan.replans.max && node.block?.kind === "review";
            const label = node.block?.kind === "review" ? "独立评审" : node.block?.kind === "report" ? "只读分析" : "实施";
            const state = nodeStateLabel(node);
            const icon = exhausted ? "warning" : status === "done" ? "check" : status === "blocked" ? "ban" : status === "in_progress" && generating ? "loader" : "circle";
            const revised = node.block?.kind === "review" && node.replacesNodeId !== undefined;
            return <div className={`biny-plan-block is-${status}${exhausted ? " is-exhausted" : ""}`} key={node.nodeId} title={state} aria-label={`${task.title} · ${label}：${state}`}>
              <PlanGlyph name={icon} className={icon === "loader" ? "is-spinning" : undefined} />
              <span className="biny-plan-block-title">{node.title || label}</span>
              {node.block?.kind === "review" ? <span className="biny-plan-review" title="独立评审；计数为整个计划共用的调整额度"><PlanGlyph name="shield" size={12} />{revised ? `${plan.replans.used}/${plan.replans.max}` : null}</span> : null}
            </div>;
          })}</div>
        </div>)}</div>
      </motion.div> : null}
    </AnimatePresence>
  </div>;
}

function nodeStateLabel(node: PlanNode): string {
  if (node.approval || node.taskStatus === "needs_approval") return "等待验收授权";
  if (node.status === "completed") return node.completionBasis === "report" ? "报告已产出（未独立验证）" : "验收已通过";
  return ({ running: "执行中", pending: "等待依赖", ready: "待执行", blocked: "受阻", failed: "失败", cancelled: "已停止" })[node.status] ?? node.status;
}

const PLAN_ICONS = { waypoints: "waypoints", check: "circle-check", ban: "ban", loader: "loader", circle: "circle", chevron: "chevron-up", warning: "warning", shield: "shield-check" } as const satisfies Record<string, IconName>;

function PlanGlyph({ name, size = 16, className }: { name: keyof typeof PLAN_ICONS; size?: number; className?: string }): React.JSX.Element {
  return <Icon className={className} name={PLAN_ICONS[name]} size={size} />;
}
