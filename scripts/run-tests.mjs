import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
let mode;
let prefix;
let shard;
let reportPath;
let planPath;
let list = false;
let concurrency;
for (const arg of process.argv.slice(2)) {
  if (arg === "--standard" || arg === "--e2e") {
    if (mode) throw new Error("Choose either --standard or --e2e once.");
    mode = arg;
  } else if (arg.startsWith("--shard=")) {
    const match = /^--shard=([1-9]\d*)\/([1-9]\d*)$/u.exec(arg);
    if (shard || !match) throw new Error("Use one --shard=index/total with 1 <= index <= total.");
    const index = Number(match[1]);
    const total = Number(match[2]);
    if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index > total) {
      throw new Error("Use one --shard=index/total with 1 <= index <= total.");
    }
    shard = { index, total };
  } else if (arg.startsWith("--plan=")) {
    if (planPath || !arg.slice(7)) throw new Error("Use one --plan=path with a nonempty path.");
    planPath = path.resolve(arg.slice(7));
  } else if (arg.startsWith("--report=")) {
    if (reportPath || !arg.slice(9)) throw new Error("Use one --report=path with a nonempty path.");
    reportPath = path.resolve(arg.slice(9));
  } else if (arg.startsWith("--concurrency=")) {
    const value = Number(/^--concurrency=([1-9]\d?)$/u.exec(arg)?.[1]);
    if (concurrency || !value) throw new Error("Use one --concurrency=count between 1 and 99.");
    concurrency = value;
  } else if (arg === "--list") {
    list = true;
  } else if (arg.startsWith("--")) {
    throw new Error(`Unknown test runner option: ${arg}`);
  } else {
    if (prefix !== undefined) throw new Error("Only one test file prefix is supported.");
    prefix = arg;
  }
}
let allSuites = (await readdir(path.join(root, "tests")))
  .filter((name) => name.endsWith(".test.ts") && name.startsWith(prefix ?? ""))
  .filter((name) => mode !== "--standard" || !name.endsWith("-e2e.test.ts"))
  .filter((name) => mode !== "--e2e" || name.endsWith("-e2e.test.ts"))
  .sort();
