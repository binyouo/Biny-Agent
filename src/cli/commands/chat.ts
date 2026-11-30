import { tuiCommand } from "./tui.js";

export async function chatCommand(workspaceRoot: string, version?: string, themeName?: string): Promise<void> {
  await tuiCommand(workspaceRoot, version, undefined, "new", themeName);
}
