// 构建可独立运行的 Biny 桌面版。产物只写入 out/mygo，不影响 Electron 版的 out/main、out/renderer 和 dist。
// 用法：node scripts/build-mygo-beta.mjs [--runtime-only | --dmg | --installer]
// 运行时含本机架构的原生模块，macOS 版和 Windows 版各自在对应系统上构建。
// --installer 用于 Windows，额外生成 out/mygo/release/*-setup-*.exe，不签名。
// --dmg 用于 macOS，额外生成 out/mygo/release/*.dmg。设置 BINY_MYGO_SIGN_IDENTITY 和 APPLE_* 后使用 Developer ID 签名并公证，否则为 ad-hoc 签名。
// 不带 --dmg 的本机构建优先用钥匙串里的 Apple Development 证书签名，重新构建后系统权限仍然有效；BINY_MYGO_LOCAL_IDENTITY 可指定证书，设为 - 时用 ad-hoc。
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localIdentity, notarize } from "./sign-mygo-app.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = path.join(root, "out/mygo");
const runtime = path.join(output, "runtime");
const modules = path.join(runtime, "node_modules");
const appName = "Biny";
const platform = `${process.platform}-${process.arch}`;
const windows = process.platform === "win32";

function run(command, args, cwd = root) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

function runAsync(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${args[0]} 退出：${signal ?? code}`)));
  });
}

const manifest = (directory) => JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));

// Node 的 rmSync 在递归删除时可能不按 maxRetries 重试 ENOTEMPTY；Finder 等程序在删除期间
// 重新写入 .DS_Store 会让整个构建直接失败，因此在这里显式重试。
const removableErrorCodes = new Set(["EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM"]);
function removeTree(target) {
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!removableErrorCodes.has(error.code) || attempt >= 9) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * (attempt + 1));
    }
  }
}

/** 编译产物直接引用的包。只收集静态出现的裸模块名，其余依赖由各包的 package.json 继续展开。 */
function importedPackages(directory) {
  const names = new Set();
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const source = readFileSync(path.join(entry.parentPath, entry.name), "utf8");
    for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire(?:\.resolve)?\(\s*)["']([^"'./][^"']*)["']/gu)) {
      // tsc 也会输出由类型引用带入的 Electron 窗口模块。共享模式由单独的 Electron 辅助程序提供内置模块。
      if (specifier.startsWith("node:") || specifier === "electron") continue;
      const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
      if (existsSync(path.join(root, "node_modules", name, "package.json"))) names.add(name);
    }
  }
  return [...names].sort();
}

function resolvePackage(name, from) {
  for (let directory = from; ; directory = path.dirname(directory)) {
    const candidate = path.join(directory, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    if (path.dirname(directory) === directory) return undefined;
  }
}

const supported = (list, value) => !list?.length || (list.some((item) => item.startsWith("!")) ? !list.includes(`!${value}`) : list.includes(value));

// 只去掉运行时不会读取的文件；许可证保留。
const skippedFile = /\.(?:d\.[cm]?ts|map|pdb|tsbuildinfo|ts|tsx|mts|cts|flow)$|\.md$/u;
const skippedDirectory = new Set([".bin", "test", "tests", "__tests__", "example", "examples", ".github"]);
// 参数是用斜杠分隔的路径。
const skippedPath = [
  // node-pty 只需要本机架构的成品，不带编译中间文件。
  (file) => file.includes("node-pty/build/Release/obj.target"),
  (file) => file.includes("node-pty/prebuilds/") && !`${file}/`.includes(`/prebuilds/${platform}/`),
  // 只保留本机架构的推理库。浏览器版 wasm 在 Node 中不会加载。
  (file) => file.includes("onnxruntime-node/bin/") && /\/(?:linux|win32|darwin)(?:\/|$)/u.test(file) && !`${file}/`.includes(`/${process.platform}/`),
  (file) => file.includes("onnxruntime-node/bin/") && /\/(?:arm64|x64)(?:\/|$)/u.test(file) && !`${file}/`.includes(`/${process.arch}/`),
  (file) => /onnxruntime-web\/dist\/.*\.(?:wasm|mjs|js)$/u.test(file) && !/ort\.node\.min\.(?:mjs|js)$/u.test(file),
  (file) => /@huggingface\/transformers\/dist\/(?:.*\.wasm|transformers\.web.*)$/u.test(file),
  (file) => /typescript\/lib\/(?:tsserver|_tsserver|typingsInstaller|_typingsInstaller|tsc|_tsc|watchGuard)\.js$/u.test(file)
];

function copyPackage(source, target) {
  cpSync(source, target, {
    recursive: true, dereference: true,
    filter: (file) => {
      const relative = path.relative(source, file);
      if (relative === "") return true;
      const name = path.basename(file), location = file.replaceAll(path.sep, "/");
      if (relative.split(path.sep)[0] === "node_modules" || skippedPath.some((skip) => skip(location))) return false;
      return statSync(file).isDirectory() ? !skippedDirectory.has(name) : !skippedFile.test(name) || /licen[cs]e|notice/iu.test(name);
    }
  });
}

/** 按锁定版本铺开依赖：编译产物直接引用的包固定在顶层，其余先到先得，版本冲突时放在依赖它的包下面。 */
function installClosure(names) {
  const top = new Map();
  for (const name of names) top.set(name, resolvePackage(name, root));
  const copied = new Set();
  const visit = (name, from, parent) => {
    const source = resolvePackage(name, from);
    if (!source) return false;
    const info = manifest(source);
    if (!supported(info.os, process.platform) || !supported(info.cpu, process.arch)) return true;
    if (!top.has(name)) top.set(name, source);
    const target = top.get(name) === source ? path.join(modules, name) : path.join(parent, "node_modules", name);
    if (copied.has(target)) return true;
    copied.add(target);
    copyPackage(source, target);
    if (name === "node-pty") {
      // 包管理器解压或从缓存恢复后可能丢失执行位，预编译版本和本机编译的都要补上。
      for (const directory of [`prebuilds/${platform}`, "build/Release"]) {
        const helper = path.join(target, directory, "spawn-helper");
        if (existsSync(helper)) chmodSync(helper, 0o755);
      }
    }
    for (const dependency of Object.keys(info.dependencies ?? {})) {
      if (!visit(dependency, source, target)) throw new Error(`${info.name} 缺少依赖 ${dependency}`);
    }
    for (const dependency of Object.keys({ ...info.optionalDependencies, ...info.peerDependencies })) visit(dependency, source, target);
    return true;
  };
  for (const name of names) if (!visit(name, root, modules)) throw new Error(`没有安装 ${name}`);
  return copied.size;
}

/** 随包的 Node 必须能脱离本机独立运行，Homebrew 版依赖外部动态库，不能分发。 */
function bundleNode() {
  const target = path.join(runtime, "bin", windows ? "node.exe" : "node");
  mkdirSync(path.dirname(target), { recursive: true });
  const license = ["LICENSE", "../LICENSE"].map((file) => path.join(path.dirname(realpathSync(process.execPath)), file)).find((file) => existsSync(file));
  if (license) cpSync(license, path.join(runtime, "bin/LICENSE.node"));
  if (windows) {
    cpSync(realpathSync(process.execPath), target);
    return;
  }
  const libraries = execFileSync("otool", ["-L", process.execPath], { encoding: "utf8" }).split("\n").slice(1).map((line) => line.trim().split(" ")[0]).filter(Boolean);
  const external = libraries.filter((library) => !library.startsWith("/usr/lib/") && !library.startsWith("/System/"));
  if (external.length) throw new Error(`当前 Node 依赖 ${external.join("、")}，请改用 nodejs.org 的官方发行版构建。`);
  cpSync(realpathSync(process.execPath), target);
  chmodSync(target, 0o755);
}

// 保留 Electron 的 app 名称、框架软链接和许可证。safeStorage、实例锁与
// Agent 浏览器沿用原版实现，启动不再读取桌面注册文件里的可执行路径。
function bundleHelper() {
  const source = path.join(root, "node_modules/electron");
  const dist = path.join(source, "dist");
  const target = path.join(output, "electron");
  const binary = windows ? "electron.exe" : "Electron.app/Contents/MacOS/Electron";
  if (!existsSync(path.join(dist, binary))) run(process.execPath, [path.join(source, "install.js")]);
  const version = manifest(source).version;
  if (readFileSync(path.join(dist, "version"), "utf8").trim() !== version) throw new Error("Electron 运行时版本与依赖不匹配。");
  if (!windows) run("lipo", [path.join(dist, binary), "-verify_arch", process.arch === "x64" ? "x86_64" : process.arch]);
  removeTree(target);
  if (windows) {
    cpSync(dist, target, { recursive: true });
  } else {
    run("ditto", [dist, target]);
    const helper = path.join(target, "Electron.app");
    run("codesign", ["--force", "--deep", "--sign", "-", helper]);
    run("codesign", ["--verify", "--deep", "--strict", helper]);
  }
  console.log(`共享数据辅助程序 Electron ${version}。`);
}

async function buildRuntime() {
  if (process.platform !== "darwin" && !windows) throw new Error("桌面版只支持在 macOS 或 Windows 上构建。");
  const [major] = process.versions.node.split(".").map(Number);
  if (major < 22) throw new Error("需要 Node.js 22 或更高版本。");
  removeTree(runtime);
  // 类型编译与下面的原生程序、页面构建互不依赖，同时进行，收集依赖之前等它结束。
  const compiled = runAsync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "-p", "config/tsconfig.bridge.json"]);
  run(process.execPath, ["scripts/copy-bundled-skills.mjs", "out/mygo/runtime/dist/bundled-skills"]);
  run(process.execPath, ["scripts/prepare-rtk.mjs"]);
  if (!windows) {
    // CI 按源码和工具链缓存 out/native，命中时不再重新编译。
    if (process.env.BINY_MYGO_NATIVE_READY !== "true") for (const name of ["activity", "calendar"]) run(process.execPath, [`scripts/build-${name}-sidecar.mjs`]);
    // 编译产物在 dist 下解析 ../../out/native，保留独立签名的辅助应用。
    for (const name of ["computer-use.app", "activity-input-monitor", "activity-ocr", "activity-browser-tab", "focused-window-probe", "calendar-reader"]) {
      cpSync(path.join(root, "out/native", name), path.join(runtime, "out/native", name), { recursive: true });
    }
    run("codesign", ["--verify", "--deep", "--strict", path.join(runtime, "out/native/computer-use.app")]);
  }
  const rtk = path.join(root, "out/rtk", process.arch);
  if (existsSync(rtk)) cpSync(rtk, path.join(runtime, "out/rtk", process.arch), { recursive: true });
  const { name, version, type, license } = manifest(root);
  writeFileSync(path.join(runtime, "package.json"), `${JSON.stringify({ name, version, type, license, private: true }, null, 2)}\n`);
  cpSync(path.join(root, "LICENSE"), path.join(runtime, "LICENSE"));
  cpSync(path.join(root, "THIRD_PARTY_NOTICES.txt"), path.join(runtime, "THIRD_PARTY_NOTICES.txt"));
  cpSync(path.join(root, "src/browser-extension"), path.join(runtime, "dist/browser-extension"), { recursive: true });
  const shared = path.join(runtime, "shared");
  mkdirSync(shared, { recursive: true });
  writeFileSync(path.join(shared, "package.json"), JSON.stringify({ name: "Biny", version, type, main: "main.mjs" }));
  writeFileSync(path.join(shared, "main.mjs"), 'import "../dist/desktop/bridge/shared.js";\n');
  // 沙盒图表页使用原版组件。只构建这个入口，不写 Electron 应用产物。
  const { build } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const renderer = path.join(root, "src/desktop/renderer");
  await build({
    configFile: false, root: renderer, base: "./", plugins: [react()], logLevel: "warn",
    build: {
      outDir: path.join(shared, "out/renderer"), emptyOutDir: true, reportCompressedSize: false,
      rollupOptions: { input: path.join(renderer, "mygo-diagram.html") }
    }
  });
  // 远程窗口的画面区整页内联，打成一个脚本。
  await build({
    configFile: false, root: renderer, publicDir: false, logLevel: "warn",
    build: {
      outDir: path.join(runtime, "embeds"), emptyOutDir: false, reportCompressedSize: false,
      lib: { entry: path.join(renderer, "src/remoteClient/screenPage.ts"), formats: ["iife"], name: "binyRemoteScreen", fileName: () => "remote-screen.js" }
    }
  });
  await compiled;
  for (const [file, source] of Object.entries({
    "morphdom.js": "node_modules/morphdom/dist/morphdom-umd.min.js",
    "strudel.js": "node_modules/@strudel/web/dist/index.js",
    "player.js": "src/desktop/renderer/src/pattern-player.js",
    "theme.css": "src/desktop/renderer/src/styles/theme.css",
    "pattern.css": "src/desktop/renderer/src/styles/markdown-pattern.css"
  })) cpSync(path.join(root, source), path.join(runtime, "embeds", file));
  // Code Mode 按平台名查找 Bun，扫描不到；安装依赖时只会装上本机对应的那个包。
  const bun = Object.keys(manifest(root).optionalDependencies).filter((name) => name.startsWith("@oven/bun-") && existsSync(path.join(root, "node_modules", name)));
  if (bun.length !== 1) throw new Error("没有安装本机对应的 Bun，请先运行 pnpm install。");
  const packages = [...importedPackages(path.join(runtime, "dist")), ...bun];
  const count = installClosure(packages);
  bundleNode();
  bundleHelper();
  console.log(`运行时：Node ${process.version}（${platform}），直接依赖 ${packages.length} 个，共 ${count} 个包。`);
}

const project = path.join(root, "native/mygo-desktop");

// Windows 版把运行时和 Electron 放在程序旁边，配置因此与 macOS 不同，构建时从 mygo.json 生成。
function buildWindows() {
  const config = path.join(project, ".mygo/windows");
  mkdirSync(config, { recursive: true });
  const { name, slug, identifier, urlSchemes } = JSON.parse(readFileSync(path.join(project, "mygo.json"), "utf8"));
  const from = (file) => path.relative(config, file).replaceAll(path.sep, "/");
  cpSync(path.join(root, "build/icon-master.png"), path.join(config, "icon.png"));
  writeFileSync(path.join(config, "mygo.json"), `${JSON.stringify({
    name, slug, identifier, urlSchemes, version: manifest(root).version, icon: "icon.png", main: "../..",
    out: from(path.join(output, "app")), resources: [from(runtime), from(path.join(output, "electron"))]
  }, null, 2)}\n`);
  const installer = process.argv.includes("--installer");
  const arch = process.arch === "x64" ? "amd64" : process.arch;
  const directory = path.join(output, "app", `windows-${arch}`);
  // 旧版本的安装程序文件名不同，不清掉会被当成这次的产物。
  removeTree(directory);
  run("go", ["tool", "mygo", "build", "-platform", `windows/${arch}`, ...installer ? [] : ["-skip-installer"], ".mygo/windows"], project);
  const files = readdirSync(directory);
  if (!files.includes(`${appName}.exe`)) throw new Error("没有找到构建出的程序。");
  if (installer) {
    const setup = files.find((file) => /-setup-.*\.exe$/u.test(file));
    if (!setup) throw new Error("没有找到构建出的安装程序。");
    const release = path.join(output, "release");
    removeTree(release);
    mkdirSync(release, { recursive: true });
    cpSync(path.join(directory, setup), path.join(release, `biny-mygo-beta-setup-${manifest(root).version}-${arch}.exe`));
  }
  console.log(`\n${path.join(directory, `${appName}.exe`)}`);
}

function buildApp() {
  const resources = path.join(project, "resources");
  mkdirSync(resources, { recursive: true });
  // 图标沿用现版，由 build:icons 生成。
  cpSync(path.join(root, "build/icon-master.png"), path.join(resources, "icon.png"));
  const identity = process.env.BINY_MYGO_SIGN_IDENTITY || "-";
  const dmg = process.argv.includes("--dmg");
  // 安装包会发给别人，不用个人的开发证书。
  process.env.BINY_MYGO_LOCAL_IDENTITY = dmg ? "-" : localIdentity();
  // 嵌入 Electron 辅助程序、签名和公证由 mygo.json 的 signCommand 完成，磁盘映像里的就是最终的应用。
  run("go", ["tool", "mygo", "build", "-version", manifest(root).version, "-sign", identity, ...dmg ? [] : ["-skip-dmg"]], project);
  const files = readdirSync(path.join(output, "app"), { recursive: true });
  const built = files.find((file) => file.endsWith(`${appName}.app`));
  if (!built) throw new Error("没有找到构建出的 .app。");
  const target = path.join(output, `${appName}.app`);
  removeTree(target);
  run("ditto", [path.join(output, "app", built), target]);
  run("codesign", ["--verify", "--deep", "--strict", target]);
  if (dmg) {
    const image = files.find((file) => file.endsWith(".dmg"));
    if (!image) throw new Error("没有找到构建出的磁盘映像。");
    if (identity !== "-") notarize(path.join(output, "app", image));
    // 发布流程仍同时上传 Electron 版的 Biny-*.dmg，这里沿用原来的文件名，避免互相覆盖。
    const release = path.join(output, "release");
    removeTree(release);
    mkdirSync(release, { recursive: true });
    run("ditto", [path.join(output, "app", image), path.join(release, `biny-mygo-beta-${manifest(root).version}-${process.arch}.dmg`)]);
  }
  console.log(`\n${target}`);
}

await buildRuntime();
if (!process.argv.includes("--runtime-only")) (windows ? buildWindows : buildApp)();
