import { builtInThemes, darkTheme } from "./palettes.js";
import {
  isThemeBgToken,
  themeBgTokens,
  themeColorTokens,
  type ColorToken,
  type ColorValue,
  type ThemeBg,
  type ThemeColor,
  type ThemeDefinition
} from "./tokens.js";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ColorMode = "truecolor" | "256color";

const thinkingTokens: Record<ThinkingLevel, ThemeColor> = {
  off: "thinkingOff",
  minimal: "thinkingMinimal",
  low: "thinkingLow",
  medium: "thinkingMedium",
  high: "thinkingHigh",
  xhigh: "thinkingXhigh",
  max: "thinkingMax"
};

const resetForeground = "\u001B[39m";
const resetBackground = "\u001B[49m";

export class Theme {
  readonly name: string;
  readonly mode: ColorMode;
  private readonly hex: Map<ColorToken, string>;
  private readonly ansi: Map<ColorToken, string>;

  constructor(definition: ThemeDefinition, mode: ColorMode = detectColorMode()) {
    this.name = definition.name;
    this.mode = mode;
    this.hex = resolveDefinition(definition);
    this.ansi = new Map();
    for (const [token, value] of this.hex) {
      this.ansi.set(token, isThemeBgToken(token) ? backgroundAnsi(value, mode) : foregroundAnsi(value, mode));
    }
  }

