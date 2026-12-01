import type { DesktopFontPreference } from "./protocol.js";

export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 32;
export const DEFAULT_FONT_SIZE = 13;
export const SYSTEM_FONT_FAMILY = "system";

export const DEFAULT_FONT_PREFERENCE: DesktopFontPreference = {
  family: SYSTEM_FONT_FAMILY,
  size: DEFAULT_FONT_SIZE
};

export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_FONT_SIZE;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size)));
}

export function normalizeFontPreference(value: unknown): DesktopFontPreference {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ...DEFAULT_FONT_PREFERENCE };
  const raw = value as Partial<DesktopFontPreference>;
  return {
    family: typeof raw.family === "string" && raw.family.length > 0 && raw.family.length <= 100 ? raw.family : SYSTEM_FONT_FAMILY,
    size: typeof raw.size === "number" ? clampFontSize(raw.size) : DEFAULT_FONT_SIZE
  };
}
