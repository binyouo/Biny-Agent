import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { putBundledCliOnPath } from "../src/runtime/bundledCli.js";

test("the desktop runtime compiles the CLI that prompts tell the agent to use", async () => {
  const config = JSON.parse(await readFile(new URL("../config/tsconfig.bridge.json", import.meta.url), "utf8")) as { files: string[] };
  assert.ok(config.files.includes("../src/cli/index.ts"));
});

test("the bundled biny comes first on PATH and runs with the bundled Node", { skip: process.platform === "win32" }, async () => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), "biny bundled-cli-"));
  try {
    const { writeCliLauncher } = await import(new URL("../scripts/write-cli-launcher.mjs", import.meta.url).href) as { writeCliLauncher(runtime: string, windows?: boolean): string };
    writeCliLauncher(runtime, false);
    await mkdir(path.join(runtime, "bin"));
    await symlink(process.execPath, path.join(runtime, "bin/node"));
    await mkdir(path.join(runtime, "dist/cli"), { recursive: true });
    await writeFile(path.join(runtime, "package.json"), '{"type":"module"}');
    await writeFile(path.join(runtime, "dist/cli/index.js"), "console.log(JSON.stringify(process.argv.slice(2)));");

    const directory = path.join(runtime, "cli");
    const env: NodeJS.ProcessEnv = { PATH: `/usr/bin:/bin:${directory}` };
    putBundledCliOnPath(env, directory);
    assert.equal(env.PATH, `${directory}:/usr/bin:/bin`);
    const { stdout } = await promisify(execFile)("/bin/sh", ["-c", "biny react '你 好' --json"], { cwd: os.tmpdir(), env });
    assert.deepEqual(JSON.parse(stdout), ["react", "你 好", "--json"]);

    writeCliLauncher(runtime, true);
    assert.match(await readFile(path.join(directory, "biny.cmd"), "utf8"), /%~dp0\.\.\\bin\\node\.exe".*%\*\r\n$/u);
  } finally { await rm(runtime, { recursive: true, force: true }); }
});

test("without a bundled CLI the PATH stays as it is", () => {
  const env: NodeJS.ProcessEnv = { Path: "/usr/bin" };
  putBundledCliOnPath(env, path.join(os.tmpdir(), "no-such-biny-cli"));
  assert.deepEqual(env, { Path: "/usr/bin" });
});
