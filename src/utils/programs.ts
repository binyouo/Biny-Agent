import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";
import crossSpawn from "cross-spawn";

const executables = [".com", ".exe"];
const batchFiles = [".bat", ".cmd"];

export interface ProgramSearch {
  env?: NodeJS.ProcessEnv;
  /** 连同 npm 安装的 .cmd 一起查找，只有经 spawnProgram 这类入口才能启动它们。 */
  batch?: boolean;
  platform?: NodeJS.Platform;
  isFile?: (file: string) => boolean;
}

/**
 * Windows 按名字启动程序时先找工作目录再找 PATH，打开的项目里放一个 git.exe 就会被运行。
 * 因此先从 PATH 中找出完整路径再启动。其他系统不看工作目录，原样返回。
 * ssh、taskkill 这类不关心工作目录的程序改在 SystemRoot 里启动，效果相同。
 */
export function programPath(name: string, { env = process.env, batch = false, platform = process.platform, isFile = isProgramFile }: ProgramSearch = {}): string {
  if (platform !== "win32") return name;
  const { win32 } = path;
  const extensions = batch ? [...executables, ...batchFiles] : executables;
  const names = extensions.includes(win32.extname(name).toLowerCase()) ? [name] : extensions.map((extension) => name + extension);
  const missing = (): Error => Object.assign(new Error(`spawn ${name} ENOENT`), { code: "ENOENT" });
  if (win32.isAbsolute(name)) {
    const file = [...names, name].find(isFile);
    if (!file) throw missing();
    return file;
  }
  if (/[\\/]/u.test(name)) return name;
  const key = Object.keys(env).findLast((entry) => entry.toUpperCase() === "PATH");
  for (const entry of (key && env[key] || "").split(";")) {
    const directory = entry.replace(/^"(.*)"$/u, "$1");
    if (!win32.isAbsolute(directory)) continue;
    const found = names.map((file) => win32.join(directory, file)).find(isFile);
    if (found) return found;
  }
  throw missing();
}

/** 启动用户安装的命令行程序。npm 在 Windows 上安装的是 .cmd，只能经 cmd 启动，参数也要按它的规则转义。 */
export function spawnProgram(command: string, args: string[], options: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams {
  const file = programPath(command, { env: options.env, batch: true });
  return isBatchFile(file) ? crossSpawn(file, args, options) as ChildProcessWithoutNullStreams : spawn(file, args, options);
}

export function spawnProgramSync(command: string, args: string[], options: SpawnSyncOptions): SpawnSyncReturns<string | Buffer> {
  const file = programPath(command, { env: options.env, batch: true });
  return isBatchFile(file) ? crossSpawn.sync(file, args, options) : spawnSync(file, args, options);
}

/** Windows 没有进程组，.cmd 又只是一层外壳，只结束它会留下真正的程序继续改文件，要连子进程一起结束。 */
export function killWindowsProgram(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { cwd: process.env.SystemRoot, windowsHide: true, stdio: "ignore" })
    .once("error", () => { child.kill(); })
    .once("exit", (code) => { if (code !== 0) child.kill(); });
}

function isBatchFile(file: string): boolean {
  return process.platform === "win32" && batchFiles.includes(path.extname(file).toLowerCase());
}

/** 应用商店的程序是特殊链接，读取目标会失败，只看链接本身。 */
function isProgramFile(file: string): boolean {
  try {
    return !lstatSync(file).isDirectory();
  } catch {
    return false;
  }
}
