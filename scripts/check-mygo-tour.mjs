// 独立于 Go 测试校验回放产物。即使测试被跳过或截图文件名变化，CI 也必须失败。
import assert from "node:assert/strict";
import path from "node:path";
import sharp from "sharp";

const root = process.env.BINY_MYGO_SHOTS;
assert.ok(root, "请指定 BINY_MYGO_SHOTS 回放目录");
const frames = new Map();
// 设置在自己的窗口里，尺寸是它的默认大小。
const settings = ["settings", "models", "skills", "mcp", "plugins", "browser"];
for (const name of ["chat", "command", "changes", "file", "tools", ...settings]) {
  const shot = sharp(path.join(root, `tour-${name}.png`));
  const { format, width, height } = await shot.metadata();
  assert.deepEqual([format, width, height], ["png", ...(settings.includes(name) ? [980, 740] : [1480, 920])], `${name} 回放截图尺寸或格式错误`);
  // 缩成小图，排除光标闪烁和个别像素波动。
  const pixels = await shot.resize(185, 115).removeAlpha().greyscale().raw().toBuffer();
  const edges = pixels.reduce((n, v, i) => n + Number(i % 185 !== 0 && Math.abs(v - pixels[i - 1]) > 10), 0);
  assert.ok(edges > 100, `${name} 回放画面为空或缺少内容`);
  for (const [previous, other] of frames) {
    const changed = pixels.reduce((n, v, i) => n + Number(Math.abs(v - other[i]) > 10), 0);
    assert.ok(changed > 100, `${previous} 与 ${name} 画面未切换`);
  }
  frames.set(name, pixels);
}
console.log(`已检查 ${frames.size} 张回放截图的尺寸、内容和页面切换`);
