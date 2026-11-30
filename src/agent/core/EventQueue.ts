interface WakeGeneration {
  promise: Promise<void>;
  resolve: () => void;
  waiters: number;
}

export class EventQueue<T> {
  private readonly events: T[] = [];
  private wake: WakeGeneration;

  constructor() {
    this.wake = this.nextWake();
  }

  push(...events: T[]): void {
    if (!events.length) return;
    this.events.push(...events);
    this.wake.resolve();
    this.wake = this.nextWake();
  }

  drain(): T[] {
    return this.events.splice(0, this.events.length);
  }

  async waitForEventOr<U>(pending: Promise<U>): Promise<U | undefined> {
    if (this.events.length) return undefined;
    const wake = this.wake;
    wake.waiters += 1;
    try {
      return await Promise.race([pending, wake.promise.then(() => undefined)]);
    } finally {
      wake.waiters -= 1;
      if (wake.waiters === 0 && this.wake === wake) this.wake = this.nextWake();
    }
  }

  private nextWake(): WakeGeneration {
    let resolveWake: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      resolveWake = resolve;
    });
    return { promise, resolve: resolveWake, waiters: 0 };
  }
}
