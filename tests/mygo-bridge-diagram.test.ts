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
      assert.match(result.svg, /<svg[\s\S]*<\/svg>\s*$/u);
      const image = sharp(Buffer.from(result.image.split(",")[1], "base64"));
      const { width, height } = await image.metadata();
      assert.ok(width > 30 && height > 30 && width <= 4096 && height <= 4096);
      assert.ok((await image.stats()).channels.some(channel => channel.stdev > 8));
      return result.image;
    };
    const formulas = [{ tex: "E=mc^2", display: false, size: 14 }, { tex: "\\frac{1}{2}", display: true, size: 16 },
      { tex: "\\badCommand", display: false, size: 14 }];
    const math = async (dark: boolean) => (await client.call("render.diagram", { language: "math", dark, formulas })).formulas;
    const [inline, display, invalid] = await math(false);
    assert.equal(invalid, null);
    for (const formula of [inline, display]) {
      const png = sharp(Buffer.from(formula.image.split(",")[1], "base64"));
      const meta = await png.metadata();
      assert.equal(meta.format, "png");
      assert.equal(meta.width, 2 * formula.width);
      assert.equal(meta.height, 2 * (formula.height + formula.depth));
      const alpha = (await png.stats()).channels[3];
      assert.ok(alpha && alpha.min === 0 && alpha.max > 100, "公式必须包含透明背景和可见笔画");
      assert.ok(formula.depth > 0 && formula.height > 0);
    }
    assert.ok(display.height + display.depth > inline.height + inline.depth);
    assert.notEqual((await math(true))[0].image, inline.image);
    // 很宽和很高的公式按实际尺寸画出，末尾不能被窗口裁掉。单独一项放不下时不影响同一批的其他公式。
    const sum = Array.from({ length: 90 }, (_, i) => `x_{${i}}`).join("+");
    const matrix = `\\begin{pmatrix}${Array.from({ length: 40 }, (_, i) => `a_{${i}} & b_{${i}}`).join("\\\\")}\\end{pmatrix}`;
    const [wide, tall, huge, normal] = (await client.call("render.diagram", { language: "math", dark: false, formulas: [
      { tex: sum, display: true, size: 16 }, { tex: matrix, display: true, size: 16 },
      { tex: Array.from({ length: 400 }, () => "WWWWW").join(""), display: true, size: 96 }, formulas[0]
    ] })).formulas;
    assert.ok(wide.width > 2_000 && tall.height + tall.depth > 700);
    assert.equal(huge, null);
    assert.equal(normal.width, inline.width);
    for (const [formula, edge] of [[wide, "right"], [tall, "bottom"]] as const) {
      const png = sharp(Buffer.from(formula.image.split(",")[1], "base64"));
      const { width = 0, height = 0 } = await png.metadata();
      assert.ok(width >= formula.width && height >= formula.height + formula.depth);
      const strip = edge === "right" ? { left: width - 60, top: 0, width: 60, height } : { left: 0, top: height - 60, width, height: 60 };
      const alpha = (await sharp(await png.extract(strip).png().toBuffer()).stats()).channels[3];
      assert.ok(alpha && alpha.max > 100, `公式${edge}端没有画出来`);
    }
    // 窗口现成的画面可能还停在上一个公式。同一批里大小相同的公式必须各是各的图。
    const alike = Array.from({ length: 6 }, (_, digit) => ({ tex: `\\begin{pmatrix}${Array.from({ length: 20 }, () => Array(20).fill(digit).join("&")).join("\\\\")}\\end{pmatrix}`, display: true, size: 16 }));
    const matrices: Array<{ image: string }> = (await client.call("render.diagram", { language: "math", dark: false, formulas: alike })).formulas;
    assert.equal(new Set(matrices.map(({ image }) => image)).size, alike.length);
    await assert.rejects(client.call("render.diagram", { language: "math", dark: false, formulas: Array(33).fill(formulas[0]) }),
      { code: "invalid_request" });
    // 图标默认不联网；点按加载后只放行 https，失败时单独计数，图照常画出。
    const infographic = "infographic list-row-horizontal-icon-arrow\ndata\n  items\n    - label 图标\n      icon ref:url:svg:https://127.0.0.1:1/icon.svg";
    for (const network of [false, true]) {
      const { image, remoteResources, resourceErrors } = await client.call("render.diagram", { language: "infographic", code: infographic, dark: false, network });
      assert.match(image, /^data:image\/png;base64,/u);
      assert.deepEqual([remoteResources, resourceErrors], network ? [0, 1] : [1, 0]);
    }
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
