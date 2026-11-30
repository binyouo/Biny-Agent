import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("preview window presents a live 3fps surface with takeover controls", async () => {
  const source = await readFile(new URL("../src/desktop/electron/main/ComputerPreviewWindow.ts", import.meta.url), "utf8");
  assert.match(source, /3fps/, "预览窗必须说明它是连续画面，而不是只在动作后刷新一帧");
  assert.doesNotMatch(source, /动作后更新/, "旧的「动作后更新」语义与 3fps 帧泵矛盾");
  for (const control of ["pause", "takeover", "stop"]) {
    assert.match(source, new RegExp(`biny-computer:${control}`), `预览窗必须保留 ${control} 出口，用户随时能夺回控制权`);
  }
  assert.match(source, /img id="frame"/, "帧位必须存在，否则帧泵无处落图");
  assert.match(source, /Activity 暂停截图/, "预览开启时 Activity 必须让出截图通道");
  assert.match(source, /focusable: true/, "浮窗须支持用户主动聚焦后的键盘操作");
  assert.match(source, /vibrancy: "hud"/, "预览窗要用 HUD 材质");
  assert.match(source, /backgroundColor: "#1c1c1e"/, "窗口底色保持深色");
  assert.doesNotMatch(source, /body\{margin:0;background:#2/, "页面不能铺不透明底色，那会把材质盖掉");
});
