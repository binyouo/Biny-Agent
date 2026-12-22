import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { mountRemoteScreen, orderedPost, type ScreenMessage } from "../src/desktop/renderer/src/remoteClient/screenPage.js";

test("画面区的操作分批按顺序交出，前一批收下后才交下一批", async () => {
  const batches: ScreenMessage[][] = [];
  let release!: () => void;
  const post = orderedPost(async batch => { batches.push(batch); await new Promise<void>(resolve => { release = resolve; }); });
  const message = (seq: number): ScreenMessage => ({ type: "request", input: { method: "screen.ack", seq } });
  post(message(1));
  post(message(2));
  post(message(3));
  assert.deepEqual(batches, [[message(1)]]);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(batches, [[message(1)], [message(2), message(3)]]);
  release();
});

test("画面区显示截图、换算鼠标键盘，只看窗口时不发送操作", async t => {
  const dom = new JSDOM("<video hidden></video><img hidden><textarea></textarea>", { pretendToBeVisual: true });
  const { window } = dom;
  t.after(() => window.close());
  const { document } = window;
  const image = document.querySelector("img")!;
  document.documentElement.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
  Object.defineProperty(image, "naturalWidth", { get: () => image.src ? 400 : 0 });
  Object.defineProperty(image, "naturalHeight", { get: () => image.src ? 200 : 0 });
  const sent: ScreenMessage[] = [];
  const command = mountRemoteScreen(document, message => sent.push(message));
  const events = () => sent.flatMap(message => message.type === "request" && message.input.method === "screen.input" ? [message.input.event as Record<string, unknown>] : []);
  const mouse = (type: string, x: number, y: number, extra: MouseEventInit = {}) => {
    document.body.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1, ...extra }));
  };

  command({ type: "push", push: { t: "screen", seq: 7, image: { mimeType: "image/jpeg", dataBase64: "AQID" } } });
  assert.equal(image.hidden, false);
  assert.match(image.src, /^data:image\/jpeg;base64,AQID$/u);
  assert.deepEqual(sent, [{ type: "picture", shown: true, live: false }, { type: "request", input: { method: "screen.ack", seq: 7 } }]);
  mouse("mousedown", 100, 50);
  assert.deepEqual(events(), [], "只能查看时不发送操作");

  command({ type: "control", control: true });
  mouse("mousemove", 10, 10);
  mouse("mousedown", 100, 50, { ctrlKey: true });
  mouse("mouseup", 300, 50);
  assert.deepEqual(events(), [
    { kind: "down", x: 0.5, y: 0.5, button: "right", clicks: 1 }, { kind: "up", x: 1, y: 0.5, button: "right", clicks: 1 }
  ], "点按带着自己的位置，丢掉还没发出的光标移动");

  const keys = document.querySelector("textarea")!;
  keys.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  keys.value = "你好";
  keys.dispatchEvent(new window.InputEvent("input", { isComposing: true }));
  assert.equal(events().length, 3, "输入法组字期间不发送");
  keys.dispatchEvent(new window.Event("compositionend"));
  assert.deepEqual(events().slice(2), [{ kind: "key", key: "return" }, { kind: "text", text: "你好" }]);
  assert.equal(keys.value, "");

  document.body.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 100, clientY: 50, deltaY: 30 }));
  document.body.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 100, clientY: 50, deltaY: 20 }));
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(events().slice(4), [{ kind: "scroll", x: 0.5, y: 0.5, dx: 0, dy: -50 }], "滚动合并后发送");

  image.dispatchEvent(new window.Event("load"));
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.deepEqual(sent.at(-1), { type: "view", view: { w: 200, h: 100 } });
  command({ type: "clear" });
  assert.equal(image.hidden, true);
  assert.deepEqual(sent.at(-1), { type: "picture", shown: false, live: false });
});
