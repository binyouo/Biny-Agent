import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { TimelineTool } from "../../sessionTimeline.js";
import type { CapabilitySelectionValue } from "../../../../../agent/capabilitySelection.js";
import { skillActivities } from "../../skillActivity.js";
import { Icon } from "../Icon.js";

const memoryRecallDetails: Record<string, string> = {
  no_vector_index: "记忆的向量索引尚未建立，这次按文字查找。可在设置 → 记忆中重建索引。",
  no_embedding_runtime: "记忆的嵌入模型不可用，这次按文字查找。可在设置 → 记忆中检查模型。",
  model_mismatch: "索引与当前嵌入模型不匹配，这次按文字查找。可在设置 → 记忆中重建索引。",
  memory_server_failed: "作为记忆来源的 MCP 服务器没有返回结果。可在设置 → 记忆中检查记忆来源。"
};

export function MessageContextMenu({ tools, skills, selectedSkills, skillCalls = [], skillLabels, descriptions, memoryRecallDegraded }: {
  tools: readonly string[];
  skills: readonly string[];
  selectedSkills?: CapabilitySelectionValue;
  skillCalls?: readonly TimelineTool[];
  skillLabels?: ReadonlyMap<string, string>;
  descriptions?: ReadonlyMap<string, string>;
  memoryRecallDegraded?: string;
}): React.JSX.Element {
  const toolNames = [...new Set(tools)].filter((name) => name.trim() && name !== "Skill" && name !== "skill_call");
  const activities = skillActivities(skills, selectedSkills, skillCalls, skillLabels);
  const id = useId();
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepOpen = (): void => { clearTimeout(closeTimer.current); setOpen(true); };
  const closeSoon = (): void => { clearTimeout(closeTimer.current); closeTimer.current = setTimeout(() => setOpen(false), 160); };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !anchor.current || !panel.current) return;
    const button = anchor.current; const surface = panel.current;
    let active = true;
    const cleanup = autoUpdate(button, surface, () => {
      void computePosition(button, surface, { placement: "right-start", strategy: "fixed", middleware: [offset(6), flip(), shift({ padding: 8 })] }).then(({ x, y }) => {
        if (active) { surface.style.left = `${x}px`; surface.style.top = `${y}px`; surface.style.visibility = "visible"; }
      });
    });
    return () => { active = false; cleanup(); };
  }, [open]);
  return <div onPointerEnter={keepOpen} onPointerLeave={closeSoon} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button className="message-menu-item" role="menuitem" aria-haspopup="true" aria-expanded={open} aria-controls={open ? id : undefined} ref={anchor} type="button" onFocus={keepOpen} onClick={keepOpen} onKeyDown={(event) => { if (event.key === "ArrowRight") { event.preventDefault(); setOpen(true); } if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); } }}><Icon name="sliders" size={14} /><span>上下文</span><small>{toolNames.length} 个工具{activities.length ? ` · ${activities.length} 个技能` : ""}</small></button>
    {open ? createPortal(<div id={id} onPointerEnter={keepOpen} onPointerLeave={closeSoon} className="message-context-submenu" ref={panel} role="region" aria-label="本轮上下文" style={{ visibility: "hidden" }}>
      <section><h4>{toolNames.length} 个工具</h4>{toolNames.map((name) => <p key={name}>{name}</p>)}{!toolNames.length ? <p>未调用工具</p> : null}</section>
      {activities.length ? <section><h4>{activities.length} 个技能</h4>{activities.map((skill) => <p className="skill-activity-row" data-skill-name={skill.name} key={skill.name} title={descriptions?.get(skill.name)}>{skill.name}</p>)}</section> : null}
      {memoryRecallDegraded ? <section><h4>记忆召回</h4><p>{memoryRecallDetails[memoryRecallDegraded] ?? `未执行：${memoryRecallDegraded}`}</p></section> : null}
    </div>, document.body) : null}
  </div>;
}
