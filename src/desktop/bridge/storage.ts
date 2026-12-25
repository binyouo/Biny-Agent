import { promises as fs } from "node:fs";
import path from "node:path";
import { agentDir, ensureAgentDirs } from "../../session/store.js";
import { DesktopUserDataStore } from "../electron/main/DesktopUserDataStore.js";
import type { DesktopProject } from "../protocol.js";

/**
 * Host 的套接字、注册和锁只按持久化根区分。沿用项目路径会让 Beta 与正式版算出同一地址，
 * 后启动的一方可能要求另一方的 Host 重启，所以每个项目改用 Beta 目录下的独立持久化根。
 */
export class BridgeUserDataStore extends DesktopUserDataStore {
  projectRoot(project: DesktopProject): string {
    return path.join(this.root, "projects", project.id);
  }

  override attachmentsRoot(project: DesktopProject): string {
    return path.join(agentDir(this.projectRoot(project)), "attachments");
  }

  override async ensureProjectData(project: DesktopProject): Promise<string> {
    const root = this.projectRoot(project);
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    await ensureAgentDirs(root);
    return root;
  }
}
