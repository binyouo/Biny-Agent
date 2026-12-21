// 构建可独立运行的 Biny MyGo Beta.app。产物只写入 out/mygo，不影响 Electron 版的 out/main、out/renderer 和 dist。
// 用法：node scripts/build-mygo-beta.mjs [--runtime-only]
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = path.join(root, "out/mygo");
const runtime = path.join(output, "runtime");
const modules = path.join(runtime, "node_modules");
const appName = "Biny MyGo Beta";
const platform = `${process.platform}-${process.arch}`;

function run(command, args, cwd = root) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

const manifest = (directory) => JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));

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
const skippedFile = /\.(?:d\.[cm]?ts|map|tsbuildinfo|ts|tsx|mts|cts|flow)$|\.md$/u;
const skippedDirectory = new Set([".bin", "test", "tests", "__tests__", "example", "examples", ".github"]);
const skippedPath = [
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
      const name = path.basename(file);
      if (relative.split(path.sep)[0] === "node_modules" || skippedPath.some((skip) => skip(file))) return false;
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
  const libraries = execFileSync("otool", ["-L", process.execPath], { encoding: "utf8" }).split("\n").slice(1).map((line) => line.trim().split(" ")[0]).filter(Boolean);
  const external = libraries.filter((library) => !library.startsWith("/usr/lib/") && !library.startsWith("/System/"));
  if (external.length) throw new Error(`当前 Node 依赖 ${external.join("、")}，请改用 nodejs.org 的官方发行版构建。`);
  const target = path.join(runtime, "bin/node");
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(realpathSync(process.execPath), target);
  chmodSync(target, 0o755);
  const license = path.join(path.dirname(realpathSync(process.execPath)), "../LICENSE");
  if (existsSync(license)) cpSync(license, path.join(runtime, "bin/LICENSE.node"));
}

// 保留 Electron 的 app 名称、框架软链接和许可证。safeStorage、实例锁与
// Agent 浏览器沿用原版实现，启动不再读取桌面注册文件里的可执行路径。
function bundleHelper() {
  const source = path.join(root, "node_modules/electron");
  const dist = path.join(source, "dist");
  const target = path.join(output, "electron");
  const binary = "Electron.app/Contents/MacOS/Electron";
  if (!existsSync(path.join(dist, binary))) run(process.execPath, [path.join(source, "install.js")]);
  const version = manifest(source).version;
  if (readFileSync(path.join(dist, "version"), "utf8").trim() !== version) throw new Error("Electron 运行时版本与依赖不匹配。");
  run("lipo", [path.join(dist, binary), "-verify_arch", process.arch === "x64" ? "x86_64" : process.arch]);
  rmSync(target, { recursive: true, force: true, maxRetries: 3 });
  run("ditto", [dist, target]);
  const helper = path.join(target, "Electron.app");
  run("codesign", ["--force", "--deep", "--sign", "-", helper]);
  run("codesign", ["--verify", "--deep", "--strict", helper]);
  console.log(`共享数据辅助程序 Electron ${version}。`);
}

