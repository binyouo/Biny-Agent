import type { DesktopProjectService } from "./DesktopProjectService.js";
import type { DesktopTerminalManager } from "./DesktopTerminalManager.js";
import type { StaticPreviewServer } from "./StaticPreviewServer.js";

export class DesktopPreviewService {
  private readonly operations = new Map<string, Promise<void>>();
  constructor(private readonly projects: DesktopProjectService, private readonly terminals: DesktopTerminalManager, private readonly staticPreview: StaticPreviewServer) {}

  start(projectId: string, entry?: string, sessionId?: string) {
    return this.enqueue(projectId, sessionId, () => this.startNow(projectId, entry, sessionId));
  }

  private async startNow(projectId: string, entry?: string, sessionId?: string) {
    const project = await this.projects.checkout(projectId, sessionId);
    const running = this.staticPreview.status(project.id);
    if (running) return { kind: "static" as const, url: running.url };
    const availability = await this.projects.projectPreviewAvailability(projectId, sessionId);
    if (!availability.available) throw new Error(availability.reason);
    if ("kind" in availability) {
      const selected = entry ?? availability.entry;
      if (!availability.entries.includes(selected)) throw new Error("所选 HTML 入口已失效，请重新选择。");
      const result = await this.staticPreview.start(project.id, project.path, selected);
      this.terminals.clearPreviewFailure(project.id);
      return { kind: "static" as const, ...result };
    }
    return { kind: "script" as const, ...(await this.terminals.startPreview(project.id, project.path, availability.command)), command: availability.command };
  }

  async status(projectId: string, sessionId?: string) {
    const project = await this.projects.checkout(projectId, sessionId);
    const running = this.staticPreview.status(project.id);
    if (running) return { kind: "static" as const, url: running.url };
    const status = this.terminals.previewStatus(project.id);
    return status.kind === "running" ? { kind: "script" as const, terminalId: status.terminalId, url: status.url } : status;
  }

  stop(projectId: string, sessionId?: string): Promise<{ stopped: true }> {
    return this.enqueue(projectId, sessionId, () => this.stopNow(projectId, sessionId));
  }

  private async stopNow(projectId: string, sessionId?: string): Promise<{ stopped: true }> {
    const { id } = await this.projects.checkout(projectId, sessionId);
    const terminalId = this.terminals.list(id).find(entry => entry.slotId === "preview")?.terminalId;
    if (terminalId) this.terminals.dispose(terminalId);
    this.terminals.clearPreviewFailure(id);
    await this.staticPreview.stopPage(id);
    return { stopped: true };
  }

  /** 项目移除或工作树清理后，那里的终端、开发服务器和预览不能继续占着目录和端口。 */
  async dispose(checkoutId: string): Promise<void> {
    this.terminals.disposeCheckout(checkoutId);
    await this.staticPreview.dispose(checkoutId);
  }

  private enqueue<T>(projectId: string, sessionId: string | undefined, operation: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([projectId, sessionId]);
    const result = (this.operations.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.then(() => undefined, () => undefined);
    this.operations.set(key, tail);
    void tail.then(() => {
      if (this.operations.get(key) === tail) this.operations.delete(key);
    });
    return result;
  }
}
