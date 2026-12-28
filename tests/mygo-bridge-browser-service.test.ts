import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BridgeClient, createSharedSandbox, packagedNode } from "./fixtures/mygo-bridge-client.mjs";

const runtime = process.env.BINY_MYGO_TEST_RUNTIME;

test("浏览器服务在系统网页引擎里完成 Agent 用到的操作", { skip: !runtime || process.platform !== "darwin", timeout: 90_000 }, async (t) => {
  const sandbox = createSharedSandbox("biny-web-");
  const home = path.join(sandbox.root, "check");
  mkdirSync(path.join(home, "downloads"), { recursive: true });
  const client = new BridgeClient(fileURLToPath(new URL("./fixtures/mygo-browser-check.mjs", import.meta.url)), sandbox,
    { node: packagedNode(runtime!), env: { CHECK_RUNTIME: path.resolve(runtime!), CHECK_HOME: home }, web: true });
  try {
    type Check = { type: string; name: string; error?: string };
    await client.until(() => client.events.some((event: Check) => event.type === "check" && !event.name), "全部检查", 80_000);
    for (const { name, error } of client.events.filter((event: Check) => event.type === "check" && event.name) as Check[]) {
      await t.test(name, () => { assert.equal(error, undefined); });
    }
  } finally {
    await client.close();
    rmSync(sandbox.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
