import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BrowserRelay } from "../src/browser/BrowserRelay.js";
import { connectExtension } from "./helpers/fakeExtension.js";

const exec = promisify(execFile);
test("built CLI reports status, reads connected tabs and installs credential-free assets", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-relay-cli-"));
  const relay = new BrowserRelay(path.join(root, "browser-relay.json"));
  const run = async (...args: string[]) => JSON.parse((await exec(process.execPath, [path.resolve("dist/cli/index.js"), "browser", ...args, "--json"], { cwd: root, env: { ...process.env, BINY_AGENT_DIR: root }, timeout: 10000 })).stdout);
  try {
    assert.deepEqual(await run("status"), { running: false, connected: false, browsers: [] });
    await relay.start();
    const fake = await connectExtension(relay, ({ method, params }) => {
      if (method === "tabs.list") return [{ id: 4, windowId: 1, url: "https://example.com/", title: "Page", active: true, owner: "user" }];
      const answer = { ok: true, text: `${params.tool} ${JSON.stringify(params.args)}`, tabId: 8, url: "https://example.com/", title: "Page" };
      return params.tool === "screenshot" ? { ...answer, mimeType: "image/png", data: "iVBORw0KGgo=" } : answer;
    }, { name: "Chrome CLI" });
    const { browsers: [tabs] } = await run("tabs");
    assert.equal(tabs.tabs[0].id, 4);
    assert.deepEqual(await run("read", "--tab", "t4", "--interactive"), { browserId: fake.instance, browserName: "Chrome CLI", tabId: 8, text: 'snapshot {"tab":4,"interactive":true,"maxChars":40000}' });
    for (const [args, tool, given] of [
      [["open", "https://example.org/"], "tabs", { action: "new", url: "https://example.org/" }],
      [["back"], "navigate", { go: "back" }],
      [["click", "e12", "--element", "Buy now", "--double"], "click", { ref: "e12", element: "Buy now", double: true }],
      [["type", "e3", "hello", "--submit"], "type", { ref: "e3", text: "hello", clear: true, submit: true }],
      [["select", "e5", "Blue", "Green"], "select", { ref: "e5", values: ["Blue", "Green"] }],
      [["eval", "document.title", "--browser", fake.instance], "evaluate", { script: "document.title" }],
      [["dialog", "dismiss"], "dialog", { accept: false }]
    ] as const) {
      await run(...args);
      const { params } = fake.calls.at(-1)!;
      assert.deepEqual([params.session, params.tool, params.args], ["cli", tool, given]);
    }
    assert.equal((await exec(process.execPath, [path.resolve("dist/cli/index.js"), "browser", "read"], { cwd: root, env: { ...process.env, BINY_AGENT_DIR: root, BINY_AGENT_SESSION_ID: "chat-1" } })).stdout.trim(), 'snapshot {"maxChars":40000}', "without --json only the page text");
    assert.equal(fake.calls.at(-1)!.params.session, "chat-1", "a command run in a conversation shares that conversation's tab");
    const screenshot = await run("screenshot", "screen.png");
    assert.equal(screenshot.bytes, 8);
    assert.equal((await readFile(path.join(root, "screen.png"))).toString("hex"), "89504e470d0a1a0a");
    const setup = await run("setup");
    assert.equal(setup.extensionPath, path.join(root, "browser-extension"));
    const manifest = JSON.parse(await readFile(path.join(setup.extensionPath, "manifest.json"), "utf8"));
    assert.equal(manifest.manifest_version, 3);
    assert.ok(!JSON.stringify(setup).includes(new URL(relay.pairingUrl()).searchParams.get("token")!));
    assert.match(setup.instructions, /chrome:\/\/extensions\/.*开发者模式.*加载已解压.*自己连接/);
    const cliHelp = await exec(process.execPath, [path.resolve("dist/cli/index.js"), "browser", "setup", "--help"], { env: { ...process.env, BINY_AGENT_DIR: root }, timeout: 10000 });
    assert.match(cliHelp.stdout, /--open/);
    const opener = path.join(root, "chrome-open-fake.mjs");
    const opened = path.join(root, "chrome-open.json");
    await writeFile(opener, `import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { writeFileSync } from "node:fs";
const original = childProcess.execFile;
childProcess.execFile = (command, args, options, callback) => {
  if (command !== "/usr/bin/open") return original(command, args, options, callback);
  writeFileSync(${JSON.stringify(opened)}, JSON.stringify({ command, args, timeout: options.timeout }));
  queueMicrotask(() => callback(null, "", ""));
};
syncBuiltinESMExports();\n`);
    const launch = () => exec(process.execPath, ["--import", opener, path.resolve("dist/cli/index.js"), "browser", "setup", "--open", "--json"], { cwd: root, env: { ...process.env, BINY_AGENT_DIR: root }, timeout: 10000 });
    if (process.platform === "darwin") {
      assert.equal(JSON.parse((await launch()).stdout).extensionPath, setup.extensionPath);
      assert.deepEqual(JSON.parse(await readFile(opened, "utf8")), { command: "/usr/bin/open", args: ["-a", "Google Chrome", "chrome://extensions/"], timeout: 5000 });
    } else {
      await assert.rejects(launch(), error => {
        const result = JSON.parse((error as { stdout: string }).stdout);
        return result.code === "unavailable" && /macOS.*chrome:\/\/extensions/.test(result.error);
      });
    }
  } finally { await relay.close(); await rm(root, { recursive: true, force: true }); }
});

test("CLI JSON failures have a code and do not expose raw validation details", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-relay-cli-error-"));
  try {
    for (const [args, expected] of [[['tabs'], 'unavailable'], [['read', '--browser', 'bad-id'], 'invalid']] as const) {
      let failure: { code?: number; stdout?: string; stderr?: string } | undefined;
      try { await exec(process.execPath, ["--no-warnings", path.resolve("dist/cli/index.js"), "browser", ...args, "--json"], { env: { ...process.env, BINY_AGENT_DIR: root }, timeout: 10000 }); }
      catch (error) { failure = error as typeof failure; }
      assert.equal(failure?.code, 1);
      assert.equal(failure?.stderr, "");
      const result = JSON.parse(failure?.stdout ?? "");
      assert.equal(result.ok, false);
      assert.equal(result.code, expected);
      assert.equal(typeof result.error, "string");
      assert.ok(!result.error.includes('"validation"'));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
