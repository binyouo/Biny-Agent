import { existsSync, readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { build } from "esbuild";

const root = process.cwd();
// 核心模块由低到高。低层不能在运行时依赖高层；已有的例外记在 boundary-exceptions.json，只减不增。
const coreLayers = ["permission", "tools", "llm", "session", "agent", "runtime"];
const exceptionsFile = "scripts/boundary-exceptions.json";
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));

function sourceFiles(directory) {
  if (!existsSync(path.join(root, directory))) return [];
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const filename = `${directory}/${entry.name}`;
    return entry.isDirectory() ? sourceFiles(filename) : /\.[jt]sx?$/.test(filename) && !filename.endsWith(".d.ts") ? [filename] : [];
  });
}

async function check(name, entryPoints, violation) {
  if (!entryPoints.length) return;
  const { metafile } = await build({
    absWorkingDir: root, entryPoints, bundle: true, write: false, metafile: true,
    outdir: ".project-boundary-check", platform: "node", format: "esm", packages: "external",
    loader: { ".css": "empty", ".svg": "empty", ".png": "empty", ".jpg": "empty", ".woff2": "empty" },
    logLevel: "silent",
    plugins: [{
      name: "project-boundaries",
      setup(builder) {
        builder.onLoad({ filter: /.*/ }, args => {
          if (args.suffix === "?raw") return { contents: readFileSync(args.path, "utf8"), loader: "text" };
        });
        builder.onResolve({ filter: /.*/ }, args => {
          if (args.kind === "entry-point") return;
          const target = args.path.startsWith(".") || path.isAbsolute(args.path)
            ? path.relative(root, path.resolve(args.resolveDir, args.path)).split(path.sep).join("/") : args.path;
          const reason = violation(target);
          if (reason) return { errors: [{ text: `${name}: ${reason}: ${target} (from ${path.relative(root, args.importer)})` }] };
        });
      }
    }]
  });
  console.log(`${name} boundary passed: ${entryPoints.length} source entries.`);
  return metafile;
}

function checkDirection(metafile) {
  const layer = file => coreLayers.indexOf(/^src\/([^/]+)\//.exec(file)?.[1]);
  const upward = new Set();
  for (const [from, { imports }] of Object.entries(metafile.inputs)) {
    if (layer(from) < 0) continue;
    for (const item of imports) if (!item.external && layer(item.path) > layer(from)) upward.add(`${from} -> ${item.path}`);
  }
  const allowed = new Set(existsSync(path.join(root, exceptionsFile)) ? JSON.parse(readFileSync(path.join(root, exceptionsFile), "utf8")) : []);
  const added = [...upward].filter(edge => !allowed.has(edge)).sort();
  const removed = [...allowed].filter(edge => !upward.has(edge)).sort();
  if (added.length) throw new Error(`core direction: a lower layer must not depend on a higher one (${coreLayers.join(" < ")}):\n${added.join("\n")}`);
  if (removed.length) throw new Error(`core direction: these exceptions no longer exist, delete them from ${exceptionsFile}:\n${removed.join("\n")}`);
  console.log(`core direction passed: ${upward.size} known exceptions.`);
}

try {
  if (process.argv.length > 2) throw new Error("Usage: node scripts/check-boundaries.mjs");
  // 沙盒页面和界面共用的展示逻辑都要能在浏览器里运行。
  const presentation = [...sourceFiles("src/desktop/pages"), ...sourceFiles("src/presentation")];
  const core = coreLayers.flatMap(directory => sourceFiles(`src/${directory}`));
  const tui = sourceFiles("src/tui/components");
  if (![presentation, core, tui].some(entries => entries.length)) throw new Error("No boundary source entries found under src/.");
  await check("presentation", presentation, target =>
    builtins.has(target) || target.startsWith("node:") || /^electron(?:\/|$)/.test(target) ? "platform access is forbidden" : undefined);
  const coreGraph = await check("core", core, target =>
    /^src\/(?:desktop|cli|tui)\//.test(target) ? "client runtime dependency is forbidden" : undefined);
  if (coreGraph) checkDirection(coreGraph);
  await check("tui", tui, target =>
    /^(?:node:)?(?:fs(?:\/.*)?|child_process|worker_threads|cluster|net|http|https|http2|tls|dgram|dns(?:\/.*)?)$/.test(target)
      || /^electron(?:\/|$)/.test(target)
      || /^src\/(?:tools\/|agent\/AgentSession\.|runtime\/(?:InteractiveAgentRuntime|CommandRuntime|RuntimeHost)\.|session\/(?:store|recorder|cleanup|searchIndex)\.)/.test(target)
      ? "execution or persistence access is forbidden" : undefined);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
