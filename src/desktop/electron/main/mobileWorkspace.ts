import { randomUUID } from "node:crypto";
import type { WorkspacePeer } from "../../../remote/workspace.js";
import type { DesktopBrowserService } from "./DesktopBrowserService.js";
import type { DesktopTerminalManager } from "./DesktopTerminalManager.js";
import { readRemoteWorkspaceBinding } from "../../../remoteHosts/workspace.js";

// 每条已登记的手机连接独立授权。切换项目会释放控制权，终端仍由电脑管理。
export function mobileWorkspace(
  projectId: string, root: string, sessionId: string,
  browser: Pick<DesktopBrowserService, "mobileBrowser" | "releaseMobileBrowser">,
  terminals: Pick<DesktopTerminalManager, "list" | "create" | "dispose" | "read" | "resize" | "write">,
  approve: (kind: "browser" | "terminal") => Promise<boolean>
): WorkspacePeer {
  const owner = randomUUID();
  const grants = new Map<string, Promise<void>>();
  let closed = false;
  let previous: { terminalId: string; sequence: number; replay: string } | undefined;
  async function allow(kind: "browser" | "terminal") {
    if (closed) throw new Error("会话已切换。");
    let grant = grants.get(kind);
    if (!grant) {
      grant = (async () => {
        if (kind === "terminal" && await readRemoteWorkspaceBinding(root)) throw new Error("SSH 项目暂不支持手机终端。");
        if (closed || !await approve(kind)) throw new Error("电脑未允许本次访问。");
      })();
      grants.set(kind, grant);
      void grant.catch(() => grants.delete(kind));
    }
    await grant;
    if (closed) throw new Error("会话已切换。");
  }
  return {
    async browser(command) {
      if (command.type === "release") {
        browser.releaseMobileBrowser(projectId, owner);
        return {};
      }
      await allow("browser");
      return await browser.mobileBrowser(projectId, sessionId, owner, command, () => closed);
    },
    async terminal(command) {
      await allow("terminal");
      const items = terminals.list(projectId);
      if (command.type === "list") return { items };
      if (command.type === "create") {
        if (items.length >= 20) throw new Error("项目已打开 20 个终端。");
        const slotId = "mobile-" + randomUUID();
        const { terminalId } = await terminals.create(projectId, root, command.cols, command.rows, slotId);
        return { terminalId, slotId };
      }
      const { terminalId } = command;
      if (!items.some(item => item.terminalId === terminalId)) throw new Error("终端已退出或不属于当前项目。");
      if (command.type === "read") {
        const next = terminals.read(terminalId);
        // 使用同一连接上已确认的前缀。滚动缓冲区换页或重连时重置终端。
        const prefix = previous?.terminalId === terminalId && previous.sequence === command.sequence && next.replay.startsWith(previous.replay) ? previous.replay : undefined;
        previous = next;
        const data = Buffer.from(next.replay.slice(prefix?.length ?? 0)).subarray(-640 * 1024);
        return { sequence: next.sequence, reset: prefix === undefined, data: data.toString("base64") };
      }
      if (command.type === "close") terminals.dispose(terminalId);
      if (command.type === "resize") terminals.resize(terminalId, command.cols, command.rows);
      if (command.type === "write") terminals.write(terminalId, command.data);
      return {};
    },
    close() {
      closed = true;
      previous = undefined;
      browser.releaseMobileBrowser(projectId, owner);
    }
  };
}
