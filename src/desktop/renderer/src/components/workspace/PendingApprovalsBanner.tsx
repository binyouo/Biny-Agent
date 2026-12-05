import type { DesktopProject, DesktopSessionSummary } from "../../../../protocol.js";

export interface PendingApprovalItem {
  projectId: string;
  projectName: string;
  sessionId: string;
  title: string;
}

export function pendingApprovalItems(sessions: DesktopSessionSummary[], projects: Pick<DesktopProject, "id" | "name">[]): PendingApprovalItem[] {
  const names = new Map(projects.map(project => [project.id, project.name]));
  return sessions
    .filter(session => session.status === "waiting_permission")
    .map(session => ({ projectId: session.projectId, projectName: names.get(session.projectId) ?? "", sessionId: session.id, title: session.title }));
}

export function PendingApprovalsBanner({ items, onOpen }: { items: PendingApprovalItem[]; onOpen(projectId: string, sessionId: string): void }): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div aria-label="等待授权的会话" className="biny-pending-approvals" role="status">
      <span className="biny-pending-approvals-title">{items.length} 个会话在等你授权</span>
      <ul>
        {items.map(item => (
          <li key={`${item.projectId}\0${item.sessionId}`}>
            <button onClick={() => onOpen(item.projectId, item.sessionId)} title={`${item.projectName} · ${item.title}`} type="button">
              <span>{item.title}</span><small>{item.projectName}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
