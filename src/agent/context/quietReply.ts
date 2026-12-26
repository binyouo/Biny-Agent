const quietWords = "(?:no output|nothing to report|无输出|無輸出|没有输出|沒有輸出|无内容|出力なし)";
const wrapping = "[\\s\"'`*_“”「」『』]*";
const ending = "[\\s\"'`*_“”「」『』。.]*$";
/**
 * 约定的回复是 (no output)，模型常把它译成对话的语言、去掉括号，或先解释几句再写在末尾。
 * 规则移植自 Alma 的 server-go/internal/personal/policy.go（IsQuietRunReply）。
 */
const quietPatterns = [
  new RegExp(`^${wrapping}${quietWords}${ending}`, "iu"),
  new RegExp(`[(（]\\s*${quietWords}\\s*[)）]${ending}`, "iu"),
  // 括号里混进了多余的字，如「(no output京)」。只认整条回复，正文里提到的「(no output from …)」不算。
  new RegExp(`^${wrapping}[(（]\\s*${quietWords}[^()（）\\n]{0,16}[)）]${ending}`, "iu")
];

/** 心跳、主动问候和例行任务约定的「无事可报」回复：HEARTBEAT_OK 或 (no output) 及其译文，静默处理，不打扰用户。 */
export function isHeartbeatQuietOutput(output: string): boolean {
  const trimmed = output.trim();
  return /^HEARTBEAT_OK/iu.test(trimmed) || /HEARTBEAT_OK$/iu.test(trimmed) || quietPatterns.some((pattern) => pattern.test(trimmed));
}
