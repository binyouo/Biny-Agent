import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  PERMISSION_OVERLAY_HEIGHT,
  PERMISSION_OVERLAY_WIDTH,
  findTargetRow,
  nativeDirFor,
  overlayBounds,
  parseOcrLines
} from "../src/desktop/electron/main/computerPermissionGeometry.js";

const workArea = { x: 0, y: 0, width: 1512, height: 982 };

test("the guide floats under its target and never off the screen", () => {
  const target = { x: 400, y: 300, width: 200, height: 30 };
  const placed = overlayBounds(target, workArea);
  assert.equal(placed.width, PERMISSION_OVERLAY_WIDTH);
  assert.equal(placed.height, PERMISSION_OVERLAY_HEIGHT);
  assert.equal(placed.x, 400 + 100 - PERMISSION_OVERLAY_WIDTH / 2);
  assert.ok(placed.y > target.y + target.height, "要落在目标下方，不能压住它");

  assert.ok(overlayBounds({ x: 0, y: 10, width: 40, height: 20 }, workArea).x >= 0);
  const right = overlayBounds({ x: 1500, y: 10, width: 20, height: 20 }, workArea);
  assert.ok(right.x + right.width <= workArea.width, "右侧不能越界");
  const bottom = overlayBounds({ x: 400, y: 970, width: 200, height: 10 }, workArea);
  assert.ok(bottom.y + bottom.height <= workArea.height, "底部不能越界");
});

test("ocr lines parse into rects, and malformed rows are dropped", () => {
  const lines = parseOcrLines("52,15,55,15\tGhostty\n1157,310,48,18\t辅助功能\nnot-a-line\n1,2,3\tmissing-column\n9,9,9,9\t\n");
  assert.equal(lines.length, 2, "只保留四列齐全且非空文本的行");
  assert.deepEqual(lines[0], { text: "Ghostty", rect: { x: 52, y: 15, width: 55, height: 15 } });
  assert.equal(lines[1]?.text, "辅助功能");
});

test("the target row prefers the app that asked for the grant", () => {
  const lines = parseOcrLines([
    "100,40,60,18\t辅助功能",
    "100,300,40,16\tSafari",
    "100,420,120,16\tBiny Computer Use",
    "100,520,60,16\tGhostty"
  ].join("\n"));

  const hit = findTargetRow(lines, "Biny Computer Use");
  assert.ok(hit, "必须找到申请权限的那一行");
  assert.ok(hit.y >= 400 && hit.y < 520, `应命中 Biny 那一行，实际 y=${hit.y}`);
  assert.ok(hit.height > 16, "要扩成整行高度，否则只框住文字、指不到右侧开关");

  const fallback = findTargetRow(lines, "Not Installed Yet");
  assert.ok(fallback, "找不到应用行时退回标题");
  assert.ok(fallback.y < 100, "标题在页面顶部");

  assert.equal(findTargetRow(parseOcrLines("1,1,1,1\tSomething Else"), "Biny"), undefined);
});

test("the guide window is an unfocusable floating panel", async () => {
  const source = await readFile(new URL("../src/desktop/electron/main/ComputerPermissionOverlay.ts", import.meta.url), "utf8");
  assert.match(source, /PERMISSION_OVERLAY_WIDTH as WIDTH/, "尺寸要来自几何模块，别两处各写一份");
  assert.match(source, /focusable: false/, "引导窗绝不能抢焦点——用户正要去操作系统设置");
  assert.match(source, /alwaysOnTop: true/);
  assert.match(source, /type: "panel"/, "mac 上要取 floating 层级");
  assert.match(source, /setOpacity\(0\.9\)/, "引导窗保持 0.9 透明度，看得见又不压住系统设置");
  assert.match(source, /showInactive\(\)/, "显示时不能激活自己");
  assert.match(source, /TRACK_INTERVAL_MS = 250/, "引导窗以 250ms 节奏跟随目标控件");
  assert.match(source, /let running = false/, "跟踪必须防重入");
  assert.match(source, /辅助功能/);
});

test("the ocr binary is located beside the daemon in both layouts", () => {
  const dev = "/Users/think/CodingAgent/biny/out/native/computer-use";
  assert.equal(nativeDirFor(dev), "/Users/think/CodingAgent/biny/out/native");

  const packaged = "/Applications/Biny.app/Contents/Resources/native/computer-use.app/Contents/MacOS/computer-use";
  assert.equal(
    nativeDirFor(packaged),
    "/Applications/Biny.app/Contents/Resources/native",
    "打包后必须退到 native 目录，而不是 bundle 内部"
  );
});
