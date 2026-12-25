import { closeSync, openSync, readSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { globalAgentDir } from "../config/paths.js";
import { programPath } from "../utils/programs.js";

interface KnownAcpAgent {
  packageName: string;
  /** 没有填写参数时，用这些参数进入 ACP 模式。 */
  args: string[];
}

/** 能用 npx 临时启动的 Agent。键是命令名，与预设里的启动命令一致。 */
const knownAgents: Record<string, KnownAcpAgent> = {
  "claude-agent-acp": { packageName: "@agentclientprotocol/claude-agent-acp", args: [] },
  "codex-acp": { packageName: "@agentclientprotocol/codex-acp", args: [] },
  gemini: { packageName: "@google/gemini-cli", args: ["--acp"] },
  "pi-acp": { packageName: "pi-acp", args: [] },
  commandcode: { packageName: "command-code", args: ["acp"] },
  dsh: { packageName: "@deepseek-ai/dsh", args: ["--profile", "acp"] }
};

/** 有自己安装程序、不能用 npx 启动的 Agent。 */
const nativeAgentArgs: Record<string, string[]> = { agy: ["acp"], "cursor-agent": ["acp"] };

export interface AcpLaunchPlan {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** 经 npx 启动，第一次要下载，启动时限要放宽。 */
  viaNpx: boolean;
  /** 配置没有指定、但这个 Agent 必须先完成的登录方式。 */
  authMethodId?: string;
}

/**
 * 决定实际启动什么：填写了路径就用它；否则在 PATH 和常见安装位置里找；
 * 找不到时，认识的 Agent 改用 npx。其余原样启动，由系统报告找不到程序。
 */
export function resolveAcpLaunch(launch: { command: string; args: string[] }, env: NodeJS.ProcessEnv): AcpLaunchPlan {
  const { command } = launch;
  const known = Object.hasOwn(knownAgents, command) ? knownAgents[command] : undefined;
  const args = launch.args.length ? launch.args : known?.args ?? nativeAgentArgs[command] ?? [];
  const authMethodId = /^cursor-agent(?:\.\w+)?$/u.test(path.basename(command)) ? "cursor_login" : undefined;
  if (/[\\/]/u.test(command)) return { command, args, env, viaNpx: false, authMethodId };
  const searchEnv = withInstallDirectories(env);
  if (command === "agy") return { command: findAntigravityCli(searchEnv), args, env: searchEnv, viaNpx: false };
  const installed = findProgram(command, searchEnv);
  if (installed || !known) return { command: installed ?? command, args, env: searchEnv, viaNpx: false, authMethodId };
  const npx = findProgram("npx", searchEnv);
  if (!npx) return { command, args, env: searchEnv, viaNpx: false, authMethodId };
  return {
    command: npx,
    args: ["-y", `${known.packageName}@latest`, ...args],
    // 单独的缓存目录不受用户全局 npm 缓存损坏或权限问题影响。
    env: { ...searchEnv, npm_config_cache: path.join(globalAgentDir(), "npm-cache") },
    viaNpx: true, authMethodId
  };
}

function withInstallDirectories(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform === "win32") return env;
  const home = env.HOME ?? os.homedir();
  const directories = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const directory of [
    ...[".local/bin", "bin", ".claude/local", ".bun/bin", ".cargo/bin", ".npm-global/bin"].map((entry) => path.join(home, entry)),
    "/usr/local/bin", "/opt/homebrew/bin", "/opt/homebrew/sbin"
  ]) if (!directories.includes(directory)) directories.push(directory);
  return { ...env, PATH: directories.join(path.delimiter) };
}

function findProgram(name: string, env: NodeJS.ProcessEnv): string | undefined {
  if (process.platform === "win32") {
    try { return programPath(name, { env, batch: true }); }
    catch { return undefined; }
  }
  return candidatesOnPath(name, env).at(0);
}

function candidatesOnPath(name: string, env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? "").split(path.delimiter).filter((directory) => path.isAbsolute(directory))
    .map((directory) => path.join(directory, name)).filter(isExecutable);
}

function isExecutable(file: string): boolean {
  try {
    const stat = statSync(file);
    return stat.isFile() && (process.platform === "win32" || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

/** Antigravity 编辑器也会在 PATH 里放一个叫 agy 的脚本，启动它会打开编辑器窗口，而不是命令行。 */
function findAntigravityCli(env: NodeJS.ProcessEnv): string {
  const windows = process.platform === "win32";
  const official = windows
    ? path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "agy", "bin", "agy.exe")
    : path.join(env.HOME ?? os.homedir(), ".local", "bin", "agy");
  const onPath = windows ? [findProgram("agy", env)] : candidatesOnPath("agy", env);
  const found = [process.env.AGY_BIN, official, ...onPath].find((file) => file && isExecutable(file) && !isEditorLauncher(file));
  if (found) return found;
  throw new Error("找不到 Antigravity CLI（agy）。请先安装它并在终端运行 agy 登录；Antigravity 编辑器自带的同名命令不能用于 ACP。");
}

function isEditorLauncher(file: string): boolean {
  const head = Buffer.alloc(64 * 1024);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    const text = head.toString("utf8", 0, readSync(descriptor, head, 0, head.length, 0));
    return text.startsWith("#!") && /ELECTRON_RUN_AS_NODE|\bcli\.js\b/u.test(text);
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}
