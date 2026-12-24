import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { collectProjectContext } from "../src/project/ProjectContext.js";
import { CheckpointStore } from "../src/session/checkpointStore.js";

const run = promisify(execFile);

// Git for Windows 默认把换行规则和 LFS 写在系统配置里。
test("撤销按系统配置里的换行规则和过滤器比较，没变过的文件原样保留", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "biny-checkpoint-settings-"));
  const root = path.join(temporary, "workspace"), system = path.join(temporary, "system.gitconfig");
  const environment = { ...process.env };
  try {
    await writeFile(system, `[core]
	autocrlf = true
	safecrlf = true
[filter "demo"]
	clean = sed s/real/pointer/
	smudge = sed s/pointer/real/
	required = true
`);
    delete process.env.GIT_CONFIG_NOSYSTEM;
    Object.assign(process.env, {
      GIT_CONFIG_SYSTEM: system, GIT_CONFIG_GLOBAL: path.join(temporary, "none"), BINY_AGENT_DIR: path.join(temporary, "agent")
    });
    await mkdir(root);
    const git = async (...args: string[]) => (await run("git", ["-c", "core.safecrlf=false", "-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd: root })).stdout;
    const file = (name: string) => path.join(root, name);
    const contents = { ".gitattributes": "*.bin filter=demo -text\n", "crlf.txt": "a\r\nb\r\n", "lf.txt": "a\nb\n", "same.bin": "real\n", "edited.txt": "a\r\nb\r\n", "edited.bin": "real\n" };
    const old = new Date("2020-01-01T00:00:00Z");
    for (const [name, content] of Object.entries(contents)) await writeFile(file(name), content);
    await git("init", "-q");
    await git("add", ".");
    await git("commit", "-qm", "base");
    // 刚换过修改时间，Git 要重新比较内容。
    for (const name of Object.keys(contents)) await utimes(file(name), old, old);
    assert.equal((await collectProjectContext(root, [])).gitStatus, "", "没动过的文件不算改动");

    const store = await CheckpointStore.open(root);
    assert.ok(store);
    const checkpoint = await store.create("before");
    assert.equal(await git("show", `${checkpoint.commit}:same.bin`), "pointer\n");
    await writeFile(file("edited.txt"), "a\r\nchanged\r\n");
    await writeFile(file("edited.bin"), "changed\n");
    await store.restore(checkpoint.id);

    for (const [name, content] of Object.entries(contents)) {
      assert.equal(await readFile(file(name), "utf8"), content, name);
      if (!name.startsWith("edited")) assert.equal((await stat(file(name))).mtimeMs, old.getTime(), `${name} 没有被重写`);
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
    Object.assign(process.env, environment);
    await rm(temporary, { recursive: true, force: true });
  }
});
