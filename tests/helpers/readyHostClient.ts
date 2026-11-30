import type { RuntimeHostClient } from "../../src/runtime/host/client.js";

export async function readyHostClient<T extends RuntimeHostClient | { client: RuntimeHostClient } | undefined>(connected: T): Promise<T> {
  const client = connected && "client" in connected ? connected.client : connected;
  try {
    await client?.waitForReady();
  } catch (error) {
    try { await client?.close(); }
    catch (closeError) { throw new AggregateError([error, closeError], "Host readiness and client cleanup failed."); }
    throw error;
  }
  return connected;
}
