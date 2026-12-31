// 比较当前工作树的协议与生产入口。这里的引用计数不等于用户功能覆盖率。
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = file => readFileSync(path.join(root, file), "utf8");
const base = "native/mygo-desktop";
const protocol = read("src/desktop/protocol.ts").split("export const desktopIpc = {")[1].split("} as const;")[0];
const entries = [...protocol.matchAll(/^ {2}(\w+): "([^"]+)"/gm)].map(([, key, channel]) => [key, channel]);
if (!entries.length || entries.length !== protocol.split("\n").filter(line => /^ {2}\w+:/u.test(line)).length) throw new Error("无法完整解析 desktopIpc");
const files = readdirSync(path.join(root, base), { recursive: true })
  .filter(name => /^(?:internal\/.*|[^/]+)\.go$/u.test(name) && !name.endsWith("_test.go")).sort();
const references = new Map();
for (const file of files) {
  const code = read(path.join(base, file)).replace(/^\s*\/\/.*$/gm, "");
  for (const [, key] of code.matchAll(/"([a-zA-Z][a-zA-Z0-9.]*)"/g)) {
    if (!references.has(key)) references.set(key, file.replace(/^internal\//u, ""));
  }
}
const keys = new Set(entries.map(([key]) => key));
const preload = read("src/desktop/electron/preload/index.ts");
for (const [, alias, method] of preload.matchAll(/^ {2}(\w+): .*?desktopIpc\.(\w+)/gm)) {
  if (alias !== method && !keys.has(alias) && references.has(alias)) {
    throw new Error(`${references.get(alias)} 使用了 preload 别名 ${alias}，请核对协议键 ${method}`);
  }
}
const bridge = {
  activitySummary: "activity.summary", openSession: "session.open", readEarlierHistory: "session.earlier", readSessionTrace: "turn.trace",
  sendPrompt: "send", cancelRun: "run.stop", answerUserInput: "question.answer",
  resolvePermission: "permission.resolve", resumeInterruptedTurn: "run.resume", sessionHandoff: "session.handoff", taskInspection: "task.read", editPrompt: "run.edit",
  retryPrompt: "run.retry", switchMessageVersion: "message.version",
  toolCatalog: "composer.catalog", skillSettings: "composer.catalog", messageReact: "message.react", saveAttachment: "attachment.add",
  resolveDroppedFile: "attachment.add"
};
const native = {
  ...Object.fromEntries(["createTerminal", "listTerminals", "writeTerminal", "resizeTerminal", "disposeTerminal", "terminalEvent"].map(key => [key, "panels/terminal.go"])),
  ...Object.fromEntries(["quickChatToggle", "quickChatHide", "quickChatClose", "quickChatOpenInMain", "quickChatGetClickThrough", "quickChatSetClickThrough", "quickChatFocusInput", "quickChatClickThroughChanged"].map(key => [key, "app/quick_chat.go"])),
  activityRequestPermission: "permission/system.go", openSystemSettings: "permission/system.go",
  quickChatScreenContext: "app/quick_chat.go", referenceOpen: "app/launch.go", settingsCloseRequest: "settings/center.go", settingsCloseResponse: "settings/center.go", browserSnapshot: "panels/browser.go",
  openBrowser: "panels/browser.go", browserAction: "panels/browser.go", browserBounds: "panels/browser.go", browserState: "panels/browser.go"
};
const tally = new Map();
const rows = entries.map(([key, channel]) => {
  const op = bridge[key];
  let status = "未检出", evidence = "—";
  if (op) {
    if (!references.has(op) || !read("src/desktop/bridge/protocol.ts").includes(`"${op}":`)) throw new Error(`请核对 ${key} 对应的 ${op}`);
    status = "专用协议";
    evidence = `${op} · ${references.get(op)}`;
  } else if (native[key]) {
    if (!files.includes("internal/" + native[key])) throw new Error(native[key]);
    status = "原生路径";
    evidence = native[key];
  } else if (references.has(key)) {
    status = "同名引用";
    evidence = references.get(key);
  }
  tally.set(status, (tally.get(status) ?? 0) + 1);
  return `| \`${key}\` | \`${channel}\` | ${status} | ${evidence} |`;
});
const totals = [...tally].map(([key, value]) => `${key} ${value}`).join("，");
const report = `# MyGo 与 Electron 桌面协议逐项对照

由 \`node scripts/audit-mygo-parity.mjs\` 生成。功能结论、验收范围和优先级见 [日常替代审计](MYGO_PARITY.md)。

共 ${rows.length} 项，${totals}。

以 \`src/desktop/protocol.ts\` 中的 desktopIpc 为全集，含事件和窗口操作。按声明顺序逐项列出。证据路径相对于 \`native/mygo-desktop/internal\`，顶层 Go 文件除外。

- 同名引用表示 Go 生产源码出现了同名字面量。仅列排序后的首个文件，可能是事件、字段或配置名，不能证明调用成功。
- 专用协议列出替代部分或全部用途的桥接操作。原生路径标明本机实现，终端和项目浏览器不与原版共享标签或视图。
- 未检出表示没有找到上述入口。动态调用、服务内部复用及间接事件可能漏计。界面独有功能另见功能审计。
- 本表不计算完成率。运行 \`node scripts/audit-mygo-parity.mjs --check\` 检查协议或引用变化以及常见的 preload 别名误用。

| 协议键 | Electron 通道 | 静态分类 | MyGo 线索 |
| --- | --- | --- | --- |
${rows.join("\n")}
`;
const output = "docs/MYGO_IPC_AUDIT.md";
if (process.argv.includes("--check")) {
  if (read(output) !== report) throw new Error("审计清单已过期，请运行 node scripts/audit-mygo-parity.mjs");
} else writeFileSync(path.join(root, output), report);
console.log(`${rows.length} 项，${totals}`);
