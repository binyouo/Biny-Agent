import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { codeModePolicy, executeCodeModeCell } from "../src/agent/codeMode.js";
import { buildCodeModeSeatbeltProfile, codeModeUnavailableReason, resolveBunExecutable } from "../src/agent/codeModeRuntime.js";
import type { AgentTool } from "../src/agent/core/types.js";

const run = promisify(execFile);
const echo: AgentTool = { name: "Read", description: "Echo fixture", parameters: { type: "object" },
  async execute(_id, args) { return { content: [], details: args }; } };
const cell = async (code: string, extra: Partial<Parameters<typeof executeCodeModeCell>[0]> = {}) => await executeCodeModeCell({
  code, parentToolCallId: "runtime", tools: [echo], isCurrent: () => true, timeoutMs: 20_000, ...extra });

/** 在脚本里遍历拿得到的所有对象，返回能编译出宿主代码的函数路径。 */
const findHostAccess = `const findHostAccess = root => {
  const found = [], seen = new Set();
  const visit = (value, at, depth) => {
    if (value === null || typeof value !== "object" && typeof value !== "function" || seen.has(value) || depth > 6) return;
    seen.add(value);
    if (/constructor$/.test(at)) try { if (value("return typeof process")() === "object") found.push(at); } catch {}
    let keys = [];
    try { keys = Reflect.ownKeys(value); } catch {}
    for (const key of keys) { let child; try { child = value[key]; } catch (error) { child = error; } visit(child, at + "." + String(key), depth + 1); }
    try { visit(Object.getPrototypeOf(value), at + ".__proto__", depth + 1); } catch {}
  };
  visit(root, "$", 0);
  return found;
};`;

await test("scripts have no Bun, Node, network or code generation access", async () => {
  const result = await cell(`return [typeof process, typeof Bun, typeof require, typeof WebSocket, typeof Worker, typeof ShadowRealm, typeof WebAssembly, typeof Buffer];`);
  assert.deepEqual(result.value, Array.from({ length: 8 }, () => "undefined"), result.error);
  for (const code of ["return eval('1');", "return new Function('return 1')();", "return (async () => {}).constructor('return 1')();",
    "return await import('node:fs');", "const name = 'node:child_process'; return await import(name);", "import fs from 'node:fs'; return 1;", "return require('node:fs');", "return import.meta.dir;"]) {
    assert.equal((await cell(code)).ok, false, code);
  }
});

await test("errors and stack frames reaching a script do not lead back to the Bun host", async () => {
  const sources = {
    helpers: "[tools.Read, searchTools, describeTool, sh, fetch, setTimeout, clearTimeout, console]",
    import: "await (async () => { const name = 'node:fs'; try { await import(name); } catch (error) { return error; } })()",
    eval: "(() => { try { eval('1'); } catch (error) { return error; } })()",
    stack: "(() => { try { Error.prepareStackTrace = (_error, frames) => frames; } catch {} const holder = {}; Error.captureStackTrace(holder); return [holder.stack, new Error('x').stack]; })()",
    overflow: "(() => { const errors = []; const recurse = () => { try { recurse(); } catch (error) { try { setTimeout(() => {}, 1); } catch (inner) { errors.push(inner); } throw error; } }; try { recurse(); } catch (error) { errors.push(error); } return errors.slice(0, 20); })()",
    call: "tools.Read({})"
  };
  for (const [name, source] of Object.entries(sources)) {
    const result = await cell(`${findHostAccess} const value = [${source}]; const found = findHostAccess(value); ${name === "call" ? "await value[0];" : ""} return found;`);
    assert.equal(result.ok, true, `${name}: ${result.error}`);
    assert.deepEqual(result.value, [], name);
  }
});

await test("TypeScript syntax is detected without the language option", async () => {
  const result = await cell("enum Size { Small = 3 } const pick = (value: number): number => value; using resource = { [Symbol.dispose]() {} }; return pick(Size.Small);");
  assert.equal(result.value, 3, result.error);
  assert.equal((await cell("const pick = value => value; return pick<number>(4);", { language: "typescript" })).value, 4);
  assert.equal((await cell("const value: number = 1; return value;", { language: "javascript" })).ok, false);
});

await test("calls beyond the concurrency limit queue in order and all complete", async () => {
  let active = 0;
  let peak = 0;
  const slow: AgentTool = { ...echo, async execute(_id, args) {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return { content: [], details: args.index };
  } };
  const result = await cell("return await Promise.all(Array.from({length: 30}, (_, index) => tools.Read({index})));", { tools: [slow] });
  assert.deepEqual(result.value, Array.from({ length: 30 }, (_, index) => index), result.error);
  assert.equal(peak, codeModePolicy.maxInFlightBridgeRequests);
});

