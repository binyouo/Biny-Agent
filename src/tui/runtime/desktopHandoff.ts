import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { desktopApplicationLaunch } from "../../runtime/host/lifecycle.js";
import { launchDetached } from "../../utils/launchDetached.js";

const execFileAsync = promisify(execFile);

export async function openDesktopSession(workspaceRoot: string, sessionId: string): Promise<void> {
  if (process.platform === "win32") {
    const desktop = desktopApplicationLaunch();
    await launchDetached(desktop.window ?? desktop.executable, [...desktop.window ? [] : [desktop.appPath], "--biny-workspace", path.resolve(workspaceRoot), "--biny-session", sessionId]);
    return;
  }
  if (process.platform !== "darwin") throw new Error("`/app` requires an installed Biny Desktop on macOS or Windows.");
  const applicationName = process.env.BINY_DESKTOP_APP?.trim() || "Biny";
  // 应用已经运行时，open 只有带 -n 才会传递参数；第二个实例把参数交给已打开的窗口后退出。
  await execFileAsync("/usr/bin/open", [
    "-n",
    "-a",
    applicationName,
    "--args",
    "--biny-workspace",
    path.resolve(workspaceRoot),
    "--biny-session",
    sessionId
  ]);
}
