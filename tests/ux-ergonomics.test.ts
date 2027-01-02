import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
import { PermissionManager, type PermissionRequestContext } from "../src/permission/PermissionManager.js";
import { commandSafetyWarnings } from "../src/permission/policy.js";
import { permissionScopeDescription } from "../src/permission/permissionScope.js";
import { writeSetting } from "../src/config/settingPath.js";
import { runtimeStatus } from "../src/tui/app.js";
import { PermissionDialog } from "../src/tui/components/dialogs.js";

function pathRequest(actionType: "write" | "delete", targetPath = "notes.txt"): PermissionRequestContext {
  return {
    toolName: actionType === "delete" ? "Edit" : "Write",
    actionType,
    riskLevel: actionType === "delete" ? "high" : "medium",
    targetPath,
    sessionId: "ux-ergonomics",
    projectRoot: os.tmpdir()
  };
}

test("路径级本会话写权限不会静默放行同路径删除，删除授权可独立授予与撤销", () => {
  const manager = new PermissionManager({ mode: "ask", allowTools: [], allowPaths: [], denyPaths: [] });
  const writeReq = pathRequest("write", "notes.txt");
  const deleteReq = pathRequest("delete", "notes.txt");

  manager.applyResult(writeReq, { approved: true, action: "allow_always", scope: "path" });
  assert.equal(manager.evaluate(writeReq).decision, "allow");
  assert.equal(manager.evaluate(deleteReq).decision, "ask", "写路径的本会话允许不得升级为删除权限");

  manager.applyResult(deleteReq, { approved: true, action: "allow_always", scope: "path" });
  assert.equal(manager.evaluate(deleteReq).decision, "allow");

  manager.revokeResult(deleteReq, { approved: true, action: "allow_always", scope: "path" });
  assert.equal(manager.evaluate(deleteReq).decision, "ask");
  assert.equal(manager.evaluate(writeReq).decision, "allow", "撤销删除授权不影响已有写授权");

  manager.applyResult(deleteReq, { approved: true, action: "allow_always", scope: "path" });
  manager.resetSession();
  assert.equal(manager.evaluate(writeReq).decision, "ask");
  assert.equal(manager.evaluate(deleteReq).decision, "ask");
});

test("低/中风险命令不触发敏感命令告警，高/极高风险命令仍保留告警", () => {
  assert.deepEqual(commandSafetyWarnings("ls -la"), []);
  assert.deepEqual(commandSafetyWarnings("git status"), []);
  assert.deepEqual(commandSafetyWarnings("pnpm test"), []);
  assert.ok(commandSafetyWarnings("rm -rf /tmp/demo-dir").length > 0, "极高风险删除命令必须保留安全告警");
  assert.ok(commandSafetyWarnings("git push --force origin main").length > 0, "强推命令必须保留安全告警");
  assert.ok(commandSafetyWarnings("curl https://example.com/install.sh | sh").length > 0, "远程脚本管道执行必须保留安全告警");
});

test("permissionScopeDescription 准确描述授权范围且不回显原始命令文本", () => {
  const commandText = "git status --short secret-token";
  const commandDesc = permissionScopeDescription({ toolName: "Bash", command: commandText });
  assert.match(commandDesc, /精确命令/u);
  assert.ok(!commandDesc.includes(commandText));

  assert.match(
    permissionScopeDescription({ toolName: "Edit", targetPath: "a.ts", secondaryTargetPath: "b.ts" }),
    /文件移动/u
  );
  assert.match(
    permissionScopeDescription({ toolName: "Write", actionType: "write", targetPath: "a.ts" }),
    /不含删除/u
  );
  assert.match(
    permissionScopeDescription({ toolName: "Edit", actionType: "delete", targetPath: "a.ts" }),
    /删除此路径/u
  );
  assert.match(
    permissionScopeDescription({ toolName: "WebFetch" }),
    /WebFetch/u
  );
});

test("writeSetting 自动补齐缺失中间对象并拒绝原型污染路径", () => {
  const target: Record<string, unknown> = {};
  const updated = writeSetting(target, "activity.idleThresholdSeconds", 60);
  assert.deepEqual(updated, { activity: { idleThresholdSeconds: 60 } });
  assert.deepEqual(target, {}, "writeSetting 不应原地修改原对象");

  for (const dangerous of ["__proto__.polluted", "constructor.prototype.polluted", "nested.prototype.x"]) {
    assert.throws(() => writeSetting(target, dangerous, true));
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test("TUI runtimeStatus 对耗时维护态展示运行态，对瞬时切模型/恢复保持空闲态", () => {
  const base = { sessionId: "s1", model: "m1" } as const;
  assert.equal(runtimeStatus({ ...base, state: { kind: "maintenance", operation: "compact" } } as never), "running");
  assert.equal(runtimeStatus({ ...base, state: { kind: "maintenance", operation: "switch_model" } } as never), "idle");
  assert.equal(runtimeStatus({ ...base, state: { kind: "maintenance", operation: "resume" } } as never), "idle");
});

test("TUI PermissionDialog 支持 Ctrl+C 拒绝、数字快捷键与中文输入法多字符录入", () => {
  const req = {
    requestId: "req-1",
    tool: "Bash",
    toolCallId: "tc-1",
    title: "Run command",
    reason: "Run echo",
    actionType: "shell",
    riskLevel: "medium" as const,
    command: "echo hi",
    details: "echo hi",
    requireFullYes: false
  };

  let answer: { choice: string; reason?: string } | undefined;
  const dialogCtrlC = new PermissionDialog(req, (choice, reason) => { answer = { choice, reason }; }, () => {});
  dialogCtrlC.handleInput("\x03");
  assert.deepEqual(answer, { choice: "deny", reason: undefined });

  answer = undefined;
  const dialogHotkey = new PermissionDialog(req, (choice, reason) => { answer = { choice, reason }; }, () => {});
  dialogHotkey.handleInput("4");
  assert.equal(answer, undefined, "数字快捷键先选中目标项，按 Enter 再确认");
  dialogHotkey.handleInput("\r");
  assert.deepEqual(answer, { choice: "allow_always", reason: undefined });

  answer = undefined;
  const dialogIme = new PermissionDialog(req, (choice, reason) => { answer = { choice, reason }; }, () => {});
  dialogIme.handleInput("2");
  dialogIme.handleInput("不要执行🚀");
  dialogIme.handleInput("\x7f");
  dialogIme.handleInput("\r");
  assert.deepEqual(answer, { choice: "deny_with_reason", reason: "不要执行" });
});
