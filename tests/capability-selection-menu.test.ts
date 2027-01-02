import assert from "node:assert/strict";
import test from "node:test";
import { menuToolNames, shouldShowToolInCapabilityMenu } from "../src/presentation/capabilityVisibility.js";
import { createBrowserTools, type BrowserAutomationEndpoint } from "../src/tools/browser.js";
import { createBrowserRelayTools } from "../src/tools/browserRelay.js";
import { toolPresentation } from "../src/tools/presentation.js";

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
