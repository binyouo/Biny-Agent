export function isHeartbeatQuietOutput(output: string): boolean {
  const trimmed = output.trim();
  return /^HEARTBEAT_OK/iu.test(trimmed) || /HEARTBEAT_OK$/iu.test(trimmed);
}
