import assert from "node:assert/strict";
import { test } from "node:test";
import { permissionPresentation } from "../src/permission/presentation.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { PermissionDialog } from "../src/tui/components/dialogs.js";
import { setTheme } from "../src/tui/theme/index.js";

test("扩展说明和多行命令内容不被翻译替换破坏", () => {
  const command = "echo 'File: test'\necho done";
  const view = permissionPresentation({ tool: "Bash", actionType: "shell", command, details: `${command}\nSensitive command warning: executes sudo`, reason: "executes sudo" });
  assert.equal(view.details, "注意：以管理员权限执行");
  assert.equal(view.reason, undefined);
  assert.equal(permissionPresentation({ tool: "Bash", actionType: "shell", command: "echo", details: "echoes are documented here" }).details, "echoes are documented here");
  const details = '{"path":"File: test", "command":"executes sudo"}';
  assert.equal(permissionPresentation({ tool: "mcp_custom", actionType: "network", details }).details, details);
});

test("关键操作开关决定是否可以记住授权，TUI 不允许选择隐藏的会话授权", () => {
  const request = { tool: "Bash", toolName: "Bash", title: "", details: "sudo test", requireFullYes: true, actionType: "shell" as const, riskLevel: "critical" as const, sessionId: "s", projectRoot: "/tmp", command: "sudo test" };
  assert.equal(new PermissionManager({ mode: "ask", criticalAlwaysAsk: true }).evaluate(request).canRemember, false);
  assert.notEqual(new PermissionManager({ mode: "ask", criticalAlwaysAsk: false }).evaluate(request).canRemember, false);
  assert.notEqual(new PermissionManager({ mode: "ask" }).evaluate({ ...request, riskLevel: "medium" }).canRemember, false);
  setTheme("dark");
  const answers: string[] = [];
  const dialog = new PermissionDialog({ ...request, canRemember: false }, (choice) => answers.push(choice), () => undefined);
  assert.ok(!dialog.render(100).join("\n").includes("本会话允许"));
  dialog.handleInput("\u001B[B");
  dialog.handleInput("\r");
  assert.deepEqual(answers, ["deny"], "从允许一次向下应直接回到拒绝");
});