async function buildRuntime() {
  if (process.platform !== "darwin") throw new Error("Beta 目前只支持在 macOS 上构建。");
  const [major] = process.versions.node.split(".").map(Number);
  if (major < 22) throw new Error("需要 Node.js 22 或更高版本。");
  rmSync(runtime, { recursive: true, force: true, maxRetries: 3 });
  run(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "-p", "config/tsconfig.bridge.json"]);
  run(process.execPath, ["scripts/copy-bundled-skills.mjs", "out/mygo/runtime/dist/bundled-skills"]);
  run(process.execPath, ["scripts/prepare-rtk.mjs"]);
  run(process.execPath, ["scripts/build-activity-sidecar.mjs"]);
  // NativeProcessDriver 在 dist/computer 下解析 ../../out/native，保留独立签名的辅助应用。
  for (const name of ["computer-use.app", "activity-input-monitor", "activity-ocr"]) {
    cpSync(path.join(root, "out/native", name), path.join(runtime, "out/native", name), { recursive: true });
  }
  run("codesign", ["--verify", "--deep", "--strict", path.join(runtime, "out/native/computer-use.app")]);
  const rtk = path.join(root, "out/rtk", process.arch);
  if (existsSync(rtk)) cpSync(rtk, path.join(runtime, "out/rtk", process.arch), { recursive: true });
  const { name, version, type, license } = manifest(root);
  writeFileSync(path.join(runtime, "package.json"), `${JSON.stringify({ name, version, type, license, private: true }, null, 2)}\n`);
  cpSync(path.join(root, "THIRD_PARTY_NOTICES.txt"), path.join(runtime, "THIRD_PARTY_NOTICES.txt"));
  cpSync(path.join(root, "src/browser-extension"), path.join(runtime, "dist/browser-extension"), { recursive: true });
  const shared = path.join(runtime, "shared");
  mkdirSync(shared, { recursive: true });
  writeFileSync(path.join(shared, "package.json"), JSON.stringify({ name: "Biny", version, type, main: "main.mjs" }));
  writeFileSync(path.join(shared, "main.mjs"), 'import "../dist/desktop/bridge/shared.js";\n');
  // 接力窗口和沙盒图表页使用原版组件。只构建两个入口，不写 Electron 应用产物。
  const { build } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const renderer = path.join(root, "src/desktop/renderer");
  await build({
    configFile: false, root: renderer, base: "./", plugins: [react()], logLevel: "warn",
    build: {
      outDir: path.join(shared, "out/renderer"), emptyOutDir: true, reportCompressedSize: false,
      rollupOptions: { input: [path.join(renderer, "remote.html"), path.join(renderer, "mygo-diagram.html")] }
    }
  });
  for (const [file, source] of Object.entries({
    "morphdom.js": "node_modules/morphdom/dist/morphdom-umd.min.js",
    "strudel.js": "node_modules/@strudel/web/dist/index.js",
    "player.js": "src/desktop/renderer/src/pattern-player.js",
    "theme.css": "src/desktop/renderer/src/styles/theme.css",
    "pattern.css": "src/desktop/renderer/src/styles/markdown-pattern.css"
  })) cpSync(path.join(root, source), path.join(runtime, "embeds", file));
  const packages = importedPackages(path.join(runtime, "dist"));
  const count = installClosure(packages);
  const ptyRoot = path.join(modules, "node-pty");
  for (const helper of [
    path.join(ptyRoot, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
    path.join(ptyRoot, "build/Release/spawn-helper")
  ]) if (existsSync(helper)) chmodSync(helper, 0o755);
  bundleNode();
  bundleHelper();
  console.log(`运行时：Node ${process.version}（${platform}），直接依赖 ${packages.length} 个，共 ${count} 个包。`);
}

function buildApp() {
  const project = path.join(root, "native/mygo-desktop");
  const resources = path.join(project, "resources");
  mkdirSync(resources, { recursive: true });
  // 图标沿用现版，由 build:icons 生成。
  cpSync(path.join(root, "build/icon-master.png"), path.join(resources, "icon.png"));
  run("go", ["tool", "mygo", "build", "-sign", "-", "-skip-dmg", "-skip-notarize"], project);
  const built = readdirSync(path.join(output, "app"), { recursive: true }).find((file) => file.endsWith(`${appName}.app`));
  if (!built) throw new Error("没有找到构建出的 .app。");
  const target = path.join(output, `${appName}.app`);
  rmSync(target, { recursive: true, force: true, maxRetries: 3 });
  run("ditto", [path.join(output, "app", built), target]);
  // MyGo 的资源复制会展开 framework 中的符号链接，用 ditto 原样嵌入。
  run("ditto", [path.join(output, "electron"), path.join(target, "Contents/Resources/electron")]);
  run("codesign", ["--force", "--sign", "-", "--preserve-metadata=entitlements,flags", target]);
  run("codesign", ["--verify", "--deep", "--strict", target]);
  console.log(`\n${target}`);
}

await buildRuntime();
if (!process.argv.includes("--runtime-only")) buildApp();
