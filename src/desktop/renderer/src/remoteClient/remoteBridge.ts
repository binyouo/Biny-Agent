/**
 * 远程客户端没有 preload：桌面聊天组件里少数直接调用 `window.biny` 的子组件（提问卡、授权卡）
 * 经这里改走远程协议，其余本机能力（打开文件、执行追踪、任务检查、引用解析）明确拒绝。
 */
import type { PermissionResult } from "../../../../permission/PermissionManager.js";
import type { UserInputResponse } from "../../../../runtime/userInput.js";
import type { RemoteHostConnection } from "../../../../remote/client.js";

export const remoteUnsupported = "远程客户端暂不支持这个操作，请在主机 Biny 上完成。";

interface BridgeTarget { connection: RemoteHostConnection; sessionId: string }
let target: BridgeTarget | undefined;

export function remotePermissionRequest(sessionId: string, requestId: string, result: PermissionResult) {
  return { method: "permission" as const, sessionId, requestId, approved: result.approved, confirmation: result.confirmation,
    action: result.action, scope: result.scope, message: result.message };
}

/** 聊天页挂载时登记当前连接与会话，卸载时清除；未登记时所有调用都拒绝。 */
export function setRemoteBridgeTarget(next: BridgeTarget | undefined): void {
  target = next;
}

export function installRemoteBridge(): void {
  const handlers: Record<string, (...args: never[]) => Promise<unknown>> = {
    async resolvePermission(_projectId: string, requestId: string, result: PermissionResult) {
      if (!target) throw new Error(remoteUnsupported);
      await target.connection.request(remotePermissionRequest(target.sessionId, requestId, result));
    },
    async answerUserInput(_projectId: string, sessionId: string, runId: string, toolCallId: string, response: UserInputResponse) {
      if (!target || target.sessionId !== sessionId) throw new Error(remoteUnsupported);
      await target.connection.request({ method: "answer", sessionId, runId, toolCallId, response });
    }
  };
  const bridge = new Proxy(handlers, {
    get: (object, key) => typeof key === "string" && key in object ? object[key] : async () => { throw new Error(remoteUnsupported); }
  });
  Object.defineProperty(window, "biny", { configurable: true, value: bridge });
}
