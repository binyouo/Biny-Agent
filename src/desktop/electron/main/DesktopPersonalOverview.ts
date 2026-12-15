/**
 * 「今日」「例行任务」和「N 个在运行」用的汇总，以及在这些页面上能做的事：停下后台运行、立即运行 / 暂停 / 删除例行任务、
 * 批准或拒绝等你确认的操作。手机端经远程接口拿到的是同一份。
 *
 * 数据分散在几处：后台运行、例行运行记录、通知队列和偏好在全局状态目录；定时任务在个人助手工作区的 Host 或本地库
 * （不为查看启动 Host）；等你确认的请求只在 Host 运行时存在。这里按个人助手的工作区收齐，交给 buildPersonalOverview 整理。
 */
import path from "node:path";
import { readSessionCatalogRecord } from "../../../session/catalog.js";
import type { PendingPermissionSnapshot } from "../../../runtime/agentEvents.js";
import { buildPersonalOverview, type PersonalOverview } from "../../../runtime/personalOverview.js";
import { listPersonalNotices } from "../../../runtime/personalNotices.js";
import { addPersonalPreference, listPersonalPreferences, removePersonalPreference, type PersonalPreference } from "../../../runtime/personalPreferences.js";
import { readPersonalRoutineSources } from "../../../runtime/personalRoutines.js";
import { listPersonalRoutineRuns, listPersonalRuns } from "../../../runtime/personalRuns.js";
import type { PermissionResult } from "../../../permission/PermissionManager.js";
import { redactSecrets } from "../../../utils/secrets.js";
import { personalCheckInAutomationId, type DesktopPersonalAction } from "../../protocol.js";
import { desktopAutomationItems } from "./automationOverview.js";

export interface PersonalOverviewSources {
  /** 个人助手的工作区；还没用过个人助手时为空。 */
  workspaces(): Promise<Array<{ id: string; dataRoot: string }>>;
  pastWorkspaces(): Promise<Array<{ id: string; dataRoot: string }>>;
  checkInProject(): Promise<string | undefined>;
  project(projectId: string): { id: string; name: string };
  /** 定时任务和触发记录：Host 在跑时问 Host，否则只读本地库。 */
  automations(projectId: string): Promise<{ automations: unknown; fires: unknown }>;
  /** 这个项目的 Host 里各会话等你确认的请求；Host 没在跑时为空。 */
  pendingPermissions(projectId: string): PendingPermissionSnapshot[];
  mutate(projectId: string, operation: "automation.run" | "automation.pause" | "automation.resume" | "automation.delete", payload: { automationId: string }): Promise<unknown>;
  stopRun(projectId: string, runId: string): Promise<unknown>;
  resolvePermission(projectId: string, requestId: string, result: PermissionResult): Promise<void>;
  /** 主动问候的启停归设置里的开关。 */
  setCheckIn(enabled: boolean, remove?: boolean): Promise<unknown>;
}

// 旧工作区仍可处理正在等授权的后台会话，包括还没结算、没有运行记录的例行任务。
async function backgroundPermission(root: string, pending: PendingPermissionSnapshot): Promise<boolean> {
  const background = (await readSessionCatalogRecord(root, pending.sessionId))?.background;
  return background !== undefined && background.kind !== "triage";
}

export class DesktopPersonalOverview {
  constructor(private readonly sources: PersonalOverviewSources) {}

