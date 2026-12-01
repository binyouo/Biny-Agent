import { spawn } from "node:child_process";

export async function launchDetached(executable: string, args: string[], cwd?: string): Promise<void> {
  const child = spawn(executable, args, { cwd, detached: true, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
}
