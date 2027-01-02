import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 用法：node scripts/build-go.mjs [输出目录]，默认 out/native。
const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** 版本号只用于诊断。没有 git 或不在仓库里时只写包版本，不影响构建。 */
function commitSuffix() {
  try {
    return `+${execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()}`;
  } catch {
    return "";
  }
}

try {
  execFileSync("go", ["build", "-C", "server-go", "-ldflags", `-X main.version=${version}${commitSuffix()}`, "-o", `${path.resolve(root, process.argv[2] ?? "out/native")}${path.sep}`, "./cmd/biny-server"], { cwd: root, stdio: "inherit" });
} catch (error) {
  if (error.code === "ENOENT") console.error("没有找到 go 命令，所需版本见 CONTRIBUTING.md。");
  process.exitCode = 1;
}