if (!allSuites.length) throw new Error(`No test files match ${[mode, prefix].filter(Boolean).join(" ") || "the request"}.`);
let timings = {};
if (planPath) {
  if (!mode || prefix !== undefined) throw new Error("A plan requires --standard or --e2e, without a prefix.");
  const plan = JSON.parse(await readFile(planPath, "utf8"));
  if (plan.head && plan.head !== execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim()) {
    throw new Error("Test plan belongs to a different checkout commit.");
  }
  const selected = plan[mode === "--standard" ? "standard" : "e2e"];
  if (!Array.isArray(selected) || new Set(selected).size !== selected.length
    || selected.some(file => !allSuites.includes(file))) throw new Error("Plan contains missing, duplicate, or wrong-lane tests.");
  allSuites = [...selected].sort();
  timings = plan.timings ?? {};
}
let suites = allSuites;
if (shard) {
  const known = allSuites.map(file => timings[file]).filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (!known.length) {
    suites = allSuites.filter((_suite, index) => index % shard.total === shard.index - 1);
  } else {
    const typical = known[Math.floor(known.length / 2)];
    const weight = file => Number.isFinite(timings[file]) && timings[file] > 0 ? timings[file] : typical;
    const groups = Array.from({ length: Math.min(shard.total, allSuites.length) }, () => ({ files: [], duration: 0 }));
    for (const file of [...allSuites].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b, "en"))) {
      const group = groups.reduce((best, candidate) => candidate.duration < best.duration ? candidate : best);
      group.files.push(file);
      group.duration += weight(file);
    }
    suites = groups[shard.index - 1]?.files ?? [];
  }
}
// 这些文件核对真实时间：ripgrep 要在产品的 10 秒超时内算完，Code Mode 按 100 毫秒级的期限计时，并要求在 3 秒内返回。并行时留到最后单独运行，核对的内容不变。
const EXCLUSIVE = new Set(["code-mode.test.ts", "code-mode-timing.test.ts", "grep-literal-columns.test.ts"]);
const CREDENTIAL_ENV = /(?:^|_)(?:API_)?(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/iu;
function testEnv(agentDir) {
  const env = { ...process.env, BINY_AGENT_DIR: agentDir };
  for (const name of Object.keys(env)) if (CREDENTIAL_ENV.test(name)) delete env[name];
  return env;
}

if (list) {
  console.log(JSON.stringify(suites));
} else {
  const results = [];
  const parallel = (concurrency ?? 1) > 1;
  const alone = ([, suite]) => parallel && EXCLUSIVE.has(suite);
  const pending = [...suites.entries()].filter(entry => !alone(entry));
  const exclusive = [...suites.entries()].filter(alone);
  let stopped = false;
  // 并行时先收集每个文件的输出，结束后整段打印，避免不同文件的日志交错。
  const runProcess = (args, env, output) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), ...args], {
      cwd: root, env, stdio: parallel ? ["ignore", "pipe", "pipe"] : "inherit"
    });
    child.stdout?.on("data", chunk => output.push(chunk));
    child.stderr?.on("data", chunk => output.push(chunk));
    child.once("error", reject);
    // 测试可能留下仍持有输出管道的后台进程，因此等 exit 而不是 close，再留出时间读完已写入的内容。
    child.once("exit", (code, signal) => {
      const finish = () => { child.stdout?.destroy(); child.stderr?.destroy(); resolve(code ?? (signal ? 1 : 0)); };
      if (!parallel) return finish();
      const timer = setTimeout(finish, 1_000);
      child.once("close", () => { clearTimeout(timer); finish(); });
    });
  });
  const cleanOwners = async (agentDir, output) => {
    const code = await runProcess([path.join(root, "tests/helpers/memoryOwnerCleanup.ts"), agentDir],
      { ...process.env, BINY_AGENT_DIR: agentDir }, output);
    if (code !== 0) throw new Error("Test memory owner cleanup failed.");
  };
  const runSuite = async (index, suite) => {
    const agentDir = await mkdtemp(path.join(os.tmpdir(), "biny-test-suite-"));
    const title = `[${index + 1}/${suites.length}] ${suite}`;
    const output = [];
    if (!parallel) console.log(title);
    const started = performance.now();
    let testMs = 0;
    let code = 1;
    try {
      code = await runProcess([path.join("tests", suite)], testEnv(agentDir), output);
      testMs = performance.now() - started;
      if (code !== 0) {
        process.exitCode ||= code;
        stopped = true;
      }
    } finally {
      const cleanupStarted = performance.now();
      let cleanupFailed = true;
      try {
        await cleanOwners(agentDir, output);
        await rm(agentDir, { recursive: true, force: true, maxRetries: process.platform === "win32" ? 10 : 0 });
        cleanupFailed = false;
      } finally {
        const cleanupMs = performance.now() - cleanupStarted;
        results.push({ file: suite, testMs, cleanupMs, durationMs: performance.now() - started,
          exitCode: cleanupFailed ? (code || 1) : code });
        if (parallel) process.stdout.write(Buffer.concat([Buffer.from(`${title}\n`), ...output]));
      }
    }
  };
  // 有文件失败后不再启动新的，已经在运行的照常结束并清理。
  const worker = async queue => {
    while (!stopped && queue.length) {
      const [index, suite] = queue.shift();
      try { await runSuite(index, suite); }
      catch (error) { stopped = true; throw error; }
    }
  };
  try {
    const failed = (await Promise.allSettled(Array.from({ length: concurrency ?? 1 }, () => worker(pending)))).find(result => result.status === "rejected");
    if (failed) throw failed.reason;
    await worker(exclusive);
  } finally {
    if (reportPath) {
      await writeFile(reportPath, JSON.stringify({
        shard: shard ?? null,
        totalFiles: allSuites.length,
        selectedFiles: suites,
        results
      }, null, 2) + "\n");
    }
  }
}
