import { existsSync } from "node:fs";
import path from "node:path";

export interface OverlayRect { x: number; y: number; width: number; height: number }
export interface OverlayPoint { x: number; y: number }
export interface OcrLine { text: string; rect: OverlayRect }

export const ACCESSIBILITY_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

export const PERMISSION_OVERLAY_WIDTH = 520;
export const PERMISSION_OVERLAY_HEIGHT = 76;
const MARGIN = 8;

export function overlayBounds(rect: OverlayRect, workArea: OverlayRect): OverlayRect {
  const x = Math.round(rect.x + rect.width / 2 - PERMISSION_OVERLAY_WIDTH / 2);
  const below = Math.round(rect.y + rect.height + MARGIN);
  return {
    x: Math.max(workArea.x + MARGIN, Math.min(x, workArea.x + workArea.width - PERMISSION_OVERLAY_WIDTH - MARGIN)),
    y: Math.max(workArea.y + MARGIN, Math.min(below, workArea.y + workArea.height - PERMISSION_OVERLAY_HEIGHT - MARGIN)),
    width: PERMISSION_OVERLAY_WIDTH,
    height: PERMISSION_OVERLAY_HEIGHT
  };
}

export function parseOcrLines(output: string): OcrLine[] {
  const lines: OcrLine[] = [];
  for (const raw of output.split("\n")) {
    const tab = raw.indexOf("\t");
    if (tab < 0) continue;
    const parts = raw.slice(0, tab).split(",").map(Number);
    if (parts.length !== 4 || parts.some(value => !Number.isFinite(value))) continue;
    const text = raw.slice(tab + 1).trim();
    if (!text) continue;
    lines.push({ text, rect: { x: parts[0]!, y: parts[1]!, width: parts[2]!, height: parts[3]! } });
  }
  return lines;
}

export function findTargetRow(lines: OcrLine[], appName: string): OverlayRect | undefined {
  const wanted = appName.trim();
  const byApp = wanted ? lines.find(line => line.text.toLowerCase().includes(wanted.toLowerCase())) : undefined;
  const byTitle = lines.find(line => /辅助功能|accessibility/i.test(line.text));
  const hit = byApp ?? byTitle;
  if (!hit) return undefined;
  const height = Math.max(hit.rect.height, 22) * 2.2;
  return { x: hit.rect.x, y: hit.rect.y - height / 3, width: hit.rect.width, height };
}

export function nativeDirFor(workerPath: string): string {
  const fromWorker = path.dirname(workerPath);
  return fromWorker.endsWith(path.join("Contents", "MacOS"))
    ? path.resolve(fromWorker, "..", "..", "..")
    : fromWorker;
}

export function resolveOcrBinary(workerPath: string, cwd = process.cwd()): string | undefined {
  const candidates = [path.join(nativeDirFor(workerPath), "activity-ocr"), path.join(cwd, "out", "native", "activity-ocr")];
  return candidates.find(candidate => existsSync(candidate));
}