  async overview(now = new Date()): Promise<PersonalOverview> {
    const [workspaces, past, checkInProject] = await Promise.all([this.sources.workspaces(), this.sources.pastWorkspaces(), this.sources.checkInProject()]);
    const roots = new Map([...past, ...workspaces].map(workspace => [path.resolve(workspace.dataRoot), workspace.id]));
    const [runs, routineRuns, notices, perProject] = await Promise.all([
      listPersonalRuns(), listPersonalRoutineRuns(), listPersonalNotices(),
      Promise.all(workspaces.map(async (workspace) => {
        const project = this.sources.project(workspace.id);
        const [{ automations, fires }, sources] = await Promise.all([
          this.sources.automations(workspace.id),
          readPersonalRoutineSources(workspace.dataRoot).catch(() => new Map())
        ]);
        return { workspace, items: desktopAutomationItems(project, automations, fires), sources };
      }))
    ]);
    const previous = past.filter(item => !workspaces.some(current => current.id === item.id));
    const approvals = workspaces.flatMap(workspace => this.sources.pendingPermissions(workspace.id).map(pending => ({ pending, workspace })));
    for (const workspace of previous) {
      for (const pending of this.sources.pendingPermissions(workspace.id)) {
        if (await backgroundPermission(workspace.dataRoot, pending)) approvals.push({ pending, workspace });
      }
    }
    return buildPersonalOverview({
      now,
      backgroundRuns: runs.map(run => ({ ...run, projectId: roots.get(path.resolve(run.persistenceRoot)) })),
      routineRuns: routineRuns.map(run => ({ ...run, projectId: roots.get(path.resolve(run.persistenceRoot)) })),
      notices,
      automations: perProject.flatMap(({ items, sources }) => items.filter(item => item.automationId !== personalCheckInAutomationId || item.projectId === checkInProject).map(item => {
        const source = sources.get(item.automationId);
        return {
          ...item,
          source: source ? { createdAt: source.createdAt, sessionId: source.sessionId, text: source.text } : undefined
        };
      })),
      approvals: approvals.map(({ workspace, pending }) => ({
        projectId: workspace.id, sessionId: pending.sessionId, requestId: pending.requestId,
        title: pending.request.title, detail: pending.request.reason,
        preview: pending.request.command ?? pending.request.targetPath ?? pending.request.preview?.slice(0, 400),
        needsConfirmation: pending.request.requireFullYes || undefined
      })),
      checkInAutomationId: personalCheckInAutomationId
    });
  }

  async act(action: DesktopPersonalAction): Promise<void> {
    if (action.kind === "approval") {
      const request = this.sources.pendingPermissions(action.projectId).find(item => item.requestId === action.requestId);
      if (!request || (action.approved && request.request.requireFullYes)) throw new Error("请在原会话里处理此授权请求。");
      if (!(await this.sources.workspaces()).some(item => item.id === action.projectId)) {
        const past = (await this.sources.pastWorkspaces()).find(item => item.id === action.projectId);
        if (!past || !await backgroundPermission(past.dataRoot, request)) throw new Error("这条授权请求已失效。");
      }
      await this.sources.resolvePermission(action.projectId, action.requestId, action.approved
        ? { approved: true, action: "allow_once", scope: "once" }
        : { approved: false, action: "deny" });
      return;
    }
    if (action.kind === "stop-run") {
      const run = (await listPersonalRuns()).find(item => item.runId === action.runId);
      if (!run) throw new Error("That background run no longer exists.");
      const workspace = [...await this.sources.workspaces(), ...await this.sources.pastWorkspaces()].find(item => path.resolve(item.dataRoot) === path.resolve(run.persistenceRoot));
      if (!workspace) throw new Error("That background run belongs to a workspace that is no longer the personal assistant's.");
      await this.sources.stopRun(workspace.id, action.runId);
      return;
    }
    await this.requireWorkspace(action.projectId);
    if (action.automationId === personalCheckInAutomationId) {
      // 保留任务身份，删除时暂停并从个人助手列表移除，设置中可重新开启。
      if (action.projectId !== await this.sources.checkInProject()) throw new Error("主动问候已变更，请刷新后再试。");
      if (action.action !== "run") {
        await this.sources.setCheckIn(action.action === "resume", action.action === "delete");
        return;
      }
    }
    await this.sources.mutate(action.projectId, `automation.${action.action}`, { automationId: action.automationId });
  }

  async preferences(): Promise<PersonalPreference[]> {
    return await listPersonalPreferences();
  }

  async addPreference(text: string): Promise<PersonalPreference[]> {
    await addPersonalPreference(redactSecrets(text));
    return await listPersonalPreferences();
  }

  async removePreference(id: string): Promise<PersonalPreference[]> {
    await removePersonalPreference(id);
    return await listPersonalPreferences();
  }

  /** 这些页面只管个人助手的工作区；别的项目的定时任务和授权在各自的页面处理。 */
  private async requireWorkspace(projectId: string): Promise<void> {
    if (!(await this.sources.workspaces()).some(workspace => workspace.id === projectId)) throw new Error("That project is not the personal assistant's workspace.");
  }
}
