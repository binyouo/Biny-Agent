/**
 * CLI 的 SIGINT / SIGTERM 协作取消。
 *
 * 单独抽出来是为了能在测试里传入伪造的信号源，不去动真实 `process`。
 */

/** 信号源接口，兼容仅支持 SIGINT 或同时支持 SIGINT/SIGTERM 的测试替身。 */
export interface SigintSource {
  once(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  removeListener(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

function createInterruptError(signalName: "SIGINT" | "SIGTERM"): Error & { exitCode: number } {
  const error = new Error(`Operation interrupted by ${signalName}.`) as Error & { exitCode: number };
  error.exitCode = signalName === "SIGINT" ? 130 : 143;
  return error;
}

/**
 * 把操作期间收到的第一个 SIGINT 或 SIGTERM 转成 AbortSignal，交给被包裹的操作自己收尾。
 * 监听器是一次性的且在 finally 里移除，否则会泄漏到后续对话轮次，导致下一轮一开始就被取消。
 */
export async function withCliAbortSignal<T>(
  execute: (signal: AbortSignal) => Promise<T>,
  source: SigintSource = process
): Promise<T> {
  const controller = new AbortController();
  const handleSignal = (signalName: "SIGINT" | "SIGTERM"): void => {
    if (controller.signal.aborted) return;
    if (source === process) process.stderr.write(`\nCancelling (${signalName})...\n`);
    controller.abort(createInterruptError(signalName));
  };
  const onSigint = (): void => handleSignal("SIGINT");
  const onSigterm = (): void => handleSignal("SIGTERM");
  source.once("SIGINT", onSigint);
  source.once("SIGTERM", onSigterm);
  try {
    const result = await execute(controller.signal);
    // 操作可能忽略了 signal 正常返回，这里补一次判断，保证中断过就一定以异常收场。
    if (controller.signal.aborted) {
      throw controller.signal.reason instanceof Error
        ? controller.signal.reason
        : createInterruptError("SIGINT");
    }
    return result;
  } finally {
    source.removeListener("SIGINT", onSigint);
    source.removeListener("SIGTERM", onSigterm);
  }
}
