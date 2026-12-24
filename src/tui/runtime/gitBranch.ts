import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitInspectionEnvironment } from "../../tools/git/environment.js";
import { programPath } from "../../utils/programs.js";

const execFileAsync = promisify(execFile);

export async function readGitBranch(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(programPath("git"), ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd, env: gitInspectionEnvironment(), timeout: 1000, windowsHide: true });
    const branch = stdout.trim();
    return branch && branch !== "HEAD" ? branch : undefined;
  } catch {
    return undefined;
  }
}
