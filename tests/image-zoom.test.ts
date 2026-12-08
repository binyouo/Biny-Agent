/** 缩略图与大图之间放大缩回的几何换算；实际观感由 Desktop 人工验收。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { boxTransform, coverFrame } from "../src/desktop/renderer/src/imageZoom.js";

test("大图按中心对齐到缩略图，fill 分别缩放宽高", () => {
  assert.equal(boxTransform({ left: 0, top: 0, width: 200, height: 100 }, { left: 50, top: 50, width: 100, height: 100 }, "fill"),
    "translate(0px, 50px) scale(0.5, 1)");
});

test("弹窗外框等比缩放盖住缩略图，只露出缩略图大小的居中区域，圆角按缩放比例换算", () => {
  // 900×600 的弹窗缩到 40×40：等比 1/15，露出 600×600 的居中区域，8px 圆角在缩放前是 120px。
  assert.deepEqual(coverFrame({ left: 0, top: 0, width: 900, height: 600 }, { left: 100, top: 500, width: 40, height: 40 }, 8), {
    transform: "translate(-330px, 220px) scale(0.067, 0.067)",
    clipPath: "inset(0px 150px 0px 150px round 120px)"
  });
});
