import type { PermissionResult } from "../../permission/PermissionManager.js";
import { permissionScopeForAlways } from "../../permission/permissionScope.js";
import type { AgentPermissionEventRequest } from "../../runtime/agentEvents.js";
import type { BridgeInput } from "./protocol.js";

/** 界面上的三种决定换成权限系统的结果。始终允许只记住这次请求对应的最小范围。 */
export function permissionDecision(
  { decision, message, confirmation }: Pick<BridgeInput<"permission.resolve">, "decision" | "message" | "confirmation">,
  request: AgentPermissionEventRequest | undefined
): PermissionResult {
  if (decision === "deny") return { approved: false, action: message ? "deny_with_reason" : "deny", scope: "once", message, confirmation: undefined };
  return decision === "always"
    ? { approved: true, action: "allow_always", scope: request ? permissionScopeForAlways(request) : "tool", confirmation }
    : { approved: true, action: "allow_once", scope: "once", confirmation };
}
