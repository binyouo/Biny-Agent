/** 心跳与主动问候约定的「无事可报」回复：开头或结尾是 HEARTBEAT_OK 时静默处理，不打扰用户。 */
export function isHeartbeatQuietOutput(output: string): boolean {
  const trimmed = output.trim();
  return /^HEARTBEAT_OK/iu.test(trimmed) || /HEARTBEAT_OK$/iu.test(trimmed);
}
