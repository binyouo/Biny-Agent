import { existsSync } from "node:fs";
import path from "node:path";
import { app, session, type WebContents } from "electron";

export interface BrowserDownload { path: string; state: "started" | "completed" | "failed" }

/**
 * 面板里的网页画面由 MyGo 绘制，没有窗口可以弹出系统保存面板，下载会停在看不见的地方。
 * 这里改为直接存进“下载”，进度交给主窗口提示；浮窗和登录窗口仍弹保存面板。对之后创建的所有分区生效。
 */
export function saveBrowserDownloads(decide: (contents: WebContents) => "ask" | "save" | "deny", report: (download: BrowserDownload) => void): void {
  const saving = new Set<string>();
  app.on("session-created", (browsing) => {
    if (browsing === session.defaultSession) return;
    browsing.on("will-download", (event, item, contents) => {
      const decision = decide(contents);
      if (decision === "ask") return;
      if (decision === "deny") { event.preventDefault(); return; }
      const wanted = path.join(app.getPath("downloads"), path.basename(item.getFilename()) || "download");
      const { dir, name, ext } = path.parse(wanted);
      let file = wanted;
      // 已经开始、还没落盘的下载也占着名字。
      for (let index = 2; saving.has(file) || existsSync(file); index += 1) file = path.join(dir, `${name} (${index})${ext}`);
      saving.add(file);
      item.setSavePath(file);
      report({ path: file, state: "started" });
      item.once("done", (_event, state) => {
        saving.delete(file);
        report({ path: file, state: state === "completed" ? "completed" : "failed" });
      });
    });
  });
}
