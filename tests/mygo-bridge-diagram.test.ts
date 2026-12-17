import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { BridgeClient } from "./fixtures/mygo-bridge-client.mjs";

const runtime = process.env.BINY_MYGO_TEST_RUNTIME;
test("MyGo 图表仅返回静态非空位图，换主题重新排版，出错后仍可继续", {
  skip: process.platform !== "darwin" || !runtime, timeout: 60_000
}, async () => {
  const root = mkdtempSync("/tmp/biny-diagram-");
  mkdirSync(path.join(root, "Library/Application Support/Biny"), { recursive: true });
  const client = new BridgeClient(path.join(runtime!, "shared"), {
    root, env: { HOME: root, PATH: process.env.PATH, BINY_MYGO_SHARED: "1" }
  }, { node: path.resolve(runtime!, "../electron/Electron.app/Contents/MacOS/Electron") });
  try {
    await client.call("hello", { protocol: 2 });
    const render = async (code: string, dark = false, language = "mermaid") => {
      const result = await client.call("render.diagram", { code, dark, language });
      assert.match(result.image, /^data:image\/png;base64,/u);
      const image = sharp(Buffer.from(result.image.split(",")[1], "base64"));
      const { width, height } = await image.metadata();
      assert.ok(width > 30 && height > 30 && width <= 4096 && height <= 4096);
      assert.ok((await image.stats()).channels.some(channel => channel.stdev > 8));
      return result.image;
    };
    const flow = "flowchart LR\n A[输入] --> B[输出]";
    const light = await render(flow);
    assert.notEqual(await render(flow, true), light);
    await assert.rejects(render("this is not a diagram"));
    await assert.rejects(render("flowchart TD", false, "html"), { code: "invalid_request" });
    await render('pie title Pets\n "Dogs" : 10\n "Cats" : 20');
    await render("infographic list-row-simple-horizontal-arrow\ndata\n  items\n    - label 第一步\n    - label 第二步", false, "infographic");
  } finally {
    await client.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
