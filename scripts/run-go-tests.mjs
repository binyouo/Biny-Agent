import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const project = fileURLToPath(new URL("../native/mygo-desktop", import.meta.url));

// 每个测试恰好出现一次。相邻的测试往往耗时相近，错开分组让各组更均匀。
export function groupTests(tests, count) {
  const groups = Array.from({ length: Math.min(count, tests.length) }, () => []);
  tests.forEach((test, index) => groups[index % groups.length].push(test));
  return groups;
}

// go test 在一个包内按顺序运行测试。这里先编译，再把同一个包的测试分给几个进程，各进程互不共享状态。
async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { race: { type: "boolean" }, jobs: { type: "string", default: "4" }, shard: { type: "string", default: "1/1" } } });
  const jobs = Number(values.jobs);
  const [shard, shards] = /^[1-9]\d?\/[1-9]\d?$/u.test(values.shard) ? values.shard.split("/").map(Number) : [1, 0];
  if (shard > shards || !Number.isSafeInteger(jobs) || jobs < 1 || !positionals.length) throw new Error("Use run-go-tests.mjs [--race] [--jobs=count] [--shard=index/total] <package>...");
  const go = (...args) => execFileSync("go", args, { cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64_000_000 });
  const packages = go("list", "-f", "{{if or .TestGoFiles .XTestGoFiles}}{{.ImportPath}}\t{{.Dir}}{{end}}", ...positionals)
    .split("\n").filter(Boolean).map(line => line.split("\t"));
  if (!packages.length) throw new Error("No selected package has tests.");
  const directory = mkdtempSync(path.join(os.tmpdir(), "mygo-tests-"));
  try {
    const queue = [];
    for (const [index, [name, cwd]] of packages.entries()) {
      const target = path.join(directory, String(index));
      mkdirSync(target);
      const binary = path.join(target, process.platform === "win32" ? "test.exe" : "test");
      go("test", "-mod=readonly", ...values.race ? ["-race"] : [], "-c", "-o", binary, name);
      const listed = execFileSync(binary, ["-test.list", "."], { cwd, encoding: "utf8" }).split("\n");
      const tests = listed.filter(line => /^(?:Test|Example|Fuzz)\w*$/u.test(line));
      if (!tests.length) throw new Error(`${name} lists no tests.`);
      console.log(`${name}: ${tests.length} tests`);
      groupTests(tests, Math.min(jobs * 4, Math.ceil(tests.length / 8))).forEach((group, order) => queue.push({ name, cwd, binary, group, order }));
    }
    // 小包先运行，避免只剩一个较慢的包时其他进程空等。
    queue.sort((a, b) => a.order - b.order);
    // 各分片编译相同的包，得到相同的队列，再按位置各取一份。
    const selected = queue.filter((_item, index) => index % shards === shard - 1);
    const worker = async () => {
      for (let item = selected.shift(); item; item = selected.shift()) {
        const { name, cwd, binary, group } = item;
        const started = performance.now();
        await new Promise(resolve => execFile(binary, ["-test.count=1", "-test.timeout=10m", "-test.run", `^(?:${group.join("|")})$`],
          { cwd, encoding: "utf8", maxBuffer: 64_000_000 }, (error, stdout, stderr) => {
            const seconds = ((performance.now() - started) / 1000).toFixed(1);
            console.log(`${error ? "FAIL" : "ok"}  ${name}  ${group.length} tests  ${seconds}s`);
            if (error) {
              process.exitCode = 1;
              console.log(`${group.join(" ")}\n${stdout}${stderr}${error.signal ? `signal: ${error.signal}\n` : ""}`);
            }
            resolve();
          }));
      }
    };
    await Promise.all(Array.from({ length: jobs }, worker));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
