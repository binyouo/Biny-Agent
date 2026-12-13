import assert from "node:assert/strict";
import test from "node:test";
import { applyCapabilityNames, groupSelectionState, setMcpServersEnabled, toggleCapabilityName } from "../src/desktop/renderer/src/components/composer/capabilitySelectionLogic.js";
import { skillSelectionCount, toolSelectionCount } from "../src/desktop/renderer/src/components/composer/capabilitySelectionView.js";
import { menuToolNames, shouldShowToolInCapabilityMenu } from "../src/desktop/renderer/src/components/composer/capabilityVisibility.js";
import { createBrowserTools, type BrowserAutomationEndpoint } from "../src/tools/browser.js";
import { createBrowserRelayTools } from "../src/tools/browserRelay.js";
import { toolPresentation } from "../src/tools/presentation.js";

const tools = ["Read", "Write", "WebSearch"];

test("runtime discovery and recall helpers are not user-selectable capabilities", () => {
  for (const name of ["ToolSearch", "search_history", "save_memory", "recall_memory", "read_checkpoint_evidence", "skill_lookup"]) {
    assert.equal(shouldShowToolInCapabilityMenu({ name, source: "builtin" }), false, name);
  }
  for (const name of ["Glob", "Grep", "Read", "Bash", "WebSearch"]) {
    assert.equal(shouldShowToolInCapabilityMenu({ name, source: "builtin" }), true, name);
  }
  for (const name of ["BrowserClose", "BrowserTabFloat", "BrowserListProfiles", "BrowserProfileHistory", "BrowserViewport", "BrowserEval", "BrowserCDP", "BrowserClipboardRead", "BrowserClipboardWrite", "BrowserDialogStatus", "BrowserDialogRespond", "BrowserDialogAutoReply"]) {
    assert.equal(shouldShowToolInCapabilityMenu({ name, source: "builtin" }), false, name);
  }
});

test("内置浏览器与 Chrome 工具不进菜单，但保留分组和中文说明供活动记录展示", () => {
  const tools = [...createBrowserTools({} as BrowserAutomationEndpoint), ...createBrowserRelayTools()];
  for (const tool of tools) {
    assert.equal(shouldShowToolInCapabilityMenu({ name: tool.name, source: "builtin", exposure: tool.exposure }), false, tool.name);
  }
  for (const name of ["BrowserOpen", "ChromeRelayOpen"]) {
    const presentation = toolPresentation(name);
    assert.ok(presentation?.group, `${name} group`);
    assert.match(presentation.detail ?? "", /^[^A-Za-z].*。$/u, `${name} detail`);
  }
  for (const name of ["BrowserDOMSnapshot", "BrowserDOMAction", "BrowserLocatorRead", "BrowserLocatorAction", "BrowserCUA"]) {
    assert.ok(tools.some((tool) => tool.name === name), name);
    assert.equal(shouldShowToolInCapabilityMenu({ name, source: "builtin" }), false, name);
  }
});

test("菜单只列四组内置工具，按网络、文件、Shell、规划的顺序", () => {
  const catalog = ["Bash", "Read", "WebSearch", "BrowserOpen", "Task", "ComputerAction", "recall_memory"].map((name) => ({ name, description: name, source: "builtin" as const }));
  assert.deepEqual(menuToolNames(catalog, []), ["Read", "Bash", "WebSearch", "Task"]);
});

test("自动模式下勾选一项只保留这一项", () => {
  assert.deepEqual(toggleCapabilityName("auto", "Write", tools), ["Write"]);
});

test("取消最后一项停在空名单，等同全不选", () => {
  assert.deepEqual(toggleCapabilityName(["Read"], "Read", tools), []);
  assert.deepEqual(applyCapabilityNames(["Read"], ["Read"], tools, false), []);
});

test("全部与不使用默认值在逐项操作前展开成名单，并按菜单顺序排列", () => {
  assert.deepEqual(toggleCapabilityName("all", "Write", tools), ["Read", "WebSearch"]);
  assert.deepEqual(applyCapabilityNames("none", ["WebSearch", "Read"], tools, true), ["Read", "WebSearch"]);
});

test("分组勾选状态区分全选、部分和未选", () => {
  assert.equal(groupSelectionState(["Read", "Write"], ["Read", "Write"]), "all");
  assert.equal(groupSelectionState(["Read"], ["Read", "Write"]), "some");
  assert.equal(groupSelectionState([], ["Read", "Write"]), "none");
  assert.equal(groupSelectionState("all", ["Read"]), "all");
});

test("关闭 MCP 服务器时移除它的工具，保留其他选择", () => {
  const selection = { tools: ["Read", "github__search", "linear__list"], mcpServers: ["github", "linear"] };
  assert.deepEqual(setMcpServersEnabled(selection, ["github"], false, ["github__search"], ["Read", "github__search", "linear__list"]),
    { tools: ["Read", "linear__list"], mcpServers: ["linear"] });
  assert.deepEqual(setMcpServersEnabled({ tools: "all", mcpServers: ["github"] }, ["github"], false, ["github__search"], ["Read", "github__search"]),
    { tools: ["Read"], mcpServers: [] });
  assert.deepEqual(setMcpServersEnabled({ tools: "auto", mcpServers: [] }, ["github"], true, ["github__search"], ["Read"]),
    { tools: "auto", mcpServers: ["github"] });
});

test("按钮与页签计数：工具含已开启的 MCP 服务器，自动按 0 计", () => {
  assert.equal(toolSelectionCount("auto", ["github"], tools), 0);
  assert.equal(toolSelectionCount(["Read"], ["github"], tools), 2);
  assert.equal(toolSelectionCount("all", [], tools), 3);
  assert.equal(skillSelectionCount("auto", ["a", "b"]), 0);
  assert.equal(skillSelectionCount(["a"], ["a", "b"]), 1);
});

for (const exposure of ["hidden", "model-only"] as const) {
  test(`${exposure} tools cannot become user-selectable through a third-party name`, () => {
    assert.equal(shouldShowToolInCapabilityMenu({ name: "extension_helper", source: "plugin", exposure }), false);
  });
}

test("session controls stay outside the per-message capability selector", () => {
  for (const name of ["exec", "run_script", "GoalGet", "GoalUpdate", "PlanDraft", "TaskStatus"]) {
    assert.equal(shouldShowToolInCapabilityMenu({ name, source: "builtin" }), false, name);
  }
});
