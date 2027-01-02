import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { SessionSearchBatchProjector } from "./searchProjection.js";

interface PendingIndex {
  id: number;
  sessionId: string;
  filePath: string;
  signal: AbortSignal;
  project?: SessionSearchBatchProjector;
  /** 请求结束时触发，让还在计算的那一批停下。 */
  settled: AbortController;
  abort: () => void;
  resolve: (count: number) => void;
  reject: (error: unknown) => void;
}

interface IndexReply {
  id: number;
  count?: number;
  error?: { name: string; message: string; code?: string };
  /** worker 交出来计算的一批行，不是索引的结果。 */
  project?: { byteLength: number; bytes?: Uint8Array };
}

export interface SessionSearchWorkerLease {
  /** project 在调用方的线程里执行，见 SessionSearchBatchProjector。 */
  index(sessionId: string, filePath: string, signal: AbortSignal, project?: SessionSearchBatchProjector): Promise<number>;
  release(): Promise<void>;
}

const workers = new Map<string, { worker: SessionSearchWorker; leases: number }>();

export function acquireSessionSearchWorker(agentRoot: string): SessionSearchWorkerLease {
  const key = path.resolve(agentRoot);
  let shared = workers.get(key);
  if (!shared) {
    shared = { worker: new SessionSearchWorker(key), leases: 0 };
    workers.set(key, shared);
  }
  shared.leases += 1;
  const entry = shared;
  let released = false;
  return {
    index: (sessionId, filePath, signal, project) => released
      ? Promise.reject(new Error("Session history worker lease released."))
      : entry.worker.index(sessionId, filePath, signal, project),
    async release() {
      if (released) return;
      released = true;
      entry.leases -= 1;
      if (entry.leases) return;
      workers.delete(key);
      await entry.worker.close();
    }
  };
}

class SessionSearchWorker {
  private readonly worker: Worker;
  private readonly exited: Promise<void>;
  private readonly queue: PendingIndex[] = [];
  private active: PendingIndex | undefined;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private failure: Error | undefined;
  private closing = false;
  private nextId = 0;

  constructor(agentRoot: string) {
    const source = import.meta.url.endsWith(".ts");
    const bundledChunk = path.basename(path.dirname(fileURLToPath(import.meta.url))) === "chunks";
    const entry = new URL(source ? "./searchIndexWorker.ts" : bundledChunk ? "../searchIndexWorker.js" : "./searchIndexWorker.js", import.meta.url);
    const workerUrl = source ? new URL(`data:text/javascript,${encodeURIComponent(
      `import { register } from ${JSON.stringify(import.meta.resolve("tsx/esm/api"))}; register(); await import(${JSON.stringify(entry.href)});`
    )}`) : entry;
    this.worker = new Worker(workerUrl, {
      workerData: { agentRoot }, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 256, stackSizeMb: 4 }
    });
    this.worker.on("message", (reply: IndexReply) => {
      if (reply.project) void this.project(reply.id, reply.project);
      else this.complete(reply);
    });
    this.worker.once("error", error => { this.failure ??= error; });
    this.exited = new Promise(resolve => this.worker.once("exit", code => {
      clearTimeout(this.deadline);
      this.failure ??= new Error(`Session history worker exited (${String(code)}).`);
      if (this.active) this.settle(this.active, undefined, this.failure);
      this.active = undefined;
      for (const request of this.queue.splice(0)) this.settle(request, undefined, this.failure);
      resolve();
    }));
    this.worker.unref();
  }

  index(sessionId: string, filePath: string, signal: AbortSignal, project?: SessionSearchBatchProjector): Promise<number> {
    signal.throwIfAborted();
    if (this.failure || this.closing) return Promise.reject(this.failure ?? new Error("Session history worker closed."));
    if (this.queue.length + Number(Boolean(this.active)) >= 64) return Promise.reject(new Error("Too many pending session history indexing requests."));
    return new Promise((resolve, reject) => {
      const request: PendingIndex = {
        id: ++this.nextId, sessionId, filePath, signal, project, settled: new AbortController(), resolve, reject,
        abort: () => {
          if (this.active === request) {
            this.worker.postMessage({ type: "cancel", id: request.id });
          } else {
            const index = this.queue.indexOf(request);
            if (index >= 0) this.queue.splice(index, 1);
            this.settle(request, undefined, signal.reason);
          }
        }
      };
      signal.addEventListener("abort", request.abort, { once: true });
      this.queue.push(request);
      this.dispatch();
    });
  }

  async close(): Promise<void> {
    if (!this.closing) {
      this.closing = true;
      this.worker.ref();
      const error = new Error("Session history worker closed.");
      for (const request of this.queue.splice(0)) this.settle(request, undefined, error);
      if (this.active) this.worker.postMessage({ type: "cancel", id: this.active.id });
      else this.worker.postMessage({ type: "close" });
    }
    await this.exited;
  }

  private dispatch(): void {
    if (this.active || this.failure) return;
    if (this.closing) { this.worker.postMessage({ type: "close" }); return; }
    const request = this.queue.shift();
    if (!request) { this.worker.unref(); return; }
    this.active = request;
    this.worker.ref();
    this.deadline = setTimeout(() => {
      this.failure ??= new Error("Session history indexing timed out.");
      void this.worker.terminate();
    }, 30_000);
    this.worker.postMessage({ type: "index", id: request.id, sessionId: request.sessionId, filePath: request.filePath, delegate: Boolean(request.project) });
  }

  /**
   * 在这个线程里计算 worker 交出来的一批。没有结果或计算出错时回复空，worker 自己用 TypeScript 计算；
   * 请求已经结束或取消时不回复，worker 那边已经收到取消。
   */
  private async project(id: number, batch: { byteLength: number; bytes?: Uint8Array }): Promise<void> {
    const request = this.active;
    if (!request || request.id !== id) return;
    const bytes = batch.bytes && Buffer.from(batch.bytes.buffer, batch.bytes.byteOffset, batch.bytes.byteLength);
    const signal = AbortSignal.any([request.signal, request.settled.signal]);
    const rows = await request.project?.({ byteLength: batch.byteLength, bytes }, signal).catch(() => undefined);
    if (this.active === request && !signal.aborted) this.worker.postMessage({ type: "projected", id, rows });
  }

  private complete(reply: IndexReply): void {
    const request = this.active;
    if (!request || request.id !== reply.id) return;
    clearTimeout(this.deadline);
    this.active = undefined;
    const error = this.failure ?? (reply.error ? Object.assign(new Error(reply.error.message), reply.error) : undefined);
    this.settle(request, reply.count, error);
    this.dispatch();
  }

  private settle(request: PendingIndex, count?: number, error?: unknown): void {
    request.signal.removeEventListener("abort", request.abort);
    // worker 超时被终止或提前退出时，交出去的那一批可能还在计算，没有人再需要它的结果。
    request.settled.abort(new Error("Session history indexing request settled."));
    if (request.signal.aborted) request.reject(request.signal.reason);
    else if (error) request.reject(error);
    else request.resolve(count ?? 0);
  }
}
