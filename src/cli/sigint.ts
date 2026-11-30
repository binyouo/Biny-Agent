export interface SigintSource {
  once(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  removeListener(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

function createInterruptError(signalName: "SIGINT" | "SIGTERM"): Error & { exitCode: number } {
  const error = new Error(`Operation interrupted by ${signalName}.`) as Error & { exitCode: number };
  error.exitCode = signalName === "SIGINT" ? 130 : 143;
  return error;
}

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
