import assert from "node:assert/strict";
import { test } from "node:test";
type Rgb = readonly [number, number, number];
type Rgba = readonly [number, number, number, number];

function rgba(value: string): Rgba {
  if (/^#[\da-f]{6}$/iu.test(value)) {
    const rgb = value.slice(1).match(/../gu)!.map(channel => Number.parseInt(channel, 16));
    return [rgb[0]!, rgb[1]!, rgb[2]!, 1];
  }
  const match = /^rgb\((\d+) (\d+) (\d+) \/ (\d+(?:\.\d+)?)%\)$/u.exec(value);
  assert.ok(match, `unsupported color: ${value}`);
  const channels = match.slice(1, 4).map(Number);
  const alpha = Number(match[4]) / 100;
  assert.ok(channels.every(channel => channel >= 0 && channel <= 255) && alpha >= 0 && alpha <= 1, value);
  return [channels[0]!, channels[1]!, channels[2]!, alpha];
}

function over(foreground: Rgba, background: Rgb): Rgb {
  return [0, 1, 2].map(index => foreground[index]! * foreground[3] + background[index]! * (1 - foreground[3])) as unknown as Rgb;
}

function contrast(foreground: Rgb, background: Rgb): number {
  const luminance = (rgb: Rgb): number => {
    const channels = rgb.map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test("semantic text contrast composes alpha over the actual opaque surface", () => {
  assert.deepEqual(over(rgba("rgb(0 188 125 / 10%)"), [255, 255, 255]), [229.5, 248.3, 242]);
  assert.deepEqual(over(rgba("rgb(251 44 54 / 0%)"), [36, 36, 36]), [36, 36, 36]);
  assert.deepEqual(over(rgba("rgb(251 44 54 / 100%)"), [36, 36, 36]), [251, 44, 54]);
  assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21);
  assert.equal(contrast([42, 42, 42], [42, 42, 42]), 1);
  for (const value of ["transparent", "rgb(0 0 0 / 101%)", "rgb(256 0 0 / 10%)", "#fff"]) {
    assert.throws(() => rgba(value), assert.AssertionError, `rejects ${value}`);
  }
});
