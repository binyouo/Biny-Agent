import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 提示词让助手用 biny 命令派任务、建例行任务。桌面版随包带着同一版本的命令行，放到 PATH 最前面，
 * 没装命令行版的人也能用，装了别的版本的也不会用错。从源码或 npm 运行时没有这个目录，PATH 不变。
 */
export function putBundledCliOnPath(
  env: NodeJS.ProcessEnv = process.env,
  directory = fileURLToPath(new URL("../../cli", import.meta.url))
): void {
  if (!existsSync(path.join(directory, "biny"))) return;
  // Windows 的变量名不区分大小写，复制出来的环境里可能写作 Path。
  const name = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const rest = (env[name] ?? "").split(path.delimiter).filter((entry) => entry && entry !== directory);
  env[name] = [directory, ...rest].join(path.delimiter);
}
