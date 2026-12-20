import { Console } from "node:console";
import { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { requireIsolatedEnvironment } from "./isolation.js";

const hostArgument = process.argv.indexOf("--biny-runtime-host");
// 标准输出只走协议帧。任何库的日志都改到标准错误，避免混进帧流。
globalThis.console = new Console(process.stderr, process.stderr);

const fatal = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[fatal] ${message}\n`);
  process.exit(1);
};
process.on("uncaughtException", fatal);
process.on("unhandledRejection", fatal);

try {
  const environment = requireIsolatedEnvironment();
  if (hostArgument >= 0) {
    // 与适配器同一入口启动 Host，启动计划因此不会去找 Electron。
    const { runRuntimeHostProcess } = await import("../../runtime/hostProcess.js");
    await runRuntimeHostProcess(process.argv.slice(hostArgument + 1));
  } else {
    Object.defineProperty(process, "stdout", { configurable: true, get: () => process.stderr });
    const { runBridge } = await import("./server.js");
    await runBridge({
      environment, hostEntry: fileURLToPath(import.meta.url),
      input: process.stdin, output: new Socket({ fd: 1, readable: false, writable: true })
    });
  }
} catch (error) {
  fatal(error);
}