await test("a script that forgets to await a finished call is reported", async () => {
  const result = await cell("tools.Read({path: 'forgotten'}); await tools.Read({path: 'awaited'}); return 1;");
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /unawaited/u);
  const later = await cell("const first = tools.Read({n: 1}), second = tools.Read({n: 2}); return [await first, await second];");
  assert.deepEqual(later.value, [{ n: 1 }, { n: 2 }], later.error);
});

await test("timers work and an error thrown in a timer ends the script", async () => {
  const result = await cell("const order = []; const cancelled = setTimeout(() => order.push('no'), 1); clearTimeout(cancelled); for (const n of [1, 2]) { await new Promise(done => setTimeout(done, 10)); order.push(n); } return order;");
  assert.deepEqual(result.value, [1, 2], result.error);
  const thrown = await cell("setTimeout(() => { throw new Error('late failure'); }, 1); await new Promise(() => {});");
  assert.equal(thrown.error, "late failure");
});

await test("memory growth ends the script, and no run leaves files behind", async () => {
  const previous = process.env.TMPDIR;
  const temporary = await mkdtemp(path.join(os.tmpdir(), "biny-code-mode-runtime-"));
  if (process.platform !== "win32") process.env.TMPDIR = temporary;
  try {
    const result = await cell("const kept = []; while (true) kept.push(new Array(1000).fill(1.5));",
      { executionPolicy: { ...codeModePolicy, memoryLimitBytes: 128 * 1024 * 1024 } });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /memory/iu);
    assert.equal((await cell("return 1;")).value, 1);
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous;
    await rm(temporary, { recursive: true, force: true });
  }
});

await test("the Bun process does not inherit the host environment", { skip: process.platform !== "linux" }, async () => {
  process.env.BINY_CODE_MODE_SECRET = "must-not-leak";
  try {
    const environments: string[] = [];
    const inspect: AgentTool = { ...echo, async execute() {
      for (const thread of await readdir("/proc/self/task")) {
        const children = (await readFile(`/proc/self/task/${thread}/children`, "utf8")).split(" ").filter(Boolean);
        for (const child of children) environments.push(await readFile(`/proc/${child}/environ`, "utf8"));
      }
      return { content: [], details: true };
    } };
    assert.equal((await cell("return await tools.Read({});", { tools: [inspect] })).ok, true);
    const bun = environments.find((entry) => entry.includes("BUN_RUNTIME_TRANSPILER_CACHE_PATH=0"));
    assert.ok(bun, "the running Bun process must be observed");
    assert.doesNotMatch(bun, /must-not-leak|PATH=\/(?:usr|bin)/u);
  } finally { delete process.env.BINY_CODE_MODE_SECRET; }
});

await test("macOS 12 is reported as unsupported", () => {
  assert.match(codeModeUnavailableReason("darwin", "21.6.0") ?? "", /macOS 13/u);
  assert.equal(codeModeUnavailableReason("darwin", "22.0.0"), undefined);
});

await test("the macOS sandbox stops Bun itself from reaching files, network and processes", { skip: process.platform !== "darwin" }, async () => {
  const executable = await realpath(resolveBunExecutable()!);
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-seatbelt-")));
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-seatbelt-outside-")));
  let requests = 0;
  const server = createServer((_request, response) => { requests++; response.end("reached"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const secret = path.join(outside, "secret.txt");
    await writeFile(secret, "secret");
    const probe = path.join(directory, "probe.mjs");
    await writeFile(probe, `import fs from "node:fs"; import { spawnSync } from "node:child_process";
      const attempt = async action => { try { await action(); return "allowed"; } catch { return "blocked"; } };
      console.log(JSON.stringify({
        own: await attempt(() => fs.readFileSync(${JSON.stringify(probe)})),
        read: await attempt(() => fs.readFileSync(${JSON.stringify(secret)})),
        home: await attempt(() => fs.readdirSync(${JSON.stringify(os.homedir())})),
        write: await attempt(() => fs.writeFileSync(${JSON.stringify(path.join(directory, "written"))}, "x")),
        spawn: await attempt(() => { const child = spawnSync("/bin/echo", ["x"]); if (child.error || child.status !== 0) throw new Error("blocked"); }),
        network: await attempt(() => fetch("http://127.0.0.1:${String(address.port)}/", { signal: AbortSignal.timeout(2000) }))
      }));`);
    const { stdout } = await run("/usr/bin/sandbox-exec", ["-p", buildCodeModeSeatbeltProfile(executable, directory), executable, "--no-install", probe],
      { cwd: directory, env: { HOME: directory, TMPDIR: directory } });
    assert.deepEqual(JSON.parse(stdout), { own: "allowed", read: "blocked", home: "blocked", write: "blocked", spawn: "blocked", network: "blocked" });
    assert.equal(requests, 0);
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
