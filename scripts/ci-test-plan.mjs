import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repository = fileURLToPath(new URL("../", import.meta.url));
const sourcePath = /^src\/.*\.[cm]?[jt]sx?$/u;
const testPath = /^tests\/[^/]+\.test\.ts$/u;
const goContractTest = "go-contract.test.ts";
const documentation = /^(?:README(?:\.[\w-]+)?\.md|CONTRIBUTING\.md|docs\/.*\.md)$/u;

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function changedFilesBetween(root, base, head = "HEAD") {
  return git(root, "diff", "--no-renames", "--name-only", "-z", base, head).split("\0").filter(Boolean);
}

export function documentationOnly(root, eventName, event) {
  if (!["push", "pull_request"].includes(eventName)) return false;
  try {
    const head = git(root, "rev-parse", "HEAD");
    let base;
    if (eventName === "pull_request") {
      base = git(root, "rev-parse", "HEAD^1");
      if (base !== event.pull_request.base.sha || git(root, "rev-parse", "HEAD^2") !== event.pull_request.head.sha) return false;
    } else {
      if (head !== event.after || !/^[a-f0-9]{40}$/u.test(event.before) || /^0+$/u.test(event.before)) return false;
      base = event.before;
      git(root, "merge-base", "--is-ancestor", base, head);
    }
    const changed = changedFilesBetween(root, base, head);
    return changed.length > 0 && changed.every(file => documentation.test(file));
  } catch { return false; }
}

export function successfulAncestor(root, runs, head, branch, currentRunId) {
  for (const run of runs) {
    if (run.conclusion !== "success" || run.head_branch !== branch || String(run.id) === String(currentRunId)
      || !["push", "schedule", "workflow_dispatch"].includes(run.event) || !/^[a-f0-9]{40}$/u.test(run.head_sha)) continue;
    try {
      git(root, "merge-base", "--is-ancestor", run.head_sha, head);
      if (run.event === "push") {
        const parent = git(root, "rev-list", "--parents", "-n", "1", run.head_sha).split(" ")[1];
        if (parent) {
          const changed = changedFilesBetween(root, parent, run.head_sha);
          if (changed.length && changed.every(file => documentation.test(file))) continue;
        }
      }
      return { sha: run.head_sha, runId: run.id };
    } catch {}
  }
  return undefined;
}

