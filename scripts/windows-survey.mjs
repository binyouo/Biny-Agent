// 临时：在 Windows 上完整跑一遍标准测试并收集失败日志，整理完问题后删除。
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [shard, total] = process.argv.slice(2);
const logs = path.resolve("survey");
mkdirSync(logs, { recursive: true });

const run = (executable, args, options = {}, limit = 180_000) => new Promise((resolve) => {
  const child = spawn(executable, args, { windowsHide: true, ...options });
  const timer = setTimeout(() => { spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); }, limit);
  child.once("error", (error) => { clearTimeout(timer); resolve(String(error)); });
  child.once("exit", (code) => { clearTimeout(timer); resolve(code ?? "killed"); });
});

if (shard === "1") {
  // 另一个进程反复读取目标文件时，直接改名会失败多少次。
  const target = path.join(logs, "target.json");
  writeFileSync(target, "0");
  const reader = spawn(process.execPath, ["-e", `const fs=require("node:fs");process.stdout.write("ready");for(;;){let f;try{f=fs.openSync(process.argv[1],"r")}catch{continue}Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2);fs.closeSync(f);Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2)}`, target], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => reader.stdout.once("data", resolve));
  const codes = {};
  for (let index = 0; index < 200; index += 1) {
    writeFileSync(`${target}.tmp`, String(index));
    try { renameSync(`${target}.tmp`, target); codes.ok = (codes.ok ?? 0) + 1; } catch (error) { codes[error.code] = (codes[error.code] ?? 0) + 1; }
    await delay(1);
  }
  reader.kill();
  console.log("SURVEY rename while read:", JSON.stringify(codes));
  const electron = path.resolve("node_modules/electron/dist/electron.exe");
  for (const environment of ["full", "limited"]) {
    const home = path.join(logs, `home-${environment}`), output = path.join(logs, `electron-${environment}.jsonl`);
    mkdirSync(home, { recursive: true });
    writeFileSync(output, "");
    const limited = { SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home };
    const code = await run(electron, [path.resolve("scripts/windows-survey-electron.mjs"), `--user-data-dir=${home}`], {
      env: { ...environment === "full" ? process.env : limited, SURVEY_OUT: output }, stdio: ["ignore", "inherit", "inherit"] }, 120_000);
    console.log(`SURVEY electron ${environment}: ${String(code)}\n${readFileSync(output, "utf8")}`);
  }
}

// 这台机器的临时目录是 8.3 短路径，换成长路径，免得“必须是真实路径”的检查全部误报。
const temporary = path.join(process.env.RUNNER_TEMP ?? logs, "survey-tmp");
mkdirSync(temporary, { recursive: true });
const environment = { ...process.env, TEMP: temporary, TMP: temporary };
const queue = JSON.parse(execFileSync(process.execPath, ["scripts/run-tests.mjs", "--standard", `--shard=${shard}/${total}`, "--list"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
const count = queue.length, results = [];
await Promise.all([1, 2, 3, 4].map(async () => {
  for (let file; (file = queue.shift());) {
    const log = path.join(logs, `${file}.log`), descriptor = openSync(log, "w"), started = Date.now();
    const code = await run(process.execPath, ["scripts/run-tests.mjs", file], { stdio: ["ignore", descriptor, descriptor], env: environment });
    closeSync(descriptor);
    results.push({ file, code, seconds: Math.round((Date.now() - started) / 1000) });
    if (code === 0) rmSync(log, { force: true });
    else console.log(`SURVEY FAIL ${file} ${String(code)}`);
    if (results.length % 50 === 0) console.log(`${results.length}/${count}`);
  }
}));
writeFileSync(path.join(logs, `results-${shard}.json`), JSON.stringify(results));
console.log(`SURVEY finished ${results.length}/${count}, failed ${results.filter(({ code }) => code !== 0).length}`);
