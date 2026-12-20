import { promises as fs } from "node:fs";
import path from "node:path";
import { agentDir, ensureAgentDirs } from "../../../session/store.js";
import type { DesktopProject } from "../../protocol.js";

export class DesktopUserDataStore {
  constructor(readonly root: string) {}

  async initialize(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
  }

  globalRoot(): string {
    return path.join(this.root, "global");
  }

  attachmentsRoot(project: DesktopProject): string {
    return path.join(agentDir(project.path), "attachments");
  }

  projectRoot(project: DesktopProject): string {
    return path.resolve(project.path);
  }

  async ensureProjectData(project: DesktopProject): Promise<string> {
    const targetRoot = this.projectRoot(project);
    await ensureAgentDirs(targetRoot);
    return targetRoot;
  }

  async ensureGlobalData(): Promise<string> {
    const targetRoot = this.globalRoot();
    await fs.mkdir(targetRoot, { recursive: true, mode: 0o700 });
    await ensureAgentDirs(targetRoot);
    return targetRoot;
  }
}
