import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 原生图标在 1024 透明画布内放 824 底板，四边各留 100；底板用系统的连续曲率圆角并带模板投影，
// Dock 里与其他应用的大小、轮廓一致。
const squircle = (size: number, r: number): string => {
  const [a, b, c, d, e, f, g] = [1.52866483, 1.08849323, 0.86840701, 0.63149379, 0.074911, 0.37282383, 0.16905899];
  // 右上角三段贝塞尔，坐标为（距右边, 距上边）÷ r，再映射到四个角
  const corner = [[a, 0], [b, 0], [c, 0], [d, e], [f, g], [g, f], [e, d], [0, c], [0, b], [0, a]];
  const maps = [
    (u: number, v: number) => [size - u, v], (u: number, v: number) => [size - v, size - u],
    (u: number, v: number) => [u, size - v], (u: number, v: number) => [v, u],
  ];
  return maps.map((map, index) => {
    const [start, ...rest] = corner.map(([u, v]) => map(u * r, v * r).map((n) => n.toFixed(2)).join(","));
    return `${index === 0 ? "M" : "L"}${start} C${rest.slice(0, 3).join(" ")} C${rest.slice(3, 6).join(" ")} C${rest.slice(6).join(" ")}`;
  }).join(" ") + " Z";
};
const tileSvg = (fill: string): Buffer => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="824" height="824"><path d="${squircle(824, 185)}" fill="${fill}"/></svg>`);
async function renderIcon(filename: string): Promise<Buffer> {
  const tile = await sharp(path.join(root, "build", filename)).resize(824, 824)
    .composite([{ input: tileSvg("white"), blend: "dest-in" }]).png().toBuffer();
  const shadow = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: "#00000000" } })
    .composite([{ input: tileSvg("black"), left: 100, top: 110 }]).png().toBuffer();
  const blurred = await sharp(shadow).blur(12).linear([1, 1, 1, 0.3], [0, 0, 0, 0]).png().toBuffer();
  return await sharp(blurred).composite([{ input: tile, left: 100, top: 100 }]).png().toBuffer();
}
const master = await renderIcon("icon-source.png");
// 缩到 64px 及以下时细线和高光会发糊，按尺寸补一道锐化。
const shrink = (input: string | Buffer, size: number): sharp.Sharp => {
  const resized = sharp(input).resize(size, size, { kernel: "lanczos3" });
  return size <= 64 ? resized.sharpen({ sigma: size <= 32 ? 0.5 : 0.7 }) : resized;
};
const png = async (size: number): Promise<Buffer> => await shrink(master, size).png().toBuffer();
await writeFile(path.join(root, "build/icon-master.png"), master);
const source = path.join(root, "build/icon-source.png");
await shrink(source, 64).png().toFile(path.join(root, "src/desktop/renderer/public/favicon.png"));
await shrink(source, 256).png().toFile(path.join(root, "src/desktop/renderer/src/assets/app-icon.png"));

const chunks: Buffer[] = [];
for (const [kind, size] of [["icp4", 16], ["icp5", 32], ["icp6", 64], ["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024]] as const) {
  const data = await png(size);
  const header = Buffer.alloc(8);
  header.write(kind);
  header.writeUInt32BE(8 + data.length, 4);
  chunks.push(header, data);
}
const icnsHeader = Buffer.alloc(8);
icnsHeader.write("icns");
icnsHeader.writeUInt32BE(8 + chunks.reduce((total, chunk) => total + chunk.length, 0), 4);
await writeFile(path.join(root, "build/icon.icns"), Buffer.concat([icnsHeader, ...chunks]));

const sizes = [16, 24, 32, 48, 64, 128, 256];
const icoHeader = Buffer.alloc(6 + sizes.length * 16);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(sizes.length, 4);
const images: Buffer[] = [];
let offset = icoHeader.length;
for (const [index, size] of sizes.entries()) {
  const data = await png(size);
  const entry = 6 + index * 16;
  icoHeader[entry] = size === 256 ? 0 : size;
  icoHeader[entry + 1] = size === 256 ? 0 : size;
  icoHeader.writeUInt16LE(1, entry + 4);
  icoHeader.writeUInt16LE(32, entry + 6);
  icoHeader.writeUInt32LE(data.length, entry + 8);
  icoHeader.writeUInt32LE(offset, entry + 12);
  images.push(data);
  offset += data.length;
}
await writeFile(path.join(root, "build/icon.ico"), Buffer.concat([icoHeader, ...images]));
console.log("Generated Biny PNG, ICNS, ICO and favicon.");
