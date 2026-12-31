import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { native, type Box, type NativeDisplay } from "./native.js";

const run = promisify(execFile);

/** PNG 或 JPEG。只含取回图片数据的部分，缩放和压缩由调用方用 sharp 完成。 */
export class NativeImage {
  /** 截图、图标和剪贴板都是 PNG。 */
  constructor(private readonly png: Buffer) {}
  isEmpty(): boolean { return this.png.length === 0; }
  toPNG(): Buffer { return this.png; }
  toDataURL(): string { return `data:image/png;base64,${this.png.toString("base64")}`; }
  getSize(): { width: number; height: number } {
    const data = this.png;
    if (data.length > 24 && data[0] === 0x89) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
    // JPEG 的尺寸在帧头里，跳过前面的各段。
    for (let at = 2; data[0] === 0xff && at + 9 < data.length && data[at] === 0xff; at += 2 + data.readUInt16BE(at + 2)) {
      const marker = data[at + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5) };
    }
    return { width: 0, height: 0 };
  }
}

export const nativeImage = { createFromBuffer: (data: Buffer): NativeImage => new NativeImage(data) };

class App extends EventEmitter {
  getName(): string { return "Biny"; }
  getPath(name: "userData" | "downloads"): string { return native.paths[name]; }

  /** 应用图标。只用于 macOS 的随手问。 */
  async getFileIcon(file: string): Promise<NativeImage> {
    const resources = path.join(file, "Contents/Resources");
    const { stdout } = await run("/usr/bin/defaults", ["read", path.join(file, "Contents/Info"), "CFBundleIconFile"], { timeout: 2_000 }).catch(() => ({ stdout: "" }));
    const wanted = path.basename(stdout.trim()).replace(/\.icns$/u, "");
    const icon = (await readdir(resources)).filter((name) => name.endsWith(".icns")).find((name, _index, all) => name === `${wanted}.icns` || !all.includes(`${wanted}.icns`));
    if (!icon) return new NativeImage(Buffer.alloc(0));
    const directory = await mkdtemp(path.join(tmpdir(), "biny-icon-"));
    try {
      const target = path.join(directory, "icon.png");
      await run("/usr/bin/sips", ["-s", "format", "png", "-Z", "64", path.join(resources, icon), "--out", target], { timeout: 3_000 });
      return new NativeImage(await readFile(target));
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
}
export const app = new App();

const area = (box: Box): number => Math.max(0, box.width) * Math.max(0, box.height);
const overlap = (a: Box, b: Box): Box => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
};
const describe = (display: NativeDisplay): NativeDisplay & { size: { width: number; height: number } } => ({ ...display, size: { width: display.bounds.width, height: display.bounds.height } });

export const screen = {
  getAllDisplays: () => native.start.displays.map(describe),
  getPrimaryDisplay: () => describe(native.start.displays.find((display) => display.primary) ?? native.start.displays[0]!),
  getDisplayMatching: (box: Box) => {
    const best = native.start.displays.map((display) => ({ display, shared: area(overlap(display.bounds, box)) })).sort((a, b) => b.shared - a.shared)[0];
    return best && best.shared > 0 ? describe(best.display) : screen.getDisplayNearestPoint({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  },
  getDisplayNearestPoint: (point: { x: number; y: number }) => {
    const distance = ({ bounds }: NativeDisplay): number => Math.hypot(Math.max(bounds.x - point.x, 0, point.x - bounds.x - bounds.width), Math.max(bounds.y - point.y, 0, point.y - bounds.y - bounds.height));
    return describe([...native.start.displays].sort((a, b) => distance(a) - distance(b))[0]!);
  },
  // 只用来挑选显示器。取不到实时位置，用主显示器代替。
  getCursorScreenPoint: () => { const { bounds } = screen.getPrimaryDisplay(); return { x: bounds.x, y: bounds.y }; }
};

export const powerMonitor = new EventEmitter();
native.events.on("system.power", ({ event }: { event: string }) => { powerMonitor.emit(event); });

const awake = new Set<number>();
let awakeCount = 0;
export const powerSaveBlocker = {
  start(): number { awake.add(++awakeCount); native.post("system.awake", { on: true }); return awakeCount; },
  stop(id: number): void { if (awake.delete(id) && awake.size === 0) native.post("system.awake", { on: false }); }
};

/** 同步返回上次的结果，同时向系统再问一次。用户在系统设置里改动后，下一次读取就是新的。 */
function permissions(): typeof native.start {
  void native.call<{ screenRecording: boolean; accessibility: boolean }>("system.permissions").then((now) => { Object.assign(native.start, now); }, () => undefined);
  return native.start;
}
export const systemPreferences = {
  getMediaAccessStatus: (kind: string): string => kind === "screen" && permissions().screenRecording ? "granted" : "denied",
  isTrustedAccessibilityClient: (): boolean => permissions().accessibility
};

/** 在界面进程里读写，返回 Promise。共用的代码用 await 取值，两种实现都适用。 */
export const clipboard = {
  readText: async (): Promise<string> => (await native.call<{ text: string }>("clipboard.read")).text,
  readImage: async (): Promise<NativeImage> => new NativeImage(Buffer.from((await native.call<{ image?: string }>("clipboard.read")).image ?? "", "base64")),
  writeText: (text: string): void => { native.post("clipboard.write", { text }); }
};

export const shell = { openExternal: async (url: string): Promise<void> => { await native.call("shell.external", { url }); } };
