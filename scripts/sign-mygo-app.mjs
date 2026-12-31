// 由 mygo build 在生成磁盘映像前调用（mygo.json 的 macos.signCommand）：嵌入 Electron 辅助程序，由内到外签名，需要时公证。
// 用法：node scripts/sign-mygo-app.mjs <.app>
// 设置 BINY_MYGO_SIGN_IDENTITY 时按发布要求签名并公证。否则用 BINY_MYGO_LOCAL_IDENTITY（本机开发证书）或 ad-hoc 签名，不启用 Hardened Runtime，也不公证。
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (command, args) => execFileSync(command, args, { stdio: "inherit" });

function isMachO(file) {
  const head = Buffer.alloc(8);
  const handle = openSync(file, "r");
  try {
    if (readSync(handle, head, 0, 8, 0) < 8) return false;
  } finally {
    closeSync(handle);
  }
  const magic = head.readUInt32BE(0);
  // 通用二进制与 Java class 文件的开头相同，后面是架构数量，Java 则是大得多的版本号。
  return [0xcefaedfe, 0xcffaedfe].includes(magic) || magic === 0xcafebabe && head.readUInt32BE(4) < 20;
}

/** 列出包内需要单独签名的代码，内层在前。.app 和 .framework 的主程序随整包签名，不单独列出。 */
export function nestedCode(app) {
  const found = [];
  const visit = directory => {
    // readdir 的 recursive 会跟进 framework 里的软链接，把同一份代码列出多次，所以逐层读取。
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      const name = path.relative(app, file);
      if (entry.isDirectory()) {
        visit(file);
        if (/\.(?:app|framework)$/u.test(entry.name)) found.push(name);
      } else if (entry.isFile() && !/(?:^|\/)Contents\/MacOS\/[^/]+$/u.test(name) &&
        !/([^/]+)\.framework\/Versions\/[^/]+\/\1$/u.test(name) && isMachO(file)) found.push(name);
    }
  };
  visit(app);
  const depth = name => name.split(path.sep).length;
  return found.sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
}

/** Hardened Runtime 默认禁止的能力，按实际使用的程序放开。 */
export function entitlementsFor(name) {
  if (name === "") return "app";
  if (name === "Contents/Resources/runtime/bin/node" || name.includes("/node_modules/@oven/bun-") || name.startsWith("Contents/Resources/electron/") && !/\.(?:framework|dylib)$/u.test(name)) return "node";
  if (name.endsWith("/calendar-reader")) return "calendar";
  if (name.endsWith("/computer-use.app") || name.endsWith("/activity-browser-tab")) return "automation";
  return undefined;
}

/** 从 security find-identity 的输出里选开发证书，返回证书的哈希。 */
export function developmentIdentity(identities) {
  return /^\s*\d+\) ([0-9A-F]{40}) "Apple Development: /mu.exec(identities)?.[1];
}

/**
 * 本机构建用的签名身份。ad-hoc 签名只能按这一次构建的哈希识别，重新构建后系统会当成另一个应用，
 * 屏幕录制和辅助功能都要重新授权；用固定证书签名就不会。没有开发证书时仍用 ad-hoc。
 */
export function localIdentity() {
  return process.env.BINY_MYGO_LOCAL_IDENTITY
    || developmentIdentity(execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" })) || "-";
}

function sign(app, identity, release) {
  for (const name of [...nestedCode(app), ""]) {
    const entitlements = release ? entitlementsFor(name) : undefined;
    execFileSync("codesign", ["--force", "--sign", identity,
      ...release ? ["--options", "runtime", "--timestamp"] : [],
      ...entitlements ? ["--entitlements", path.join(root, "native/mygo-desktop/entitlements", `${entitlements}.plist`)] : [],
      path.join(app, name)], { stdio: ["ignore", "ignore", "pipe"] });
  }
  run("codesign", ["--verify", "--deep", "--strict", app]);
}

/** 提交 Apple 公证并附加票据。公证服务不接收 .app，先打成 zip。 */
export function notarize(file) {
  const { APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID } = process.env;
  if (!APPLE_ID || !APPLE_APP_SPECIFIC_PASSWORD || !APPLE_TEAM_ID) throw new Error("公证需要 APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD 和 APPLE_TEAM_ID。");
  const work = mkdtempSync(path.join(os.tmpdir(), "biny-notarize-"));
  try {
    let upload = file;
    if (file.endsWith(".app")) {
      upload = path.join(work, "app.zip");
      run("ditto", ["-c", "-k", "--keepParent", file, upload]);
    }
    let result;
    try {
      // 审核不通过时 notarytool 仍可能返回 0，以 status 为准。
      result = JSON.parse(execFileSync("xcrun", ["notarytool", "submit", upload, "--apple-id", APPLE_ID, "--password", APPLE_APP_SPECIFIC_PASSWORD,
        "--team-id", APPLE_TEAM_ID, "--wait", "--output-format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
    } catch {
      // 子进程错误里带有完整命令行，不能原样抛出，否则密码会进入日志。
      throw new Error(`${path.basename(file)} 提交公证失败。`);
    }
    if (result.status !== "Accepted") throw new Error(`${path.basename(file)} 没有通过公证：${result.status}（提交编号 ${result.id}）`);
    run("xcrun", ["stapler", "staple", file]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = path.resolve(process.argv[2] ?? "");
  if (!app.endsWith(".app")) throw new Error("用法：node scripts/sign-mygo-app.mjs <.app>");
  // MyGo 的资源复制会展开 framework 中的符号链接，用 ditto 原样嵌入。
  run("ditto", [path.join(root, "out/mygo/electron"), path.join(app, "Contents/Resources/electron")]);
  const identity = process.env.BINY_MYGO_SIGN_IDENTITY || process.env.BINY_MYGO_LOCAL_IDENTITY || "-";
  const release = Boolean(process.env.BINY_MYGO_SIGN_IDENTITY) && identity !== "-";
  sign(app, identity, release);
  if (release) notarize(app);
}
