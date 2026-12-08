/** 远程窗口里的鼠标位置、滚轮与按键换算成电脑能执行的操作；只做换算，不发送。 */
import type { RemoteScreenInput } from "../../../../remote/screen.js";

export interface Size { width: number; height: number }

/**
 * 画面按比例完整放进显示区（object-fit: contain）后，显示区内一点对应画面上的比例位置。
 * 落在黑边上时为 undefined；clamp 用于拖拽，指针移出画面时贴到最近的边上。
 */
export function pictureRatio(point: { x: number; y: number }, box: Size, picture: Size, clamp = false): { x: number; y: number } | undefined {
  if (box.width <= 0 || box.height <= 0 || picture.width <= 0 || picture.height <= 0) return undefined;
  const scale = Math.min(box.width / picture.width, box.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  let x = (point.x - (box.width - width) / 2) / width;
  let y = (point.y - (box.height - height) / 2) / height;
  if (clamp) { x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y)); }
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : undefined;
}

/** 画面在显示区里实际占用的设备像素；电脑按它收紧实时画面的分辨率。 */
export function pictureView(box: Size, picture: Size, pixelRatio: number): { w: number; h: number } | undefined {
  if (box.width <= 0 || box.height <= 0 || picture.width <= 0 || picture.height <= 0) return undefined;
  const scale = Math.min(box.width / picture.width, box.height / picture.height) * pixelRatio;
  return { w: Math.max(1, Math.round(picture.width * scale)), h: Math.max(1, Math.round(picture.height * scale)) };
}

const linePixels = 16;

/** 滚轮位移换成电脑上的像素滚动：方向相反（向下滚是内容上移），按行或按页的滚动折成像素。 */
export function wheelScroll(event: { deltaX: number; deltaY: number; deltaMode: number }, pageHeight: number): { dx: number; dy: number } {
  const unit = event.deltaMode === 1 ? linePixels : event.deltaMode === 2 ? pageHeight : 1;
  return { dx: -event.deltaX * unit || 0, dy: -event.deltaY * unit || 0 };
}

const namedKeys: Record<string, string> = {
  Enter: "return", Tab: "tab", Backspace: "delete", Delete: "forwarddelete", Escape: "escape", " ": "space",
  ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown"
};

export interface KeyPress { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

/**
 * 功能键与带 Command/Control 的组合键换成按键操作。可打印字符（含 Shift、Option 打出的字符）返回 undefined，
 * 交给输入框作为文字发送，输入法也走这条路；Command+V 也返回 undefined，由粘贴事件把本机剪贴板的文字送过去。
 */
export function keyInput(event: KeyPress): RemoteScreenInput | undefined {
  const command = event.metaKey || event.ctrlKey;
  if (!command && [...event.key].length === 1) return undefined;
  let name = namedKeys[event.key] ?? (/^F(?:[1-9]|1\d|20)$/u.test(event.key) ? event.key.toLowerCase() : undefined);
  // 字母与数字按物理键位取名：按住修饰键时 key 可能是变形后的字符。
  if (!name && command) name = /^Key([A-Z])$/u.exec(event.code)?.[1]?.toLowerCase() ?? /^Digit(\d)$/u.exec(event.code)?.[1];
  if (!name) return undefined;
  const modifiers = [event.ctrlKey && "ctrl", event.altKey && "alt", event.shiftKey && "shift", event.metaKey && "cmd"].filter(Boolean);
  const key = [...modifiers, name].join("+");
  return key === "cmd+v" ? undefined : { kind: "key", key };
}
