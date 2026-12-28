// 共享模式复用 Electron 的实例锁、系统密钥和 Agent 浏览器。主窗口由 MyGo 绘制。
import { app } from "electron";
import { mkdirSync, realpathSync } from "node:fs";
import { registerDesktopRuntimeHost } from "../../runtime/host/lifecycle.js";
import { setDesktopMemoryEntry } from "../../runtime/memory/transport.js";
import { Console } from "node:console";
import path from "node:path";
import { globalAgentDir, globalConfigDir } from "../../config/paths.js";
import { DesktopConfigStore } from "../electron/main/DesktopConfigStore.js";
import { configureSafeStorageForHome, prepareEncryptionKey } from "../electron/main/DesktopSafeStorageCredentialStore.js";
import { startRuntimeHostApp } from "../electron/main/runtimeHostStartup.js";
import { takeBridgeChannel } from "./channel.js";
import { formalDesktopRoot } from "./isolation.js";

app.setName("Biny");
configureSafeStorageForHome(app);
const userDataRoot = formalDesktopRoot();
// 首次使用时目录还不存在，setPath 会报错。
mkdirSync(userDataRoot, { recursive: true });
app.setPath("userData", userDataRoot);
globalThis.console = new Console(process.stderr, process.stderr);

const fatal = (label: string, error: unknown): never => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`[fatal] ${label}: ${message}\n`);
  app.exit(1);
  throw error;
};

async function start(): Promise<void> {
  const openChannel = takeBridgeChannel();
  if (prepareEncryptionKey(app)) return;
  const host = process.argv.indexOf("--biny-runtime-host");
  const memory = process.argv.indexOf("--biny-memory-owner");
  // Memory Owner 的启动器会显式传入解析过软链接的共享数据目录。
  if (memory >= 0 && process.env.BINY_AGENT_DIR &&
      realpathSync(process.env.BINY_AGENT_DIR) === realpathSync(globalAgentDir({ env: {} }))) {
    delete process.env.BINY_AGENT_DIR;
  }
  if (process.env.BINY_AGENT_DIR || process.env.BINY_KEYCHAIN_SERVICE || host < 0 && memory < 0 && process.env.BINY_MYGO_SHARED !== "1") {
    // 命令行版按登记的位置直接唤起后台服务，不带共享标记。
    throw new Error("共享模式需要独立启动，不能混用隔离配置。");
  }
  setDesktopMemoryEntry(app.getAppPath());
  if (host >= 0 || memory >= 0) {
    await startRuntimeHostApp(app, async () => {
      if (memory >= 0) {
        const { runMemoryOwnerProcess } = await import("../../runtime/memoryProcess.js");
        await runMemoryOwnerProcess(process.argv.slice(memory + 1), (_root, config) => new DesktopConfigStore(config));
      } else {
        const { runRuntimeHostProcess } = await import("../../runtime/hostProcess.js");
        await runRuntimeHostProcess(process.argv.slice(host + 1), {
          createConfigStore: async (_root, config) => new DesktopConfigStore(config ?? globalConfigDir())
        });
      }
    });
    return;
  }
  process.on("uncaughtException", (error) => { fatal("uncaughtException", error); });
  process.on("unhandledRejection", (reason) => {
    const message = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
    process.stderr.write(`[bridge] unhandledRejection: ${message}\n`);
  });
  Object.defineProperty(process, "stdout", { configurable: true, get: () => process.stderr });
  if (!app.requestSingleInstanceLock()) {
    console.error("Biny 正在使用原有数据。请完全退出另一版本后重试。");
    app.exit(73);
    return;
  }
  app.on("window-all-closed", () => {});
  await startRuntimeHostApp(app, async () => {
    if (process.platform === "darwin") app.setActivationPolicy("accessory");
    // 只有安装好的应用会带上界面程序的位置，开发时的运行目录随时会重建，不登记。
    const window = process.env.BINY_MYGO_APP;
    if (window) await registerDesktopRuntimeHost({ executable: process.execPath, appPath: app.getAppPath(), window, configDir: globalConfigDir() });
    const { runBridge } = await import("./server.js");
    await runBridge({
      environment: {
        agentDir: globalAgentDir(), desktopRoot: path.join(userDataRoot, "workspaces", "default"),
        shared: true, keychainService: "electron-safe-storage"
      },
      hostEntry: app.getAppPath(), ...await openChannel()
    });
  });
}

void start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  app.exit(1);
});
