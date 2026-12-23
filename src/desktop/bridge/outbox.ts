import { encodeBridgeFrame } from "./framing.js";

export interface BridgeSink {
  /** 与 Writable.write 相同：返回 false 表示对端跟不上。 */
  write(frame: Uint8Array): boolean;
  onDrain(listener: () => void): void;
}

type Produce = () => unknown;

interface OutboxOptions {
  schedule?(flush: () => void): () => void;
  onError?(error: unknown): void;
}

/**
 * 出站分两条通道。回执立即写出，数量由在途请求数限定；
 * 状态只登记“哪里变了”，轮到发送时才现算差异。慢消费者看到的是合并后的最新状态，
 * 积压不会随流式事件增长，停止和审批的回执也不会排在状态后面。
 */
export class BridgeOutbox {
  private readonly dirty = new Map<string, Produce>();
  private cancelFlush: (() => void) | undefined;
  private blocked = false;
  private closed = false;
  private waiting: { drained: Promise<void>; resolve(): void } | undefined;
  private readonly schedule: (flush: () => void) => () => void;

  constructor(private readonly sink: BridgeSink, private readonly options: OutboxOptions = {}) {
    this.schedule = options.schedule ?? ((flush) => {
      const timer = setTimeout(flush, 16);
      return () => clearTimeout(timer);
    });
    sink.onDrain(() => {
      this.blocked = false;
      this.release();
      this.arm();
    });
  }

  /** 对端还没读完时返回一个承诺，能停下来的来源（终端输出）据此暂停；对端跟得上时为空。 */
  drained(): Promise<void> | undefined {
    if (!this.blocked || this.closed) return undefined;
    if (!this.waiting) {
      let resolve!: () => void;
      const drained = new Promise<void>((done) => { resolve = done; });
      this.waiting = { drained, resolve };
    }
    return this.waiting.drained;
  }

  send(message: unknown): void {
    if (this.closed) return;
    if (!this.sink.write(encodeBridgeFrame(message))) this.blocked = true;
  }

  publish(key: string, produce: Produce): void {
    if (this.closed) return;
    this.dirty.set(key, produce);
    this.arm();
  }

  discard(key: string): void {
    this.dirty.delete(key);
  }

  flush(): void {
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    while (!this.closed && !this.blocked && this.dirty.size > 0) {
      const [key, produce] = this.dirty.entries().next().value!;
      this.dirty.delete(key);
      try {
        const message = produce();
        if (message !== undefined) this.send(message);
      } catch (error) {
        this.options.onError?.(error);
      }
    }
  }

  get pendingStates(): number {
    return this.dirty.size;
  }

  close(): void {
    this.closed = true;
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    this.dirty.clear();
    this.release();
  }

  private release(): void {
    this.waiting?.resolve();
    this.waiting = undefined;
  }

  private arm(): void {
    if (this.closed || this.blocked || this.dirty.size === 0) return;
    this.cancelFlush ??= this.schedule(() => this.flush());
  }
}
