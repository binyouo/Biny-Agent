/**
 * 交互式授权动作到最小稳定范围的映射与用户可读描述。
 *
 * 该模块只依赖类型，桌面 renderer 可以复用而不会把 Node 权限管理实现带进浏览器 bundle。
 */
import type { PermissionGrantScope, PermissionRequestContext } from "./PermissionManager.js";

export function permissionScopeForAlways(
  request: Pick<PermissionRequestContext, "command" | "targetPath" | "secondaryTargetPath">
): Exclude<PermissionGrantScope, "once"> {
  return request.command || request.secondaryTargetPath ? "command" : request.targetPath ? "path" : "tool";
}

export function permissionScopeDescription(
  request: Partial<Pick<PermissionRequestContext, "toolName" | "command" | "targetPath" | "secondaryTargetPath">> & { tool?: string; actionType?: string }
): string {
  const scope = permissionScopeForAlways(request);
  if (scope === "command") {
    if (request.secondaryTargetPath) return "仅记住本会话中此精确文件移动操作";
    return "仅记住本会话中此精确命令";
  }
  if (scope === "path" && request.targetPath) {
    return request.actionType === "delete"
      ? "仅记住本会话中删除此路径的授权"
      : "仅记住本会话中修改此路径（不含删除）";
  }
  const toolName = request.toolName ?? request.tool ?? "该工具";
  return `记住本会话中 ${toolName} 工具的全部调用（任意参数）`;
}
