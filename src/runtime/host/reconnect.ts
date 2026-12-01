export interface RuntimeHostReconnectBackoffOptions {
  readonly minMs: number;
  readonly maxMs: number;
  readonly stableConnectionMs: number;
  readonly random?: () => number;
}

export const runtimeHostReconnectMinMs = 250;
export const runtimeHostReconnectMaxMs = 30_000;
export const runtimeHostReconnectStableMs = 60_000;

export function runtimeHostReconnectDelayMs(attempt: number, options: RuntimeHostReconnectBackoffOptions): number {
  const { minMs, maxMs } = options;
  if (attempt <= 1) {
    return Math.min(maxMs, applyJitter(minMs, options.random));
  }
  const exponential = minMs * 2 ** Math.min(attempt - 1, 30);
  return Math.min(maxMs, applyJitter(exponential, options.random));
}

function applyJitter(baseMs: number, random: (() => number) | undefined): number {
  const sample = random?.() ?? Math.random();
  const bounded = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
  return Math.max(1, Math.round(baseMs * (0.8 + bounded * 0.4)));
}

export const runtimeHostSpawnCircuitThreshold = 3;

export class RuntimeHostSpawnCircuitOpenError extends Error {
  constructor(readonly endpoint: string, readonly attempts: number, lastFailure?: Error) {
    super(
      `Runtime Host process died immediately ${String(attempts)} times in a row; giving up spawning. `
      + "Inspect the startup details, fix the cause, then explicitly retry in Biny or restart the affected CLI/TUI client."
      + (lastFailure === undefined ? "" : `\nLast startup failure: ${lastFailure.message}`),
      { cause: lastFailure }
    );
    this.name = "RuntimeHostSpawnCircuitOpenError";
  }
}

export interface RuntimeHostSpawnCircuit {
  recordFailure(error?: Error): number;
  recordSuccess(): void;
  reset(): void;
  failureError(): RuntimeHostSpawnCircuitOpenError | undefined;
  readonly consecutiveFailures: number;
}

export function createRuntimeHostSpawnCircuit(
  endpoint: string,
  threshold: number = runtimeHostSpawnCircuitThreshold
): RuntimeHostSpawnCircuit {
  let consecutiveFailures = 0;
  let lastFailure: Error | undefined;
  return {
    get consecutiveFailures() {
      return consecutiveFailures;
    },
    recordFailure(error?: Error): number {
      consecutiveFailures += 1;
      lastFailure = error;
      return consecutiveFailures;
    },
    recordSuccess(): void {
      this.reset();
    },
    reset(): void {
      consecutiveFailures = 0;
      lastFailure = undefined;
    },
    failureError(): RuntimeHostSpawnCircuitOpenError | undefined {
      return consecutiveFailures >= threshold
        ? new RuntimeHostSpawnCircuitOpenError(endpoint, consecutiveFailures, lastFailure)
        : undefined;
    }
  };
}

const spawnCircuits = new Map<string, RuntimeHostSpawnCircuit>();

export function runtimeHostSpawnCircuitFor(endpoint: string): RuntimeHostSpawnCircuit {
  let circuit = spawnCircuits.get(endpoint);
  if (!circuit) {
    circuit = createRuntimeHostSpawnCircuit(endpoint);
    spawnCircuits.set(endpoint, circuit);
  }
  return circuit;
}
