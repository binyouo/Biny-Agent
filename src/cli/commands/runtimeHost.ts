import { runRuntimeHostProcess } from "../../runtime/hostProcess.js";

export async function runtimeHostCommand(): Promise<void> {
  const commandIndex = process.argv.indexOf("runtime-host");
  await runRuntimeHostProcess(commandIndex < 0 ? [] : process.argv.slice(commandIndex + 1));
}
