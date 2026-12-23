import { app, dialog, session, type BrowserWindow, type WebContents } from "electron";

/** 正在看网页的一方：MyGo 面板自己询问用户，独立窗口用系统对话框询问。没有人在看时为空。 */
export type PageViewer = BrowserWindow | AskUser | undefined;
export type AskUser = (message: string, refuse: string, agree: string) => Promise<boolean>;

/** 询问正在看网页的用户。 */
export async function askViewer(viewer: NonNullable<PageViewer>, message: string, refuse: string, agree: string): Promise<boolean> {
  if (typeof viewer === "function") return await viewer(message, refuse, agree);
  return (await dialog.showMessageBox(viewer, { type: "question", message, buttons: [refuse, agree], defaultId: 0, cancelId: 0, noLink: true })).response === 1;
}

// 不读取用户的内容，也不离开网页，和常见浏览器一样直接同意。
const harmless: ReadonlySet<string> = new Set([
  "fullscreen", "pointerLock", "keyboardLock", "clipboard-sanitized-write", "storage-access", "top-level-storage-access", "mediaKeySystem",
  "persistent-storage", "background-sync", "screen-wake-lock"
]);

// 需要用户同意的权限。没有列出的一律拒绝。
const labels: Readonly<Record<string, string>> = {
  "media video": "使用摄像头", "media audio": "使用麦克风", "display-capture": "录制屏幕", geolocation: "获取你的位置",
  notifications: "发送系统通知", "clipboard-read": "读取剪贴板", midi: "使用 MIDI 设备", midiSysex: "使用 MIDI 设备",
  "idle-detection": "了解你是否正在使用电脑", fileSystem: "读写你选择的文件"
};

function webOrigin(url: string): string | undefined {
  return /^https?:/iu.test(url) && URL.canParse(url) ? new URL(url).origin : undefined;
}

/**
 * Electron 默认同意网页的一切请求。这里改为询问正在看网页的用户；没有人在看的页面，例如 Agent 在后台打开的，一律拒绝。
 * 同意在本次运行内有效，拒绝在这个页面重新加载前有效，都不落盘。
 * 对之后创建的所有分区生效。应用自己的页面用默认分区，不受影响；远程画面和图表渲染创建分区后会换成自己的规则。
 */
export function guardWebPermissions(viewer: (contents: WebContents) => PageViewer): void {
  app.on("session-created", (browsing) => {
    if (browsing === session.defaultSession) return;
    const allowed = new Set<string>();
    const refused = new WeakMap<WebContents, Set<string>>();

    browsing.setPermissionCheckHandler((_contents, permission, url, { mediaType }) => (
      harmless.has(permission) || allowed.has(`${String(webOrigin(url))} ${permission === "media" ? `media ${String(mediaType)}` : permission}`)
    ));

    browsing.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (harmless.has(permission)) { callback(true); return; }
      const origin = webOrigin(details.requestingUrl);
      const scheme = "externalURL" in details && URL.canParse(details.externalURL ?? "") ? new URL(details.externalURL!).protocol : undefined;
      const wanted = permission === "media" ? ("mediaTypes" in details ? details.mediaTypes ?? [] : []).map((type) => `media ${type}`) : [scheme ? `${permission} ${scheme}` : permission];
      const purposes = wanted.map((name) => scheme ? `打开其他应用（${scheme}）` : labels[name]);
      const grants = wanted.map((name) => `${String(origin)} ${name}`);
      if (grants.length > 0 && grants.every((grant) => allowed.has(grant))) { callback(true); return; }
      const watching = viewer(contents);
      if (!origin || !watching || grants.length === 0 || purposes.includes(undefined) || grants.some((grant) => refused.get(contents)?.has(grant))) { callback(false); return; }
      void askViewer(watching, `${new URL(origin).host} 想${purposes.join("、")}，要允许吗？`, "不允许", "允许").catch(() => false).then((agreed) => {
        if (agreed) for (const grant of grants) allowed.add(grant);
        else if (!contents.isDestroyed()) {
          const page = refused.get(contents) ?? new Set();
          if (!refused.has(contents)) contents.once("did-navigate", () => { refused.delete(contents); });
          refused.set(contents, new Set([...page, ...grants]));
        }
        callback(agreed);
      });
    });
  });
}
