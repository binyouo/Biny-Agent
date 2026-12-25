import { app } from "electron";
import { globalConfigDir } from "../../../config/paths.js";
import { startRuntimeHostApp } from "./runtimeHostStartup.js";
import { configureSafeStorageForHome, prepareEncryptionKey } from "./DesktopSafeStorageCredentialStore.js";

app.setName("Biny");
configureSafeStorageForHome(app);

const runtimeHostLaunchIndex = process.argv.indexOf("--biny-runtime-host");
const memoryOwnerLaunchIndex = process.argv.indexOf("--biny-memory-owner");
if (prepareEncryptionKey(app)) {
  // 只生成密钥，就绪后自行退出。
} else if (memoryOwnerLaunchIndex >= 0) {
  void startRuntimeHostApp(app, async () => {
    const { DesktopConfigStore } = await import("./DesktopConfigStore.js");
    const { runMemoryOwnerProcess } = await import("../../../runtime/memoryProcess.js");
    await runMemoryOwnerProcess(process.argv.slice(memoryOwnerLaunchIndex + 1),
      (_root, configRoot) => new DesktopConfigStore(configRoot));
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    app.exit(1);
  });
} else if (runtimeHostLaunchIndex >= 0) {
  void startRuntimeHostApp(app, async () => {
    const { runRuntimeHostProcess } = await import("../../../runtime/hostProcess.js");
    await runRuntimeHostProcess(process.argv.slice(runtimeHostLaunchIndex + 1), {
      createConfigStore: async (_workspaceRoot, configDir) => {
        const { DesktopConfigStore } = await import("./DesktopConfigStore.js");
        return new DesktopConfigStore(configDir ?? globalConfigDir());
      }
    });
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    app.exit(1);
  });
} else {
  await import("./desktopMain.js");
}
