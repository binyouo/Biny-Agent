import type { PermissionManager } from "../permission/PermissionManager.js";
import type { SubagentAccessMode } from "./SubagentTaskManager.js";

export function subagentAccessMode(permissionManager: PermissionManager): SubagentAccessMode {
  return permissionManager.getStatus().mode === "read-only" ? "read-only" : "workspace";
}
