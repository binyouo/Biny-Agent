// Mouse and keyboard input to a page, through the debugger's Input domain:
// one event for each thing done, at once and at the middle of what is acted
// on.
//
// Adapted from Alma (https://github.com/yetone/alma, MIT),
// electron/chrome-extension-store/input.js.

import { send, sleep } from "./cdp.js";
import { keyOf } from "./layout.js";

// rest is the moment between two parts of one action, for the page to
// answer the first
export const rest = () => sleep(20);

export const aim = (x0, y0, x1, y1) => ({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });

const BUTTON_BIT = { left: 1, right: 2, middle: 4 };

const mouse = (t, type, x, y, more = {}) => send(t.tabId, "Input.dispatchMouseEvent", { type, x, y, button: "none", buttons: 0, ...more });

export async function move(t, x, y, opts = {}) {
  const buttons = opts.buttons || 0;
  await mouse(t, "mouseMoved", x, y, { modifiers: opts.modifiers || 0, button: buttons ? "left" : "none", buttons });
}

export async function click(t, x, y, opts = {}) {
  const button = BUTTON_BIT[opts.button] ? opts.button : "left";
  const modifiers = opts.modifiers || 0;
  await move(t, x, y, { modifiers });
  for (let clickCount = 1; clickCount <= (opts.double ? 2 : 1); clickCount++) {
    await mouse(t, "mousePressed", x, y, { button, buttons: BUTTON_BIT[button], clickCount, modifiers });
    await mouse(t, "mouseReleased", x, y, { button, clickCount, modifiers });
  }
}

// drag goes over in a few steps: a page takes a drag for one only once the
// mouse has moved with the button down
export async function drag(t, p, q) {
  await move(t, p.x, p.y);
  await mouse(t, "mousePressed", p.x, p.y, { button: "left", buttons: 1, clickCount: 1 });
  try {
    for (let i = 1; i <= 5; i++) {
      await move(t, p.x + ((q.x - p.x) * i) / 5, p.y + ((q.y - p.y) * i) / 5, { buttons: 1 });
      await rest();
    }
  } finally {
    await mouse(t, "mouseReleased", q.x, q.y, { button: "left", clickCount: 1 });
  }
}

export async function wheel(t, x, y, dx, dy) {
  await move(t, x, y);
  await mouse(t, "mouseWheel", x, y, { deltaX: dx, deltaY: dy });
}

// ---- keys ----------------------------------------------------------------

// how long typing text takes, about
export const typingTime = (text) => [...String(text)].length * 5;

// type types text into the focused element. newline is how a line break
// is typed there: "Shift+Enter" in a field where Enter sends (a chat box),
// "" where there are no lines (a one-line field drops it).
export async function type(t, text, opts = {}) {
  const chars = [...String(text)];
  const progress = opts.progress || {};
  progress.of = chars.length;
  progress.done = 0;
  const newline = opts.newline ?? "Shift+Enter";
  for (let i = 0; i < chars.length; i++) {
    progress.done = i;
    // the user pressed Cancel on Chrome's bar: not one key more
    if (t.stoppedByUser) throw new Error("the user stopped Biny in this tab (Cancel on Chrome's bar)");
    const ch = chars[i];
    if (ch === "\r") continue;
    if (ch === "\n") {
      if (newline) await opts.press(newline);
      continue;
    }
    const k = keyOf(ch);
    if (!k) {
      // no key for it: this and what follows like it goes in as text
      let run = ch;
      while (i + 1 < chars.length && !/[\r\n]/.test(chars[i + 1]) && !keyOf(chars[i + 1])) run += chars[++i];
      await send(t.tabId, "Input.insertText", { text: run });
      continue;
    }
    const key = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: k.shift ? 8 : 0 };
    await send(t.tabId, "Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, ...key });
    await send(t.tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...key });
  }
  progress.done = chars.length;
}
