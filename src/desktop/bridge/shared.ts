// 共享模式复用 Electron 的实例锁、系统密钥和 Agent 浏览器。主窗口由 MyGo 绘制。
import { app } from "electron";
import { realpathSync } from "node:fs";
import { setDesktopMemoryEntry } from "../../runtime/memory/transport.js";
import { Console } from "node:console";
import { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { globalAgentDir, globalConfigDir } from "../../config/paths.js";
import { DesktopConfigStore } from "../electron/main/DesktopConfigStore.js";
import { configureSafeStorageForHome } from "../electron/main/DesktopSafeStorageCredentialStore.js";
import { startRuntimeHostApp } from "../electron/main/runtimeHostStartup.js";

app.setName("Biny");
configureSafeStorageForHome(app);
const userDataRoot = path.join(os.homedir(), "Library", "Application Support", "Biny");
app.setPath("userData", userDataRoot);
globalThis.console = new Console(process.stderr, process.stderr);

async function start(): Promise<void> {
  const host = process.argv.indexOf("--biny-runtime-host");
  const memory = process.argv.indexOf("--biny-memory-owner");
  // Memory Owner 的启动器会显式传入解析过软链接的共享数据目录。
  if (memory >= 0 && process.env.BINY_AGENT_DIR &&
      realpathSync(process.env.BINY_AGENT_DIR) === realpathSync(globalAgentDir({ env: {} }))) {
    delete process.env.BINY_AGENT_DIR;
  }
  if (process.env.BINY_AGENT_DIR || process.env.BINY_KEYCHAIN_SERVICE || process.env.BINY_MYGO_SHARED !== "1") {
    throw new Error("共享模式需要独立启动，不能混用 Beta 配置。");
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
  if (!app.requestSingleInstanceLock()) {
    console.error("Biny 正在使用原有数据。请完全退出另一版本后重试。");
    app.exit(73);
    return;
  }
  app.on("window-all-closed", () => {});
  await startRuntimeHostApp(app, async () => {
    app.setActivationPolicy("accessory");
    const { runBridge } = await import("./server.js");
    const output = new Socket({ fd: 1, readable: false, writable: true });
    Object.defineProperty(process, "stdout", { configurable: true, get: () => process.stderr });
    await runBridge({
      environment: {
        agentDir: globalAgentDir(), desktopRoot: path.join(userDataRoot, "workspaces", "default"),
        shared: true, keychainService: "electron-safe-storage"
      },
      hostEntry: app.getAppPath(), input: process.stdin, output
    });
  });
}

void start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  app.exit(1);
});
