import { execFile } from "node:child_process";
import { gitInspectionEnvironment } from "../../tools/git/environment.js";

export async function readGitBranch(cwd: string): Promise<string | undefined> {
  return await new Promise((resolve) => {
    execFile(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd, env: gitInspectionEnvironment(), timeout: 1000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        const branch = stdout.trim();
        resolve(branch && branch !== "HEAD" ? branch : undefined);
      }
    );
  });
}
