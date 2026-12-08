import assert from "node:assert/strict";
import { test } from "node:test";
import { keyInput, pictureRatio, pictureView, wheelScroll, type KeyPress } from "../src/desktop/renderer/src/remoteClient/screenInput.js";

test("a point in the remote window maps to the picture inside its letterbox, and drags clamp to the edge", () => {
  // 1600×900 放进 800×600：缩到 800×450，上下各留 75 像素黑边。
  const box = { width: 800, height: 600 };
  const picture = { width: 1600, height: 900 };
  assert.deepEqual(pictureRatio({ x: 400, y: 300 }, box, picture), { x: 0.5, y: 0.5 });
  assert.deepEqual(pictureRatio({ x: 0, y: 75 }, box, picture), { x: 0, y: 0 });
  assert.deepEqual(pictureRatio({ x: 800, y: 525 }, box, picture), { x: 1, y: 1 });
  assert.equal(pictureRatio({ x: 100, y: 50 }, box, picture), undefined, "the black bar is not part of the computer's screen");
  assert.deepEqual(pictureRatio({ x: 100, y: 50 }, box, picture, true), { x: 0.125, y: 0 });
  assert.deepEqual(pictureRatio({ x: -40, y: 700 }, box, picture, true), { x: 0, y: 1 });
  assert.equal(pictureRatio({ x: 1, y: 1 }, box, { width: 0, height: 0 }), undefined);
});

test("the picture's device pixels in the window are what the computer is told to encode for", () => {
  assert.deepEqual(pictureView({ width: 800, height: 600 }, { width: 1600, height: 900 }, 2), { w: 1600, h: 900 });
  assert.deepEqual(pictureView({ width: 400, height: 600 }, { width: 1600, height: 900 }, 2), { w: 800, h: 450 });
  assert.deepEqual(pictureView({ width: 1000, height: 1000 }, { width: 3024, height: 1964 }, 1), { w: 1000, h: 649 });
});

test("wheel movement scrolls the computer the same way it would scroll here, in pixels", () => {
  assert.deepEqual(wheelScroll({ deltaX: 0, deltaY: 100, deltaMode: 0 }, 600), { dx: 0, dy: -100 });
  assert.deepEqual(wheelScroll({ deltaX: -30, deltaY: 0, deltaMode: 0 }, 600), { dx: 30, dy: 0 });
  assert.deepEqual(wheelScroll({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 600), { dx: 0, dy: -48 });
  assert.deepEqual(wheelScroll({ deltaX: 0, deltaY: -1, deltaMode: 2 }, 600), { dx: 0, dy: 600 });
});

const press = (key: string, code: string, mods: Partial<Pick<KeyPress, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">> = {}): KeyPress =>
  ({ key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

test("function keys and Command or Control shortcuts become key presses; typed characters stay text", () => {
  for (const [event, expected] of [
    [press("Enter", "Enter"), "return"],
    [press("Escape", "Escape"), "escape"],
    [press("Tab", "Tab", { shiftKey: true }), "shift+tab"],
    [press("Backspace", "Backspace", { altKey: true }), "alt+delete"],
    [press("Delete", "Delete"), "forwarddelete"],
    [press("ArrowLeft", "ArrowLeft", { metaKey: true }), "cmd+left"],
    [press("PageDown", "PageDown"), "pagedown"],
    [press("F5", "F5"), "f5"],
    [press("c", "KeyC", { metaKey: true }), "cmd+c"],
    [press("Z", "KeyZ", { metaKey: true, shiftKey: true }), "shift+cmd+z"],
    [press("1", "Digit1", { ctrlKey: true }), "ctrl+1"],
    [press(" ", "Space", { ctrlKey: true }), "ctrl+space"],
    // Option 按住时 key 是变形后的字符，按物理键位取名。
    [press("ç", "KeyC", { metaKey: true, altKey: true }), "alt+cmd+c"]
  ] as const) assert.deepEqual(keyInput(event), { kind: "key", key: expected }, event.key);

  for (const event of [
    press("a", "KeyA"),
    press("A", "KeyA", { shiftKey: true }),
    press("å", "KeyA", { altKey: true }),
    press(" ", "Space"),
    press("Meta", "MetaLeft", { metaKey: true }),
    press(",", "Comma", { metaKey: true }),
    // 粘贴由 paste 事件把本机剪贴板的文字送过去。
    press("v", "KeyV", { metaKey: true })
  ]) assert.equal(keyInput(event), undefined, `${event.key} ${event.code}`);
});
