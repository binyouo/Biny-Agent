/**
 * Biny 里 "electron" 模块的替身。随包运行时用普通 Node 运行后台，由构建脚本把它装成 node_modules/electron，
 * 浏览器、桌面控制等代码不用改就能运行。网页和窗口都在界面进程里，由系统自带的网页引擎显示。
 * 只实现这些代码实际用到的部分。Electron 版仍使用真正的 electron。
 */
export * from "./app.js";
export * from "./dialog.js";
export * from "./session.js";
export * from "./window.js";
export { WebContents } from "./contents.js";
export { connectNative, receiveNative } from "./native.js";
/** 共用代码静态导入它，但在 Biny 里总是改用桥接传入的通道。 */
export const ipcMain = undefined;
