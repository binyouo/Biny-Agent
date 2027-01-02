import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("..", import.meta.url));

export function fingerprint(root, files, metadataOnly = false, excluded = []) {
  const hash = createHash("sha256");
  const visited = new Set();
  const visit = file => {
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (excluded.some(prefix => relative === prefix || relative.startsWith(`${prefix}/`))) return;
    let stat;
    try { stat = lstatSync(file, { bigint: true }); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      hash.update(`${relative}:missing\0`);
      return;
    }
    hash.update(`${relative}:${stat.mode}\0`);
    if (stat.isSymbolicLink()) {
      hash.update(readlinkSync(file));
      if (existsSync(file)) visit(realpathSync(file));
    } else if (stat.isDirectory()) {
      if (visited.has(file)) return;
      visited.add(file);
      for (const entry of readdirSync(file).sort()) visit(path.join(file, entry));
    } else if (stat.isFile()) {
      hash.update(metadataOnly ? `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : readFileSync(file));
    }
    hash.update("\0");
  };
  for (const file of files) visit(path.resolve(root, file));
  return hash.digest("hex");
}

export async function cachedBuild({ root, target, inputs, outputs, toolchain, build, force = false }) {
  const stamp = path.join(root, "node_modules/.cache/biny/build", `${target}.json`);
  const source = () => fingerprint(root, inputs);
  const dependencies = () => fingerprint(root, ["node_modules"], true, ["node_modules/.cache"]);
  const before = source();
  const installed = dependencies();
  const key = createHash("sha256").update(JSON.stringify([before, installed, toolchain])).digest("hex");
  let previous;
  try { previous = JSON.parse(readFileSync(stamp, "utf8")); }
  catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
  if (!force && previous?.key === key && outputs.every(file => existsSync(path.join(root, file)))
    && previous.output === fingerprint(root, outputs)) {
    console.log(`${target} build is up to date.`);
    return false;
  }
  rmSync(stamp, { force: true });
  await build();
  if (!outputs.every(file => existsSync(path.join(root, file)))) throw new Error(`${target} build omitted an output`);
  if (source() === before && dependencies() === installed) {
    mkdirSync(path.dirname(stamp), { recursive: true });
    writeFileSync(stamp, JSON.stringify({ key, output: fingerprint(root, outputs) }));
  }
  return true;
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: repository, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
}

/** 端到端测试和命令行开发用的 Desktop 后台服务，不含界面，也不编译 macOS 辅助程序。 */
async function buildDesktopMain() {
  const { build } = await import("esbuild");
  rmSync(path.join(repository, "out/main"), { recursive: true, force: true });
  await build({
    absWorkingDir: repository,
    entryPoints: {
      index: "src/desktop/electron/main/index.ts",
      searchIndexWorker: "src/session/searchIndexWorker.ts",
      toolOptimizationWorker: "src/session/toolOptimizationWorker.ts"
    },
    outdir: "out/main", chunkNames: "chunks/[name]-[hash]", bundle: true, splitting: true,
    platform: "node", format: "esm", target: "node22", packages: "external", logLevel: "warning"
  });
}

async function main() {
  const target = process.argv[2];
  if (!["cli", "desktop-main"].includes(target)) throw new Error("Use build-project.mjs cli|desktop-main [--force]");
  const script = (name, ...args) => run(process.execPath, [`scripts/${name}`, ...args]);
  const inputs = ["src", "scripts", "config", "native", "build", "patches", "vendor", "package.json", "pnpm-lock.yaml",
    "pnpm-workspace.yaml", "tsconfig.json", "THIRD_PARTY_NOTICES.txt", ...readdirSync(repository).filter(file => file.startsWith(".env"))];
  const outputs = target === "desktop-main" ? ["out/main"] : ["dist"];
  if (target === "cli" && process.platform === "darwin") outputs.push("out/native/calendar-reader");
  const toolchain = [process.version, process.platform, process.arch,
    Object.entries(process.env).filter(([key]) => /^(?:NODE_|VITE_|ELECTRON_|SDKROOT$|DEVELOPER_DIR$|MACOSX_DEPLOYMENT_TARGET$)/u.test(key)).sort(),
    process.platform === "darwin" ? execFileSync("xcrun", ["swiftc", "--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) : ""];
  if (target !== "cli") script("prepare-electron-background.mjs");
  const build = async () => {
    if (target === "desktop-main") {
      await buildDesktopMain();
      script("copy-bundled-skills.mjs", "out/main/bundled-skills");
      script("copy-browser-extension.mjs", "out/main/browser-extension");
    } else {
      script("clean-dist.mjs");
      run(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"]);
      script("build-calendar-sidecar.mjs");
      script("copy-bundled-skills.mjs", "dist/bundled-skills");
      script("copy-browser-extension.mjs", "dist/browser-extension");
    }
  };
  if (process.env.CI === "true") await build();
  else await cachedBuild({ root: repository, target, inputs, outputs, toolchain, force: process.argv.includes("--force"), build });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
