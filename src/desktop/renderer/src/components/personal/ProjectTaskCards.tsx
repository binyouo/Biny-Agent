/** 主对话交给项目的任务：在交代它的那一轮下面显示会话卡片，点开就是项目里的那条会话。 */
import React, { useContext, useMemo } from "react";
import { personalRunStatusText } from "../../../../../runtime/personalOverview.js";
import { Icon } from "../Icon.js";
import { ProjectTaskCardsContext } from "./projectTaskCardsContext.js";

export function ProjectTaskCards({ messageIds }: { messageIds: ReadonlyArray<string | undefined> }): React.JSX.Element | null {
  const value = useContext(ProjectTaskCardsContext);
  const tasks = useMemo(() => value?.tasks.filter(task => task.project?.messageIds.some(id => messageIds.includes(id))) ?? [], [messageIds, value?.tasks]);
  if (!value || !tasks.length) return null;
  return (
    <div className="biny-project-tasks">
      {tasks.map(task => (
        <button className="biny-project-task" disabled={!task.projectId || !task.sessionId} key={task.id} title={task.summary}
          onClick={() => { if (task.projectId && task.sessionId) value.onOpenSession(task.projectId, task.sessionId); }} type="button">
          <Icon name="folder" size={14} />
          <span className="biny-project-task-name">{task.project?.name}</span>
          <b>{task.title}</b>
          <span className={`biny-personal-status is-${task.status}`}>{personalRunStatusText(task)}</span>
          <Icon name="chevron" size={14} />
        </button>
      ))}
    </div>
  );
}

/** 贴回来的结果来自哪个项目的哪条会话。 */
export function ProjectNoticeSource({ project, title, time }: { project: { id: string; name: string; sessionId: string }; title: string; time?: string }): React.JSX.Element {
  const value = useContext(ProjectTaskCardsContext);
  const label = `来自 ${project.name} · ${title}${time ? ` · ${time}` : ""}`;
  if (!value) return <div className="automated-turn-label">{label}</div>;
  return <button className="automated-turn-label biny-project-notice" onClick={() => value.onOpenSession(project.id, project.sessionId)} title="打开这条会话" type="button">{label}</button>;
}