// 没分到 Mac 而由重试顶上的任务会让整次运行显示失败，是否验证通过以 Validate 为准。
// 测试耗时只看测试分片，其他任务失败不影响。
export function judgeRun(run, jobs) {
  const tests = jobs.filter(job => /^Tests \(/u.test(job.name));
  return {
    ...run,
    conclusion: run.conclusion === "failure" && jobs.some(job => job.name === "Validate" && job.conclusion === "success") ? "success" : run.conclusion,
    timed: tests.length > 1 && tests.every(job => job.conclusion === "success")
  };
}

async function fetchMainRuns(env, branch) {
  const request = async query => {
    const response = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/${query}`, {
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`Actions API returned ${response.status}`);
    return response.json();
  };
  const body = await request(`workflows/ci.yml/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=100`);
  if (!Array.isArray(body.workflow_runs)) throw new Error("Actions API omitted workflow_runs");
  // 只细看最近几次，更早的失败运行照旧不作基线。读不到任务列表时也按原来的结论处理。
  return Promise.all(body.workflow_runs.map(async (run, index) => {
    if (index >= 10 || run.event === "pull_request") return run;
    try { return judgeRun(run, (await request(`runs/${run.id}/jobs?per_page=100`)).jobs); }
    catch { return run; }
  }));
}

export async function resolveComparison(root, eventName, event, env = process.env, fetchRuns = branch => fetchMainRuns(env, branch)) {
  const head = git(root, "rev-parse", "HEAD");
  const full = ["schedule", "workflow_dispatch"].includes(eventName);
  let branch = env.GITHUB_REF_NAME;
  let ancestorHead = head;
  let prBase;
  if (eventName === "pull_request") {
    const pr = event.pull_request;
    const number = event.number;
    const sha = /^[a-f0-9]{40}$/u;
    const parents = git(root, "show", "-s", "--format=%P", "HEAD").split(" ").filter(Boolean);
    if (!Number.isSafeInteger(number) || number <= 0
      || env.GITHUB_REF !== `refs/pull/${number}/merge`
      || !sha.test(env.GITHUB_SHA ?? "") || head !== env.GITHUB_SHA
      || !sha.test(pr?.head?.sha ?? "") || !sha.test(pr?.base?.sha ?? "")
      || parents.length !== 2 || parents[1] !== pr.head.sha) {
      throw new Error("Checkout is not the requested PR merge result");
    }
    ancestorHead = parents[0];
    try {
      git(root, "merge-base", "--is-ancestor", pr.base.sha, ancestorHead);
    } catch {
      throw new Error("Checkout is not the requested PR merge result");
    }
    prBase = ancestorHead;
    branch = event.pull_request.base.ref;
  } else if (eventName !== "push" && !full) {
    return { head, reason: "unknown event" };
  }
  try {
    const runs = await fetchRuns(branch);
    const baseline = successfulAncestor(root, runs.filter(run => full || run.head_sha !== head), ancestorHead, branch, env.GITHUB_RUN_ID);
    // 测试耗时取最近一次测试全部通过的运行，不要求其他任务也通过。
    const timed = runs.find(run => run.timed && run.head_branch === branch && run.event !== "pull_request" && String(run.id) !== String(env.GITHUB_RUN_ID));
    const runId = timed?.id ?? baseline?.runId;
    if (prBase) return { head, base: prBase, runId, reason: "PR changes against the current base in the merge result" };
    return baseline ? { head, base: baseline.sha, runId, full,
      reason: full ? "scheduled or manual full validation" : undefined }
      : { head, reason: "no successful ancestor available" };
  } catch (error) {
    if (prBase) return { head, base: prBase, reason: `PR changes against the current base; timing history unavailable: ${error.message}` };
    return { head, reason: `successful baseline unavailable: ${error.message}` };
  }
}

function walk(root, directory) {
  const files = [];
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...walk(root, file));
    else if (/\.[cm]?[jt]sx?$/u.test(file)) files.push(file);
  }
  return files;
}

async function dependencyGraph(root) {
  const ts = (await import("typescript")).default;
  const files = [...walk(root, "src"), ...walk(root, "tests")];
  const testFiles = new Set(files.filter(file => testPath.test(file)));
  const canonicalRoot = realpathSync(root);
  const dependents = new Map();
  const opaque = new Set();
  const unresolved = [];
  const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true, resolveJsonModule: true };
  const cache = ts.createModuleResolutionCache(root, file => file, options);
  for (const file of files) {
    const absolute = path.join(root, file);
    const source = ts.createSourceFile(absolute, readFileSync(absolute, "utf8"), ts.ScriptTarget.Latest, true);
    if (source.parseDiagnostics.length) throw new Error(`Cannot parse ${file}`);
    const readers = new Set();
    const filesystemNamespaces = new Set();
    const requireFactories = new Set();
    const requires = new Set();
    const externalFileReads = file === "tests/helpers/memoryOwnerCleanup.ts";
    const addEdge = dependency => {
      if (!dependents.has(dependency)) dependents.set(dependency, new Set());
      dependents.get(dependency).add(file);
    };
    const addBuiltin = (specifier, node) => {
      const bindings = node?.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings) && !node.importClause.name && /^(?:node:)?fs\/promises$/u.test(specifier)) {
        filesystemNamespaces.add(bindings.name.text);
        return;
      }
      if (!bindings || !ts.isNamedImports(bindings) || node.importClause.name) { opaque.add(file); return; }
      for (const binding of bindings.elements) {
        if (binding.isTypeOnly || node.importClause.isTypeOnly) continue;
        const imported = binding.propertyName?.text ?? binding.name.text;
        if (/^(?:node:)?module$/u.test(specifier)) {
          if (imported === "createRequire") requireFactories.add(binding.name.text);
          else opaque.add(file);
        } else if (imported === "promises" && /^(?:node:)?fs$/u.test(specifier)) {
          filesystemNamespaces.add(binding.name.text);
        } else if (/^(?:readFile|exists|stat|lstat|access|readdir|opendir|realpath)(?:Sync)?$/u.test(imported)) {
          readers.add(binding.name.text);
        } else if (!/^(?:mkdtemp|mkdir|rm|rmdir|unlink|writeFile|appendFile)(?:Sync)?$/u.test(imported)) {
          opaque.add(file);
        }
      }
    };
    const addImport = (specifier, node) => {
      if (specifier === "vite" || (file.startsWith("tests/") && /^(?:node:)?(?:child_process|vm)$/u.test(specifier))) opaque.add(file);
      if (/^(?:node:)?module$/u.test(specifier)
        || (file.startsWith("tests/") && /^(?:node:)?fs(?:\/promises)?$/u.test(specifier))) addBuiltin(specifier, node);
      if (path.isAbsolute(specifier) || /^(?:file:|[A-Za-z]:[\\/])/u.test(specifier)) { opaque.add(file); return; }
      if (!specifier.startsWith(".")) return;
      const modulePath = specifier.split("?")[0];
      const resolved = ts.resolveModuleName(modulePath, absolute, options, ts.sys, cache).resolvedModule;
      const assetPath = path.resolve(path.dirname(absolute), modulePath);
      const resolvedFile = resolved?.resolvedFileName ?? (existsSync(assetPath) ? assetPath : undefined);
      if (!resolvedFile) {
        if (file.endsWith("-e2e.test.ts")) opaque.add(file);
        else unresolved.push(`${file}: ${specifier}`);
        return;
      }
      const dependency = path.relative(root, resolvedFile).split(path.sep).join("/");
      addEdge(dependency);
    };
    const factoryCall = node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && requireFactories.has(node.expression.text);
    const requireExpression = node => ts.isIdentifier(node) ? node.text === "require" || requires.has(node.text) : factoryCall(node);
    const readInput = argument => {
      let input;
      if (argument && ts.isStringLiteralLike(argument)) input = path.resolve(root, argument.text);
      else if (argument && ts.isNewExpression(argument) && ts.isIdentifier(argument.expression) && argument.expression.text === "URL"
        && argument.arguments?.length === 2 && ts.isStringLiteralLike(argument.arguments[0])
        && argument.arguments[1].getText(source) === "import.meta.url") {
        try { input = fileURLToPath(new URL(argument.arguments[0].text, pathToFileURL(absolute))); }
        catch {}
      }
      if (!input || !existsSync(input)) {
        if (!externalFileReads) opaque.add(file);
        return;
      }
      const relative = path.relative(root, input).split(path.sep).join("/");
      let target;
      try { target = path.relative(canonicalRoot, realpathSync(input)).split(path.sep).join("/"); }
      catch { opaque.add(file); return; }
      if ([relative, target].some(value => value.startsWith("../") || path.isAbsolute(value))) { opaque.add(file); return; }
      for (const inputPath of new Set([relative, target])) {
        addEdge(inputPath);
        for (const candidate of files) if (!inputPath || candidate.startsWith(`${inputPath}/`)) addEdge(candidate);
      }
    };
    for (const node of source.statements) {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        if (node.importClause?.isTypeOnly) continue;
        addImport(node.moduleSpecifier.text, node);
      } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)
        && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) {
        addImport(node.moduleReference.expression.text);
      }
    }
    let expandsTestNames = false;
    const collectRequires = node => {
      if ((ts.isTemplateExpression(node) && node.templateSpans.some(span => span.literal.text.endsWith(".test.ts")))
        || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
          && ts.isStringLiteralLike(node.right) && node.right.text.endsWith(".test.ts"))) expandsTestNames = true;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && factoryCall(node.initializer)) requires.add(node.name.text);
      ts.forEachChild(node, collectRequires);
    };
    collectRequires(source);
    const visit = node => {
      if (file.startsWith("tests/") && ts.isStringLiteralLike(node)) {
        const candidates = [node.text, `tests/${node.text}`, path.posix.join(path.posix.dirname(file), node.text)];
        if (expandsTestNames) candidates.push(`tests/${node.text}.test.ts`);
        for (const candidate of candidates) {
          if (!testFiles.has(candidate) || candidate === file) continue;
          if (!dependents.has(candidate)) dependents.set(candidate, new Set());
          dependents.get(candidate).add(file);
        }
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        if (!node.isTypeOnly) addImport(node.moduleSpecifier.text);
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || requireExpression(node.expression)
        || (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "resolve" && requireExpression(node.expression.expression)))) {
        const argument = node.arguments[0];
        if (ts.isPropertyAccessExpression(node.expression) && node.arguments.length !== 1) opaque.add(file);
        if (argument && ts.isStringLiteralLike(argument)) addImport(argument.text);
        else if (!(file === "src/extensions/plugins.ts" && node.expression.kind === ts.SyntaxKind.ImportKeyword
          && argument?.getText(source) === "pathToFileURL(filePath).href")) opaque.add(file);
      } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && readers.has(node.expression.text)) {
        readInput(node.arguments[0]);
      } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression) && filesystemNamespaces.has(node.expression.expression.text)) {
        const method = node.expression.name.text;
        if (/^(?:readFile|exists|stat|lstat|access|readdir|opendir|realpath)(?:Sync)?$/u.test(method)) readInput(node.arguments[0]);
        else if (!/^(?:mkdtemp|mkdir|rm|rmdir|unlink|writeFile|appendFile)(?:Sync)?$/u.test(method)) opaque.add(file);
      } else if (factoryCall(node)) {
        if (node.arguments.length !== 1 || node.arguments[0].getText(source) !== "import.meta.url") opaque.add(file);
        const parent = node.parent;
        if (!((ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && parent.initializer === node)
          || (ts.isCallExpression(parent) && parent.expression === node)
          || (ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === "resolve"
            && ts.isCallExpression(parent.parent) && parent.parent.expression === parent))) opaque.add(file);
      } else if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && ts.isIdentifier(node.expression)
        && ["eval", "Function"].includes(node.expression.text)) {
        opaque.add(file);
      }
      if (ts.isCallExpression(node) && node.expression.getText(source) === "process.chdir") opaque.add(file);
      if (ts.isIdentifier(node) && filesystemNamespaces.has(node.text)) {
        const parent = node.parent;
        const declaration = (ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent)) && parent.name === node;
        const directCall = ts.isPropertyAccessExpression(parent) && parent.expression === node
          && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
        if (!declaration && !directCall && !ts.isTypeQueryNode(parent)) opaque.add(file);
      }
      if (ts.isIdentifier(node) && (readers.has(node.text) || requireFactories.has(node.text) || requires.has(node.text))) {
        const parent = node.parent;
        const declaration = (ts.isImportSpecifier(parent) || ts.isVariableDeclaration(parent)) && parent.name === node;
        const invocation = ts.isCallExpression(parent) && parent.expression === node;
        const resolve = requires.has(node.text) && ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === "resolve"
          && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
        const propertyName = (ts.isPropertyAccessExpression(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyAssignment(parent)) && parent.name === node;
        if (!declaration && !invocation && !resolve && !propertyName && !ts.isImportSpecifier(parent) && !ts.isTypeQueryNode(parent)
          && !(externalFileReads && readers.has(node.text))) opaque.add(file);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { dependents, opaque, unresolved };
}

function closure(seeds, dependents) {
  const selected = new Set(seeds);
  for (const file of selected) for (const dependent of dependents.get(file) ?? []) selected.add(dependent);
  return selected;
}

export async function createPlan(root, changedFiles, { full = false } = {}) {
  const tests = readdirSync(path.join(root, "tests")).filter(file => file.endsWith(".test.ts")).sort();
  const all = reason => ({ full: true, reasons: [reason], standard: tests.filter(file => !file.endsWith("-e2e.test.ts")),
    e2e: tests.filter(file => file.endsWith("-e2e.test.ts")), build: true, renderer: true, mygo: true, go: true, windows: true, windowsPackage: true });
  if (full) return all("explicit full validation");
  const changed = [...new Set(changedFiles)];
  for (const file of changed) {
    if (documentation.test(file)) continue;
    if ((!sourcePath.test(file) && !testPath.test(file)) || !existsSync(path.join(root, file))) return all(`unknown, shared, or removed input: ${file}`);
  }
  const code = changed.filter(file => !documentation.test(file));
  if (!code.length) return { full: false, reasons: ["documentation only or unchanged tree"], standard: [], e2e: [], build: false, renderer: false, mygo: false, go: false, windows: false, windowsPackage: false };
  const graph = await dependencyGraph(root);
  if (graph.unresolved.length) return all(`unresolved dependencies: ${graph.unresolved.slice(0, 5).join("; ")}`);
  const affected = closure(code, graph.dependents);
  const sources = code.filter(file => sourcePath.test(file));
  for (const file of sources) {
    if (![...closure([file], graph.dependents)].some(candidate => testPath.test(candidate))) return all(`no test dependency proves coverage of ${file}`);
  }
  if (sources.length) for (const file of closure(graph.opaque, graph.dependents)) affected.add(file);
  const selected = tests.filter(file => affected.has(`tests/${file}`));
  return {
    full: false,
    reasons: [...code.map(file => `changed: ${file}`), ...(sources.length ? ["include opaque file/process/dynamic consumers and all runtime E2E"] : [])],
    standard: selected.filter(file => !file.endsWith("-e2e.test.ts")),
    e2e: (sources.length ? tests : selected).filter(file => file.endsWith("-e2e.test.ts")),
    build: sources.length > 0, renderer: affected.has("tests/fixtures/memory-disclosure/main.tsx"),
    mygo: [...affected].some(file => file.startsWith("src/desktop/") || file.startsWith("tests/mygo-bridge-")),
    // 契约测试在 go 任务里对着真实二进制运行，它选中时该任务也要运行。
    go: selected.includes(goContractTest),
    windows: sources.length > 0 || selected.some(file => /^(?:windows|runtime-host-(?:lock|connection-options|lifecycle)|desktop-host-startup-e2e)/u.test(file)),
    windowsPackage: false
  };
}

// MyGo macOS 任务里每条 lane 的步骤 id，按运行顺序排列。公共的准备步骤登记在用到它的每条 lane 里，它失败时这些 lane 都失败。
export const macLaneSteps = {
  mygo: ["checkout", "setup", "parity_protocol", "parity_vet", "parity_timeline", "parity_code_mode", "parity_build", "parity_pages", "parity_upload"],
  mygo_compare: ["checkout", "setup", "mygo_build", "compare_chat", "compare_upload"],
  mygo_replay: ["checkout", "setup", "mygo_build", "replay_sessions", "replay_panels", "replay_upload"],
  mygo_native: ["checkout", "setup", "native_race", "native_rest"]
};
const macLanes = Object.keys(macLaneSteps);
const macLaneNames = { mygo: "Desktop parity", mygo_compare: "Rendering comparison", mygo_replay: "Packaged replay", mygo_native: "Native UI" };

// 一条 lane 的每个步骤都成功才算通过，没有运行的步骤不算通过。结论里带上出问题的步骤 id。
export function macLaneOutcomes(steps) {
  return Object.fromEntries(macLanes.map(lane => {
    const ids = macLaneSteps[lane];
    for (const outcome of ["failure", "cancelled"]) {
      const found = ids.filter(id => steps[id]?.outcome === outcome);
      if (found.length) return [lane, `${outcome} (${found.join(", ")})`];
    }
    const missing = ids.filter(id => steps[id]?.outcome !== "success");
    return [lane, missing.length ? `not run (${missing.join(", ")})` : "success"];
  }));
}

// 分不到 Mac 的任务结果是 abandoned，由唯一的一次重试代替；真实失败、超时和取消不能靠重试通过。
function macJob(needs) {
  const first = needs.mygo_macos;
  const retry = needs.mygo_macos_retry;
  if (retry?.result === "skipped") return first;
  return first?.result === "abandoned" ? retry : { result: "inconsistent retries" };
}

// 任务跑完后按各 lane 报告的结论判断。任务失败却没有哪条 lane 报告问题，或者超时、取消、没分到机器时，四条 lane 都按任务的结果算。
export function macLaneResult(lane, needs) {
  const job = macJob(needs);
  const result = job?.result ?? "missing";
  const reported = name => job.outputs?.[name];
  if (result === "success") return reported(lane) || "missing";
  if (result === "failure" && macLanes.some(name => reported(name) && reported(name) !== "success")) return reported(lane) || "failure";
  return result;
}

export function checkResults(plan, needs) {
  const required = { plan: true, static: plan.documentationOnly !== true, test: plan.standard.length > 0, e2e: plan.e2e.length > 0,
    build: plan.build, renderer: plan.renderer, go: plan.go === true, windows: plan.windows, windows_desktop: plan.windows,
    ...Object.fromEntries(["mygo", "mygo_compare", "mygo_replay", "mygo_native", "mygo_race", "mygo_windows", "mygo_windows_runtime"].map(lane => [lane, plan.mygo])) };
  // 一次列出所有未通过的 lane，Mac 的几条 lane 同时失败时不用逐个重跑才看全。
  const failures = [];
  for (const [lane, selected] of Object.entries(required)) {
    const expected = selected ? "success" : "skipped";
    const received = macLanes.includes(lane) ? macLaneResult(lane, needs) : needs[lane]?.result;
    if (received !== expected) failures.push(`${lane}: expected ${expected}, received ${received ?? "missing"}`);
  }
  if (failures.length) throw new Error(failures.join("\n"));
}

function readTimings(directory) {
  const timings = {};
  if (!existsSync(directory)) return timings;
  const previousPlan = path.join(directory, "ci-plan/plan.json");
  if (existsSync(previousPlan)) {
    try {
      const previous = JSON.parse(readFileSync(previousPlan, "utf8")).timings;
      for (const [file, duration] of Object.entries(previous ?? {})) {
        if (testPath.test(`tests/${file}`) && Number.isFinite(duration) && duration > 0) timings[file] = duration;
      }
    } catch (error) { console.error(`Ignoring unusable previous timings: ${error.message}`); }
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^test-timings-[1-9]\d*$/u.test(entry.name)) continue;
    const file = path.join(directory, entry.name, "test-timings.json");
    if (!existsSync(file)) continue;
    try {
      for (const result of JSON.parse(readFileSync(file, "utf8")).results) {
        if (testPath.test(`tests/${result.file}`) && result.exitCode === 0 && Number.isFinite(result.durationMs) && result.durationMs > 0) timings[result.file] = result.durationMs;
      }
    } catch (error) { console.error(`Ignoring unusable timing report ${file}: ${error.message}`); }
  }
  return timings;
}

async function main() {
  const { parseArgs } = await import("node:util");
  const { values } = parseArgs({ options: { base: { type: "string" },
    full: { type: "boolean" }, ci: { type: "boolean" }, output: { type: "string", default: ".ci/plan.json" },
    "probe-docs": { type: "boolean" }, "check-results": { type: "boolean" }, "mac-lanes": { type: "boolean" } } });
  if (values["mac-lanes"]) {
    const outcomes = Object.entries(macLaneOutcomes(JSON.parse(process.env.STEPS_JSON)));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outcomes.map(([lane, outcome]) => `${lane}=${outcome}\n`).join(""));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `| MyGo macOS lane | Result |\n| --- | --- |\n${outcomes.map(([lane, outcome]) => `| ${macLaneNames[lane]} | ${outcome} |\n`).join("")}`);
    for (const [lane, outcome] of outcomes) {
      console.log(outcome === "success" ? `${macLaneNames[lane]}: success` : `::error title=MyGo macOS: ${macLaneNames[lane]}::${outcome}`);
    }
    // 步骤因条件写错而没有运行时任务本身不会失败，在这里让它失败。
    if (outcomes.some(([, outcome]) => outcome !== "success")) process.exitCode = 1;
    return;
  }
  if (values["check-results"]) {
    checkResults(JSON.parse(readFileSync(values.output, "utf8")), JSON.parse(process.env.NEEDS_JSON));
    console.log("All selected validation lanes passed; unselected lanes were skipped.");
    return;
  }
  const event = (values.ci || values["probe-docs"]) ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : undefined;
  const docsOnly = !values.full && event && documentationOnly(repository, process.env.GITHUB_EVENT_NAME, event);
  if (values["probe-docs"]) {
    appendFileSync(process.env.GITHUB_OUTPUT, `docs_only=${Boolean(docsOnly)}\n`);
    return;
  }
  if (!values.ci && !values.full && !values.base) throw new Error("Use --base <commit>, --full, or --ci");
  const comparison = docsOnly ? { base: git(repository, "rev-parse", "HEAD"), head: git(repository, "rev-parse", "HEAD"), reason: "documentation-only event" } : values.ci
    ? await resolveComparison(repository, process.env.GITHUB_EVENT_NAME, event)
    : { base: values.base, head: git(repository, "rev-parse", "HEAD") };
  if (comparison.base) git(repository, "merge-base", "--is-ancestor", comparison.base, comparison.head);
  const plan = await createPlan(repository, comparison.base ? changedFilesBetween(repository, comparison.base, comparison.head) : [], { full: values.full || comparison.full || !comparison.base });
  if (docsOnly) plan.documentationOnly = true;
  if (comparison.reason) plan.reasons.unshift(comparison.reason);
  let timings = {};
  if (values.ci && comparison.runId) {
    try {
      execFileSync("gh", ["run", "download", String(comparison.runId), "--repo", process.env.GITHUB_REPOSITORY,
        "--pattern", "test-timings-*", "--pattern", "ci-plan", "--dir", ".ci/history"], { cwd: repository, stdio: "pipe", timeout: 60_000 });
      timings = readTimings(path.join(repository, ".ci/history"));
    } catch { console.error("No usable timing artifact; using deterministic equal-count shards."); }
  }
  const output = { ...plan, base: comparison.base ?? null, head: comparison.head, timings };
  mkdirSync(path.dirname(values.output), { recursive: true });
  writeFileSync(values.output, JSON.stringify(output, null, 2) + "\n");
  console.log(JSON.stringify({ ...output, standard: output.standard.length, e2e: output.e2e.length, timings: Object.keys(timings).length }, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    const lanes = { static: !docsOnly, standard: plan.standard.length > 0, e2e: plan.e2e.length > 0, build: plan.build, renderer: plan.renderer, mygo: plan.mygo, go: plan.go, windows: plan.windows };
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(lanes).map(([key, value]) => `${key}=${value}\n`).join(""));
    // 每片同时运行 4 个文件，分片少一些，给同时进行的其他 PR 留出 runner。
    const maxShards = plan.standard.length >= 1000 ? 8 : plan.standard.length >= 400 ? 4 : 2;
    const shards = Array.from({ length: Math.max(1, Math.min(maxShards, plan.standard.length)) }, (_, index) => index + 1);
    appendFileSync(process.env.GITHUB_OUTPUT, `shards=${JSON.stringify(shards)}\n`);
    appendFileSync(process.env.GITHUB_OUTPUT, `windows_package=${plan.windowsPackage}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
