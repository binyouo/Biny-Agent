/** 运行中状态文字每秒最多换一次：首次变化立即显示，之后一秒内的变化只在到期后显示最新一条。 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";

test("「思考中」占位后的第一条状态立即显示，之后每秒最多切换一次并跳过中间状态", async (t) => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><div id=\"root\"></div>", { pretendToBeVisual: true });
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ["window", "document", "Node", "Element", "HTMLElement"]) globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  // 时钟不从 0 开始，避免「从未切换」与「0 时刻切换过」混为一谈。
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
  t.after(() => { mock.timers.reset(); dom.window.close(); });

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useSteadyValue } = await import("../src/desktop/renderer/src/components/chat/useSteadyValue.js");
  function Probe({ text }: { text: string }): React.JSX.Element {
    return React.createElement("span", null, useSteadyValue(text, text));
  }
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  const show = async (text: string): Promise<string> => {
    await React.act(() => root.render(React.createElement(Probe, { text })));
    return container.textContent ?? "";
  };
  const advance = async (ms: number): Promise<string> => {
    await React.act(() => { mock.timers.tick(ms); });
    return container.textContent ?? "";
  };

  assert.equal(await show("思考中"), "思考中");
  mock.timers.tick(100);
  assert.equal(await show("正在检索记忆"), "正在检索记忆", "挂载后的第一次变化不被初始占位拖住");
  mock.timers.tick(300);
  assert.equal(await show("正在分析 Skill"), "正在检索记忆", "距上次切换还不满一秒");
  mock.timers.tick(200);
  assert.equal(await show("正在分析工具"), "正在检索记忆");
  assert.equal(await advance(499), "正在检索记忆");
  assert.equal(await advance(1), "正在分析工具", "到期只显示最新一条，跳过中间状态");

  assert.equal(await advance(1500), "正在分析工具");
  assert.equal(await show("读取 a.ts"), "读取 a.ts", "安静超过一秒后的变化立即显示");

  await React.act(() => root.unmount());
});
