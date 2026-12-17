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
  private readonly schedule: (flush: () => void) => () => void;

  constructor(private readonly sink: BridgeSink, private readonly options: OutboxOptions = {}) {
    this.schedule = options.schedule ?? ((flush) => {
      const timer = setTimeout(flush, 16);
      return () => clearTimeout(timer);
    });
    sink.onDrain(() => {
      this.blocked = false;
      this.arm();
    });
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
  }

  private arm(): void {
    if (this.closed || this.blocked || this.dirty.size === 0) return;
    this.cancelFlush ??= this.schedule(() => this.flush());
  }
}
