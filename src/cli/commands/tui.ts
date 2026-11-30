import type { TuiLaunchMode } from "../../tui/types.js";

export async function tuiCommand(
  workspaceRoot: string,
  version?: string,
  initialSession?: string,
  launchMode: TuiLaunchMode = "new",
  themeName?: string
): Promise<void> {
  const { startTui } = await import("../../tui/index.js");
  await startTui(workspaceRoot, version, initialSession, launchMode, themeName);
}
