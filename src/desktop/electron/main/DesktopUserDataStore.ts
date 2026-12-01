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

  async ensureProjectData(project: DesktopProject): Promise<string> {
    const targetRoot = path.resolve(project.path);
    await ensureAgentDirs(targetRoot);
    return targetRoot;
  }

  async ensureGlobalData(): Promise<string> {
    const targetRoot = this.globalRoot();
    await fs.mkdir(targetRoot, { recursive: true, mode: 0o700 });
    await ensureAgentDirs(targetRoot);
    return targetRoot;
  }

  async ensureAttachmentsRoot(project: DesktopProject): Promise<string> {
    await this.ensureProjectData(project);
    const directory = this.attachmentsRoot(project);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    return directory;
  }
}
