import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
const context = vm.createContext({ URL }, { codeGeneration: { strings: false, wasm: false } });
function filename(src: string, alt: string): string {
  context.src = src; context.alt = alt;
  const result: unknown = vm.runInContext("imageFilename(src, alt)", context, { timeout: 1_000 });
  assert.equal(typeof result, "string");
  return result as string;
}
const cases: readonly (readonly [string, string, string, string])[] = [
  ["leading-dot compatible name", "png", ".png", ".png"],
  ["exact 80-character stem", "png", "a".repeat(80) + ".png", "a".repeat(80) + ".png"],
  ["unknown MIME behavior retained", "custom", "diagram.custom", "diagram.custom.custom"],
  ["x-icon substring not remapped", "x-icon-extra", "favicon", "favicon.x-icon-extra"],
  ["local PNG basename", "png", "chart.png", "chart.png"],
  ["GIF basename", "gif", "animation.gif", "animation.gif"],
  ["JPEG alias", "jpeg", "photo.jpeg", "photo.jpeg"],
  ["JPG basename", "jpeg", "photo.jpg", "photo.jpg"],
  ["JPG MIME JPEG alias", "jpg", "photo.jpeg", "photo.jpeg"],
  ["uppercase compatible extension", "png", "chart.PNG", "chart.PNG"],
  ["mixed case JPEG alias", "jpeg", "photo.JpEg", "photo.JpEg"],
  ["SVG basename", "svg+xml", "diagram.svg", "diagram.svg"],
  ["WebP basename", "webp", "photo.webp", "photo.webp"],
  ["AVIF basename", "avif", "photo.avif", "photo.avif"],
  ["BMP basename", "bmp", "photo.bmp", "photo.bmp"],
  ["ICO basename", "x-icon", "favicon.ico", "favicon.ico"],
  ["ICO descriptive label", "x-icon", "favicon", "favicon.ico"],
  ["ICO empty label", "x-icon", "", "image.ico"],
  ["ordinary descriptive label", "png", "Quarterly chart", "Quarterly chart.png"],
  ["Unicode descriptive label", "png", "季度图表", "季度图表.png"],
  ["empty fallback", "png", "", "image.png"],
  ["empty JPEG fallback", "jpeg", "", "image.jpg"],
  ["empty SVG fallback", "svg+xml", "", "image.svg"],
  ["mismatched extension retained", "png", "photo.gif", "photo.gif.png"],
  ["mismatched ordinary dotted label", "gif", "chart.v2", "chart.v2.gif"],
  ["matching extension before stem truncation", "png", "a".repeat(81) + ".png", "a".repeat(80) + ".png"],
  ["matching extension crosses old cutoff", "png", "a".repeat(78) + ".png", "a".repeat(78) + ".png"],
  ["JPEG alias keeps full suffix", "jpeg", "a".repeat(81) + ".JPEG", "a".repeat(80) + ".JPEG"],
  ["descriptive label budget unchanged", "gif", "a".repeat(81), "a".repeat(80) + ".gif"],
  ["mismatched budget unchanged", "gif", "a".repeat(78) + ".png", "a".repeat(78) + ".p.gif"],
  ["MIME case output is not normalized", "JPEG", "photo", "photo.JPEG"],
  ["SVG MIME case output is not normalized", "SVG+XML", "diagram", "diagram.SVG+XML"]
];
for (const [name, mime, alt, expected] of cases) {
  test(name, () => assert.equal(filename(`data:image/${mime};base64,AAAA`, alt), expected));
}
for (const [name, src, alt, expected] of [
  ["URL basename overrides alt", "https://example.com/original.gif", "different.png", "original.gif"],
  ["URL query and fragment ignored", "https://example.com/photo.png?version=2#preview", "chart", "photo.png"],
  ["URL encoded spaces", "https://example.com/team%20photo.jpg", "chart", "team photo.jpg"],
  ["URL case preserved", "https://example.com/PHOTO.JPEG", "chart", "PHOTO.JPEG"],
  ["URL ICO precedence", "https://example.com/favicon.ico", "chart.png", "favicon.ico"],
  ["extensionless URL fallback", "https://example.com/image?id=4", "chart", "chart.png"],
  ["extensionless URL compatible alt", "https://example.com/image?id=4", "chart.png", "chart.png"],
  ["empty URL label fallback", "https://example.com/image", "", "image.png"]
] as const) test(name, () => assert.equal(filename(src, alt), expected));
