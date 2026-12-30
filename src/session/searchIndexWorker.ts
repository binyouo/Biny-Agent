import { parentPort, workerData } from "node:worker_threads";
import { SessionSearchStore } from "./searchIndexStore.js";
import type { SessionSearchBatchProjector, SessionSearchProjectionRow } from "./searchProjection.js";

interface ActiveIndex {
  id: number;
  controller: AbortController;
  /** 主线程对交出去的那一批的回复。 */
  projected?: (rows?: SessionSearchProjectionRow[]) => void;
}

const port = parentPort!;
const store = new SessionSearchStore((workerData as { agentRoot: string }).agentRoot);
let active: ActiveIndex | undefined;

port.on("message", (message: { type: "index" | "cancel" | "close" | "projected"; id: number; sessionId: string; filePath: string; delegate?: boolean; rows?: SessionSearchProjectionRow[] }) => {
  if (message.type === "cancel") {
    if (active?.id === message.id) active.controller.abort(new Error("Session history indexing cancelled."));
    return;
  }
  if (message.type === "projected") {
    if (active?.id === message.id) active.projected?.(message.rows);
    return;
  }
  if (message.type === "close") {
    store.close();
    port.close();
    return;
  }
  const controller = new AbortController();
  const current: ActiveIndex = { id: message.id, controller };
  active = current;
  // 这个线程不持有子进程：线程被强制终止后，它起的子进程会一直留成僵尸进程。所以把一批行交给主线程，等它回复。
  // 一次只有一批在等回复；取消时不再等，也不改用 TypeScript 计算。
  const project: SessionSearchBatchProjector | undefined = message.delegate ? async batch => await new Promise((resolve, reject) => {
    const { signal } = controller;
    signal.throwIfAborted();
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    current.projected = rows => {
      signal.removeEventListener("abort", onAbort);
      resolve(rows);
    };
    port.postMessage({ id: message.id, project: batch });
  }) : undefined;
  void store.indexSessionFile(message.sessionId, message.filePath, controller.signal, project).then(count => {
    port.postMessage({ id: message.id, count });
  }, (error: unknown) => {
    const failure = error instanceof Error ? error : new Error(String(error));
    port.postMessage({ id: message.id, error: {
      name: failure.name, message: failure.message,
      code: "code" in failure && typeof failure.code === "string" ? failure.code : undefined
    } });
  }).finally(() => { active = undefined; });
});
