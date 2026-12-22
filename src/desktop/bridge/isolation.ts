import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BINY_KEYCHAIN_SERVICE, keychainService } from "../../config/credentials.js";
import { DEFAULT_AGENT_DIR, DEFAULT_CONFIG_DIR } from "../../config/paths.js";

export interface BridgeEnvironment {
  shared?: true;
  agentDir: string;
  desktopRoot: string;
  keychainService: string;
}

/** 正式版桌面端的数据目录，与 Electron 的默认位置一致。界面进程按同样的规则查找。 */
export function formalDesktopRoot(homeDir = os.homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(platform === "win32" ? env.APPDATA || path.join(homeDir, "AppData", "Roaming") : path.join(homeDir, "Library", "Application Support"), "Biny");
}

/**
 * 在读取任何配置之前核对隔离条件。缺一项就拒绝启动：
 * 回落到默认目录或默认 Keychain 服务会直接读写正式版的数据。
 */
export function requireIsolatedEnvironment(env: NodeJS.ProcessEnv = process.env, homeDir = os.homedir()): BridgeEnvironment {
  const agentDir = env.BINY_AGENT_DIR?.trim();
  if (!agentDir || !path.isAbsolute(agentDir)) throw new Error("Beta 需要用绝对路径设置 BINY_AGENT_DIR。");
  const resolved = path.resolve(agentDir);
  const formal = [path.join(homeDir, path.dirname(DEFAULT_AGENT_DIR)), path.join(homeDir, DEFAULT_CONFIG_DIR), formalDesktopRoot(homeDir, process.platform, env)];
  // 符号链接也要按真实位置核对，否则链接到正式版目录仍会写进去。
  if ([resolved, realLocation(resolved)].some((location) => formal.some((root) => isInside(location, root) || isInside(location, realLocation(root))))) {
    throw new Error("Beta 的 BINY_AGENT_DIR 不能位于正式版数据目录。");
  }
  const service = keychainService(env);
  if (service === BINY_KEYCHAIN_SERVICE) throw new Error("Beta 需要独立的 BINY_KEYCHAIN_SERVICE，不能使用正式版的 Keychain 服务。");
  // 普通 Node 下只要配置目录有 credentials.enc，Host 启动计划就会转去唤起已安装的 Electron 版。
  for (const name of ["credentials.enc", "desktop-host.json"]) {
    if (existsSync(path.join(resolved, name))) {
      throw new Error(`Beta 数据目录里有正式版桌面端的 ${name}，两者不兼容。请移走 ${path.join(resolved, name)} 后重试，Beta 不会读取或启动正式版。`);
    }
  }
  return { agentDir: resolved, desktopRoot: path.join(path.dirname(resolved), "desktop"), keychainService: service };
}

function realLocation(location: string): string {
  return existsSync(location) ? realpathSync(location) : path.join(realLocation(path.dirname(location)), path.basename(location));
}

function isInside(location: string, root: string): boolean {
  // Windows 的路径不区分大小写，relative 会按平台规则比较。
  const relative = path.relative(root, location);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
