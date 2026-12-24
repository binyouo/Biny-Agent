import { Menu, type MenuItemConstructorOptions } from "electron";

/**
 * 浮窗、登录窗口和 Agent 的浏览器窗口属于辅助进程。Electron 默认菜单里的 ⌘Q 会结束这个进程，后台服务也跟着中断，
 * 所以换成只含编辑和窗口操作的菜单，退出转告主程序。
 */
export function installHelperMenu(quit: () => void): void {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  const item = (role: MenuItemConstructorOptions["role"], label: string): MenuItemConstructorOptions => ({ role, label });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Biny", submenu: [{ label: "退出 Biny", accelerator: "Command+Q", click: quit }] },
    { label: "编辑", submenu: [
      item("undo", "撤销"), item("redo", "重做"), { type: "separator" },
      item("cut", "剪切"), item("copy", "复制"), item("paste", "粘贴"), item("pasteAndMatchStyle", "粘贴并匹配样式"), item("selectAll", "全选")
    ] },
    { label: "视图", submenu: [
      item("reload", "重新加载"), { type: "separator" },
      item("resetZoom", "实际大小"), item("zoomIn", "放大"), item("zoomOut", "缩小"), { type: "separator" }, item("togglefullscreen", "切换全屏")
    ] },
    { label: "窗口", submenu: [item("minimize", "最小化"), item("close", "关闭窗口")] }
  ]));
}
