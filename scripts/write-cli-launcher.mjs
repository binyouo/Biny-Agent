// 桌面版运行时里的 biny 命令：用随包的 Node 执行同一版本的命令行。
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 单独放一个目录，加进 PATH 时不会带上随包的 Node。Windows 上两个都要：cmd 找 biny.cmd，Git Bash 找 biny。 */
export function writeCliLauncher(runtime, windows = process.platform === "win32") {
  const directory = path.join(runtime, "cli");
  mkdirSync(directory, { recursive: true });
  const launcher = path.join(directory, "biny");
  writeFileSync(launcher, `#!/bin/sh
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 1
exec "$root/bin/${windows ? "node.exe" : "node"}" --disable-warning=ExperimentalWarning "$root/dist/cli/index.js" "$@"
`);
  chmodSync(launcher, 0o755);
  if (windows) writeFileSync(path.join(directory, "biny.cmd"), '@"%~dp0..\\bin\\node.exe" --disable-warning=ExperimentalWarning "%~dp0..\\dist\\cli\\index.js" %*\r\n');
  return launcher;
}
