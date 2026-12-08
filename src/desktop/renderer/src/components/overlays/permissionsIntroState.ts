/** 首次启动的系统权限页是否还要显示；记在主窗口的本地存储里。 */
const doneKey = "biny.permissionsIntroDone";

/** 只在 macOS 上、没点过「继续」时显示。读不到本地存储时不显示，免得每次启动都拦在前面。 */
export function permissionsIntroPending(): boolean {
  if (document.documentElement.dataset.platform !== "darwin") return false;
  try { return window.localStorage.getItem(doneKey) !== "true"; }
  catch { return false; }
}

export function markPermissionsIntroDone(): void {
  // 存不下时下次启动读取同样会失败，permissionsIntroPending 随之不再显示。
  try { window.localStorage.setItem(doneKey, "true"); } catch { /* 见上 */ }
}
