import assert from "node:assert/strict";
import { test } from "node:test";
import { darkTheme, lightTheme } from "../src/tui/theme/palettes.js";
import { Theme } from "../src/tui/theme/theme.js";

function contrast(foreground: string, background: string, surface = "#ffffff"): number {
  const rgba = (value: string): readonly [number, number, number, number] => {
    if (/^#[\da-f]{6}$/iu.test(value)) {
      const channels = value.slice(1).match(/../gu)!.map(channel => Number.parseInt(channel, 16));
      return [channels[0]!, channels[1]!, channels[2]!, 1];
    }
    const match = /^rgb\((\d+) (\d+) (\d+) \/ (\d+(?:\.\d+)?)%\)$/u.exec(value);
    assert.ok(match, `unsupported color: ${value}`);
    const channels = match.slice(1, 4).map(Number);
    const alpha = Number(match[4]) / 100;
    assert.ok(channels.every(channel => channel >= 0 && channel <= 255) && alpha >= 0 && alpha <= 1, value);
    return [channels[0]!, channels[1]!, channels[2]!, alpha];
  };
  const over = (front: readonly number[], back: readonly number[]): number[] =>
    [0, 1, 2].map(index => front[index]! * front[3]! + back[index]! * (1 - front[3]!));
  const backing = rgba(surface);
  assert.equal(backing[3], 1, "contrast requires an opaque backing surface");
  const renderedBackground = over(rgba(background), backing);
  const renderedForeground = over(rgba(foreground), renderedBackground);
  const luminance = (rgb: readonly number[]): number => {
    const channels = rgb.map((channel) => {
      const component = channel / 255;
      return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
    });
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  };
  const first = luminance(renderedForeground);
  const second = luminance(renderedBackground);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test("contrast calculation composes transparent colors over an opaque surface", () => {
  assert.equal(contrast("#000000", "rgb(0 188 125 / 0%)", "#ffffff"), 21);
  assert.equal(contrast("#ffffff", "rgb(0 188 125 / 0%)", "#000000"), 21);
  assert.equal(contrast("rgb(0 0 0 / 0%)", "#ffffff"), 1);
  assert.ok(Math.abs(contrast("#000000", "rgb(0 0 0 / 50%)") - 5.280822809644651) < 1e-12);
  for (const value of ["#fff", "transparent", "rgb(256 0 0 / 10%)", "rgb(0 0 0 / 101%)"]) {
    assert.throws(() => contrast("#000000", value), assert.AssertionError, value);
  }
  assert.throws(() => contrast("#000000", "#ffffff", "rgb(0 0 0 / 50%)"), /opaque backing surface/u);
});

test("terminal UI palettes share the neutral surfaces and emphasis family", () => {
  for (const [definition, page, surface, accent, selected] of [
    [lightTheme, "#f5f5f5", "#f0f0f0", "#0f5fa8", "#e9e9e9"],
    [darkTheme, "#1a1a1a", "#242424", "#74b6fb", "#343434"]
  ] as const) {
    const terminal = new Theme(definition, "truecolor");
    assert.equal(definition.export?.pageBg, page);
    assert.equal(terminal.color("userMessageBg"), surface);
    assert.equal(terminal.color("accent"), accent);
    assert.equal(terminal.color("selectedBg"), selected);
  }
});
