// 临时：看清 Windows 上移动硬盘、网络驱动器和图表截图的行为，整理完问题后删除。
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const logs = path.resolve("survey");
mkdirSync(logs, { recursive: true });

const run = (executable, args, options = {}, limit = 180_000) => new Promise((resolve) => {
  const child = spawn(executable, args, { windowsHide: true, ...options });
  const timer = setTimeout(() => { spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); }, limit);
  child.once("error", (error) => { clearTimeout(timer); resolve(String(error)); });
  child.once("exit", (code) => { clearTimeout(timer); resolve(code ?? "killed"); });
});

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

const electron = path.resolve("node_modules/electron/dist/electron.exe");
const notes = path.join(logs, "electron.jsonl");
writeFileSync(notes, "");
const diagrams = path.join(logs, "diagram");
mkdirSync(diagrams, { recursive: true });
console.log("SURVEY diagram", await run(electron, [path.resolve("scripts/windows-survey-diagram.mjs"), diagrams], { env: { ...process.env, SURVEY_OUT: notes }, stdio: ["ignore", "inherit", "inherit"] }));
console.log(`SURVEY electron notes\n${readFileSync(notes, "utf8")}`);
