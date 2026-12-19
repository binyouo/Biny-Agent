/** 主对话所在的 Host 连到别的项目的 Host：交代任务时按需启动，查看状态时只连已经在跑的。 */
import { randomUUID } from "node:crypto";
import { pendingPermission, runtimeIsBusy, type InteractiveRuntimeSnapshot } from "../agentEvents.js";
import type { ProjectHostConnection, ProjectSessionState } from "../personalProjects.js";
import type { RegisteredProject } from "../projectRegistry.js";
import type { ProjectTask } from "../projectTasks.js";
import { connectOrSpawnRuntimeHost, connectRuntimeHost } from "./connection.js";
import { isProcessAlive, readRegistration, runtimeHostPaths } from "./lifecycle.js";
import type { HostOperationResult, HostRegistration } from "./types.js";

export function projectSessionState(snapshot: InteractiveRuntimeSnapshot): ProjectSessionState {
  return pendingPermission(snapshot) ? "waiting" : runtimeIsBusy(snapshot) ? "running" : "idle";
}

/** 由 Desktop 启动的 Host 本身就是 Electron 进程：同样经 Desktop 启动项目的 Host，它才读得到加密保存的模型凭据。 */
function electronAppPath(): string | undefined {
  return process.versions.electron !== undefined && process.argv.includes("--biny-runtime-host") ? process.argv[1] : undefined;
}

export async function connectProjectHost(project: RegisteredProject, spawn: boolean, registration: Pick<HostRegistration, "configRoot" | "hostEpoch">): Promise<ProjectHostConnection | undefined> {
  const options = { configDir: registration.configRoot, clientId: `project-tasks-${registration.hostEpoch}-${randomUUID()}`, surface: "cli" as const, keepAlive: true };
  const client = spawn
    ? await connectOrSpawnRuntimeHost(project.path, { ...options, workspaceRoot: project.path, attachmentRoot: project.attachmentRoot, electronAppPath: electronAppPath(), resumeInterrupted: false })
    : await connectRuntimeHost(project.path, options);
  if (!client) return undefined;
  try {
    await client.waitForReady();
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return {
    create: async input => accepted(await client.projectTaskCreate(input)),
    message: async input => accepted(await client.projectTaskMessage(input)),
    cancel: async (sessionId, parentSessionId) => accepted(await client.projectTaskCancel(sessionId, parentSessionId)),
    states: async () => new Map((await client.listRuntimeSessions()).map(session => [session.sessionId, projectSessionState(session.snapshot)])),
    close: async () => { await client.close(); }
  };
}

/** 任务记录里的那个 Host 进程是否还在执行它。 */
export async function projectTaskHostAlive(task: Pick<ProjectTask, "persistenceRoot" | "hostEpoch">): Promise<boolean> {
  const registration = await readRegistration(runtimeHostPaths(task.persistenceRoot));
  return registration !== undefined && registration.hostEpoch === task.hostEpoch && isProcessAlive(registration.pid);
}

function accepted(result: HostOperationResult<unknown>): unknown {
  if (!result.accepted) throw new Error(result.reason ?? "The project's Runtime Host rejected the request.");
  return result.result;
}
