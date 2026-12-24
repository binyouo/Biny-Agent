// 临时：在 Windows 上重跑摸底时失败的标准测试并收集日志，整理完问题后删除。
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const [shard, total] = process.argv.slice(2).map(Number);
const logs = path.resolve("survey");
mkdirSync(logs, { recursive: true });

const run = (executable, args, options = {}, limit = 180_000) => new Promise((resolve) => {
  const child = spawn(executable, args, { windowsHide: true, ...options });
  const timer = setTimeout(() => { spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); }, limit);
  child.once("error", (error) => { clearTimeout(timer); resolve(String(error)); });
  child.once("exit", (code) => { clearTimeout(timer); resolve(code ?? "killed"); });
});

if (shard === 1) {
  const disk = path.join(logs, "exfat.vhdx"), commands = path.join(logs, "diskpart.txt");
  writeFileSync(commands, [`create vdisk file="${disk}" maximum=256 type=expandable`, `select vdisk file="${disk}"`, "attach vdisk", "create partition primary", "format fs=exfat quick label=SURVEY", "assign letter=X"].join("\r\n"));
  console.log("SURVEY diskpart", await run("diskpart.exe", ["/s", commands], { stdio: ["ignore", "ignore", "inherit"] }, 60_000));
  const files = async (directory) => {
    console.log(`SURVEY files on ${directory}`);
    await run(process.execPath, ["--import", "tsx", "scripts/windows-survey-exfat.ts", directory], { stdio: ["ignore", "inherit", "inherit"] }, 60_000);
  };
  await files("X:\\");
  // 映射的网络驱动器，指向这台机器自己的共享。
  mkdirSync(path.join(logs, "network"));
  const { root } = path.parse(logs);
  console.log("SURVEY net use", await run("net.exe", ["use", "Z:", `\\\\localhost\\${root[0]}$`], { stdio: ["ignore", "inherit", "inherit"] }, 60_000));
  await files(path.join("Z:\\", path.relative(root, path.join(logs, "network"))));

  const electron = path.resolve("node_modules/electron/dist/electron.exe"), probe = path.resolve("scripts/windows-survey-electron.mjs");
  const notes = path.join(logs, "electron.jsonl");
  writeFileSync(notes, "");
  const launch = async (home, mode) => {
    const started = Date.now();
    const code = await run(electron, [probe, home, mode], { env: { ...process.env, SURVEY_OUT: notes }, stdio: ["ignore", "inherit", "inherit"] }, 60_000);
    console.log(`SURVEY electron ${path.basename(home)} ${mode}: ${String(code)}, ${Date.now() - started} ms`);
  };
  // 保存凭据后立刻被强制结束，下次启动还能不能解开：不预先生成密钥，和预先生成。
  for (const name of ["plain", "prepared"]) {
    const home = path.join(logs, `key-${name}`);
    mkdirSync(home, { recursive: true });
    if (name === "prepared") {
      const started = Date.now();
      await run(process.execPath, ["--import", "tsx", "scripts/windows-survey-key.ts", electron, probe, home], { stdio: ["ignore", "inherit", "inherit"] }, 60_000);
      console.log(`SURVEY prepared key: ${existsSync(path.join(home, "Local State"))}, ${Date.now() - started} ms`);
    }
    await launch(home, "encrypt");
    await launch(home, "decrypt");
  }
  const home = path.join(logs, "view");
  mkdirSync(home, { recursive: true });
  await launch(home, "view");
  const diagrams = path.join(logs, "diagram");
  mkdirSync(diagrams, { recursive: true });
  console.log("SURVEY diagram", await run(electron, [path.resolve("scripts/windows-survey-diagram.mjs"), diagrams], { env: { ...process.env, SURVEY_OUT: notes }, stdio: ["ignore", "inherit", "inherit"] }));
  console.log(`SURVEY electron notes\n${readFileSync(notes, "utf8")}`);
}

// 这台机器的临时目录是 8.3 短路径，换成长路径，免得“必须是真实路径”的检查全部误报。
const temporary = path.join(process.env.RUNNER_TEMP ?? logs, "survey-tmp");
mkdirSync(temporary, { recursive: true });
const environment = { ...process.env, TEMP: temporary, TMP: temporary };
const queue = JSON.parse(readFileSync("scripts/windows-survey.json", "utf8")).filter((_file, index) => index % total === shard - 1);
const count = queue.length, results = [];
await Promise.all([1, 2, 3, 4].map(async () => {
  for (let file; (file = queue.shift());) {
    const log = path.join(logs, `${file}.log`), descriptor = openSync(log, "w"), started = Date.now();
    const code = await run(process.execPath, ["scripts/run-tests.mjs", file], { stdio: ["ignore", descriptor, descriptor], env: environment });
    closeSync(descriptor);
    results.push({ file, code, seconds: Math.round((Date.now() - started) / 1000) });
    if (code === 0) rmSync(log, { force: true });
    else console.log(`SURVEY FAIL ${file} ${String(code)}`);
  }
}));
writeFileSync(path.join(logs, `results-${shard}.json`), JSON.stringify(results));
console.log(`SURVEY finished ${results.length}/${count}, failed ${results.filter(({ code }) => code !== 0).length}`);