  fg(token: ThemeColor, text: string): string {
    const prefix = this.ansi.get(token) ?? "";
    return `${prefix}${text.replaceAll(resetForeground, prefix).replaceAll("\u001B[0m", `\u001B[0m${prefix}`)}${resetForeground}`;
  }

  bg(token: ThemeBg, text: string): string {
    const prefix = this.ansi.get(token) ?? "";
    return `${prefix}${text.replaceAll(resetBackground, prefix).replaceAll("\u001B[0m", `\u001B[0m${prefix}`)}${resetBackground}`;
  }

  bold(text: string): string {
    return `\u001B[1m${text}\u001B[22m`;
  }

  italic(text: string): string {
    return `\u001B[3m${text}\u001B[23m`;
  }

  underline(text: string): string {
    return `\u001B[4m${text}\u001B[24m`;
  }

  strikethrough(text: string): string {
    return `\u001B[9m${text}\u001B[29m`;
  }

  inverse(text: string): string {
    return `\u001B[7m${text}\u001B[27m`;
  }

  color(token: ColorToken): string {
    return this.hex.get(token) ?? (isThemeBgToken(token) ? "#000000" : "#ffffff");
  }

  thinkingBorder(level: ThinkingLevel | string | undefined): (text: string) => string {
    const token = thinkingTokens[(level ?? "off") as ThinkingLevel] ?? "thinkingOff";
    return (text: string) => this.fg(token, text);
  }
}

function resolveDefinition(definition: ThemeDefinition): Map<ColorToken, string> {
  const vars = definition.vars ?? {};
  const resolved = new Map<ColorToken, string>();
  for (const token of [...themeColorTokens, ...themeBgTokens]) {
    resolved.set(token, resolveColorValue(definition.colors[token], vars));
  }
  return resolved;
}

function resolveColorValue(value: ColorValue | undefined, vars: Record<string, ColorValue>, depth = 0): string {
  if (value === undefined) return "#ffffff";
  if (typeof value === "number") return ansi256ToHex(value);
  if (value.startsWith("#")) return normalizeHex(value);
  if (depth > 8) return "#ffffff";
  const referenced = vars[value];
  if (referenced === undefined) return "#ffffff";
  return resolveColorValue(referenced, vars, depth + 1);
}

function normalizeHex(value: string): string {
  const hex = value.slice(1);
  if (hex.length === 3) {
    return `#${[...hex].map((char) => `${char}${char}`).join("")}`.toLowerCase();
  }
  if (hex.length !== 6 || !/^[0-9a-f]{6}$/i.test(hex)) return "#ffffff";
  return `#${hex.toLowerCase()}`;
}

function hexToRgb(hex: string): { red: number; green: number; blue: number } {
  return {
    red: Number.parseInt(hex.slice(1, 3), 16),
    green: Number.parseInt(hex.slice(3, 5), 16),
    blue: Number.parseInt(hex.slice(5, 7), 16)
  };
}

function foregroundAnsi(hex: string, mode: ColorMode): string {
  const { red, green, blue } = hexToRgb(hex);
  return mode === "truecolor"
    ? `\u001B[38;2;${String(red)};${String(green)};${String(blue)}m`
    : `\u001B[38;5;${String(rgbToAnsi256(red, green, blue))}m`;
}

function backgroundAnsi(hex: string, mode: ColorMode): string {
  const { red, green, blue } = hexToRgb(hex);
  return mode === "truecolor"
    ? `\u001B[48;2;${String(red)};${String(green)};${String(blue)}m`
    : `\u001B[48;5;${String(rgbToAnsi256(red, green, blue))}m`;
}

const cubeValues = [0, 95, 135, 175, 215, 255] as const;

const baseAnsiHex = [
  "#000000", "#800000", "#008000", "#808000", "#000080", "#800080", "#008080", "#c0c0c0",
  "#808080", "#ff0000", "#00ff00", "#ffff00", "#0000ff", "#ff00ff", "#00ffff", "#ffffff"
] as const;

export function ansi256ToHex(index: number): string {
  const clamped = Math.min(255, Math.max(0, Math.round(index)));
  const base = baseAnsiHex[clamped];
  if (base) return base;
  if (clamped >= 232) {
    const gray = 8 + (clamped - 232) * 10;
    return rgbToHex(gray, gray, gray);
  }
  const offset = clamped - 16;
  const red = cubeValues[Math.floor(offset / 36)] ?? 0;
  const green = cubeValues[Math.floor(offset / 6) % 6] ?? 0;
  const blue = cubeValues[offset % 6] ?? 0;
  return rgbToHex(red, green, blue);
}

export function rgbToAnsi256(red: number, green: number, blue: number): number {
  const cubeIndex = (channel: number): number => {
    let best = 0;
    let bestDistance = Infinity;
    for (let index = 0; index < cubeValues.length; index += 1) {
      const distance = Math.abs(channel - (cubeValues[index] ?? 0));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    return best;
  };
  const cube = 16 + 36 * cubeIndex(red) + 6 * cubeIndex(green) + cubeIndex(blue);
  const cubeHex = ansi256ToHex(cube);
  const cubeRgb = hexToRgb(cubeHex);
  const cubeDistance = squaredDistance(red, green, blue, cubeRgb.red, cubeRgb.green, cubeRgb.blue);

  const average = (red + green + blue) / 3;
  const grayIndex = Math.min(23, Math.max(0, Math.round((average - 8) / 10)));
  const grayValue = 8 + grayIndex * 10;
  const grayDistance = squaredDistance(red, green, blue, grayValue, grayValue, grayValue);

  return grayDistance < cubeDistance ? 232 + grayIndex : cube;
}

function squaredDistance(
  red: number,
  green: number,
  blue: number,
  otherRed: number,
  otherGreen: number,
  otherBlue: number
): number {
  return (red - otherRed) ** 2 + (green - otherGreen) ** 2 + (blue - otherBlue) ** 2;
}

function rgbToHex(red: number, green: number, blue: number): string {
  return `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

export function detectColorMode(env: NodeJS.ProcessEnv = process.env): ColorMode {
  const colorterm = (env.COLORTERM ?? "").toLowerCase();
  if (colorterm.includes("truecolor") || colorterm.includes("24bit")) return "truecolor";
  const term = (env.TERM ?? "").toLowerCase();
  if (term.includes("truecolor") || term.includes("direct")) return "truecolor";
  if (env.TERM_PROGRAM === "iTerm.app" || env.TERM_PROGRAM === "WezTerm" || env.TERM_PROGRAM === "ghostty") {
    return "truecolor";
  }
  return "256color";
}

let activeTheme = new Theme(darkTheme);
const themeListeners = new Set<() => void>();

export function getTheme(): Theme {
  return activeTheme;
}

export function setTheme(name: string): Theme {
  activeTheme = new Theme(Object.hasOwn(builtInThemes, name) ? builtInThemes[name]! : darkTheme);
  for (const listener of themeListeners) listener();
  return activeTheme;
}

export function setThemeDefinition(definition: ThemeDefinition): Theme {
  activeTheme = new Theme(definition);
  for (const listener of themeListeners) listener();
  return activeTheme;
}

export function onThemeChange(listener: () => void): () => void {
  themeListeners.add(listener);
  return () => themeListeners.delete(listener);
}

export function availableThemes(): string[] {
  return Object.keys(builtInThemes);
}

export function colorToken(token: ColorToken): string {
  return activeTheme.color(token);
}
