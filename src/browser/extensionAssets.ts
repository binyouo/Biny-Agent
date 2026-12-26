import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { globalAgentDir } from "../config/paths.js";
import { relayCredentialsSchema } from "./relayClient.js";
import { BrowserRelayError } from "./relayProtocol.js";

const execFileAsync = promisify(execFile);

export async function openChromeExtensionManager(
  execute: (command: string, args: string[], options: { timeout: number }) => Promise<unknown> = execFileAsync,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (platform !== "darwin") throw new BrowserRelayError("unavailable", "自动打开 Chrome 仅支持 macOS，请在 Chrome 中打开 chrome://extensions/。");
  try { await execute("/usr/bin/open", ["-a", "Google Chrome", "chrome://extensions/"], { timeout: 5000 }); }
  catch { throw new BrowserRelayError("unavailable", "无法打开 Chrome，请确认已安装 Google Chrome，或在 Chrome 中打开 chrome://extensions/。"); }
}

const installedDirectory = (): string => path.join(globalAgentDir(), "browser-extension");

/** 和扩展放在一起、只给内置浏览器用的文件。 */
const desktopOnlyFiles = new Set(["page.js", "page.d.ts"]);
/** 旧版扩展有、现在没有的文件。 */
const retiredFiles = ["commands.js", "frames.js", "options.html", "options.js", "page.js", "page.d.ts"];

/** 把端口和凭据放进扩展目录，扩展自己读取，不用用户粘贴。没有装过扩展时不写；不传凭据时删掉。 */
export async function writeExtensionCredentials(credentials: { port: number; token: string } | undefined, target = installedDirectory()): Promise<void> {
  const file = path.join(target, "config.json");
  if (!credentials) { await rm(file, { force: true }); return; }
  try { await access(path.join(target, "manifest.json")); } catch { return; }
  await writeFile(`${file}.tmp`, JSON.stringify(credentials), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

export async function prepareBrowserExtension(target = installedDirectory()): Promise<string> {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.join(moduleDirectory, "browser-extension"), path.join(moduleDirectory, "..", "browser-extension"), path.resolve(process.cwd(), "src", "browser-extension")];
  for (const source of candidates) {
    try { await access(path.join(source, "manifest.json")); } catch { continue; }
    await mkdir(target, { recursive: true, mode: 0o700 });
    const files = (await readdir(source)).filter((file) => !desktopOnlyFiles.has(file)).sort();
    const digest = createHash("sha256");
    for (const file of files) digest.update(file).update(await readFile(path.join(source, file)));
    const manifest = JSON.parse(await readFile(path.join(source, "manifest.json"), "utf8")) as { version: string };
    // 旧版桌面应用的扩展文件在 asar 包里，整个目录一起复制会失败，只能逐个文件复制。
    for (const file of files) if (file !== "manifest.json") await copyFile(path.join(source, file), path.join(target, file));
    // 版本带上内容摘要，扩展据此判断自己是不是旧的，改动扩展时不用记得提升版本号。manifest 最后写，扩展重新加载时文件已经齐了。
    await writeFile(path.join(target, "manifest.json"), `${JSON.stringify({ ...manifest, version_name: `${manifest.version} (${digest.digest("hex").slice(0, 8)})` }, null, 2)}\n`);
    for (const file of retiredFiles) await rm(path.join(target, file), { force: true });
    return target;
  }
  throw new Error("未找到随包发布的浏览器扩展，请重新构建 Biny。");
}

/** Chrome 从扩展目录加载代码，Biny 更新后要换成随包的新文件。返回目录里的扩展版本，没有装过扩展时返回 undefined。 */
export async function refreshBrowserExtension(target = installedDirectory()): Promise<string | undefined> {
  const manifest = path.join(target, "manifest.json");
  try { await access(manifest); } catch { return undefined; }
  await prepareBrowserExtension(target);
  return (JSON.parse(await readFile(manifest, "utf8")) as { version_name: string }).version_name;
}

/** 在 Biny 桌面端之外安装扩展。桌面端用过的话，把它的端口和凭据一起放进去；没用过时等它启动后再写。 */
export async function installExtensionForRelay(relayFile: string): Promise<string> {
  const target = await prepareBrowserExtension();
  const saved = relayCredentialsSchema.safeParse(await readFile(relayFile, "utf8").then((text) => JSON.parse(text) as unknown).catch(() => undefined));
  if (saved.success && !saved.data.off) await writeExtensionCredentials({ port: saved.data.port, token: saved.data.token }, target);
  return target;
}
