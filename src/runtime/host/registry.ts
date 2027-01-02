import { randomUUID } from "node:crypto";
import type { AgentRuntimeUpdate, InteractiveRuntimeSnapshot } from "../agentEvents.js";
import type { CommandRuntime } from "../CommandRuntime.js";
import type { InteractiveRuntimeHandle } from "../InteractiveAgentRuntime.js";
import { runtimeIsBusy } from "../agentEvents.js";
import type { RuntimeHostFactory, RuntimeHostFactoryOptions } from "./types.js";

export interface ManagedSessionRuntime {
  sessionId: string;
  runtime: InteractiveRuntimeHandle;
  commands: CommandRuntime;
  readonly primary: boolean;
  lastActiveAt: number;
  unsubscribe(): void;
}

export interface SessionRuntimeRegistryOptions {
  readonly createRuntime: RuntimeHostFactory;
  readonly sessionRuntimeCacheTarget?: number;
  canEvict?(entry: ManagedSessionRuntime): boolean;
  onUpdate(update: AgentRuntimeUpdate, managed: ManagedSessionRuntime): void;
}

export class SessionRuntimeRegistry {
  private readonly entries = new Map<string, ManagedSessionRuntime>();
  private readonly initializations = new Map<string, Promise<ManagedSessionRuntime>>();
  private readonly reservations = new Set<string>();
  private readonly sessionRuntimeCacheTarget: number;
  private readonly primaryEntry: ManagedSessionRuntime;
  private closed = false;
  private closePromise: Promise<void> | undefined;
  private readonly cleanupFailures: unknown[] = [];
  private readonly retirements = new Set<Promise<void>>();

  constructor(
    initial: { runtime: InteractiveRuntimeHandle; commands: CommandRuntime },
    private readonly options: SessionRuntimeRegistryOptions
  ) {
    this.sessionRuntimeCacheTarget = options.sessionRuntimeCacheTarget ?? 8;
    if (!Number.isSafeInteger(this.sessionRuntimeCacheTarget) || this.sessionRuntimeCacheTarget < 1) {
      throw new Error("sessionRuntimeCacheTarget must be a positive safe integer.");
    }
    this.primaryEntry = this.attach(initial, true);
    this.entries.set(this.primaryEntry.sessionId, this.primaryEntry);
  }

  primary(): ManagedSessionRuntime {
    return this.primaryEntry;
  }

  get(sessionId: string): ManagedSessionRuntime | undefined {
    return this.entries.get(sessionId);
  }

  list(): ManagedSessionRuntime[] {
    return [...this.entries.values()];
  }

  snapshots(): InteractiveRuntimeSnapshot[] {
    return this.list().map((entry) => entry.runtime.getSnapshot());
  }

  touch(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry) entry.lastActiveAt = Date.now();
  }

  async ensure(sessionId: string, factoryOptions?: RuntimeHostFactoryOptions): Promise<ManagedSessionRuntime> {
    if (this.closed) throw new Error("Runtime Host session registry is closed.");
    const existing = this.entries.get(sessionId);
    if (existing) {
      existing.lastActiveAt = Date.now();
      return existing;
    }
    const pending = this.initializations.get(sessionId);
    if (pending) return await pending;

    this.reservations.add(sessionId);
    const initialization = this.create(sessionId, factoryOptions);
    this.initializations.set(sessionId, initialization);
    try {
      return await initialization;
    } finally {
      if (this.initializations.get(sessionId) === initialization) this.initializations.delete(sessionId);
      this.reservations.delete(sessionId);
    }
  }

  async createFresh(factoryOptions?: RuntimeHostFactoryOptions): Promise<ManagedSessionRuntime> {
    if (this.closed) throw new Error("Runtime Host session registry is closed.");
    const sessionId = factoryOptions?.sessionId ?? randomUUID();
    if (this.entries.has(sessionId)) return this.entries.get(sessionId)!;
    return await this.ensure(sessionId, { ...factoryOptions, sessionId, fresh: true });
  }

  async closeSession(sessionId: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    if (entry.primary) throw new Error("The default session must be replaced before it is closed.");
    if (runtimeIsBusy(entry.runtime.getSnapshot())) throw new Error("Cannot close a busy session runtime.");
    this.entries.delete(sessionId);
    entry.unsubscribe();
    await entry.runtime.close();
  }

  async replace(sessionId: string, host: { runtime: InteractiveRuntimeHandle; commands: CommandRuntime }): Promise<ManagedSessionRuntime> {
    if (this.closed) {
      await host.runtime.close();
      throw new Error("Runtime Host session registry is closed.");
    }
    const actualSessionId = host.runtime.getSnapshot().info.sessionId;
    const current = this.entries.get(sessionId);
    if (actualSessionId !== sessionId) {
      await host.runtime.close();
      throw new Error(`Replacement runtime session ${actualSessionId} does not match ${sessionId}.`);
    }
    if (current?.runtime.getSnapshot().state.kind !== "idle") {
      throw new Error(`Cannot replace busy session runtime ${sessionId}.`);
    }
    const conflicting = this.entries.get(actualSessionId);
    if (conflicting && conflicting !== current) {
      throw new Error(`Runtime session ${actualSessionId} is already registered.`);
    }

    const previous = current.runtime;
    current.unsubscribe();
    current.runtime = host.runtime;
    current.commands = host.commands;
    current.lastActiveAt = Date.now();
    current.unsubscribe = host.runtime.subscribe((update) => {
      current.lastActiveAt = Date.now();
      this.options.onUpdate(update, current);
    });
    const retirement = Promise.resolve().then(() => previous.close()).catch(error => {
      this.cleanupFailures.push(error);
      throw error;
    });
    this.retirements.add(retirement);
    try {
      await retirement;
      if (this.closed) throw new Error("Runtime Host session registry is closed.");
      return current;
    } finally {
      this.retirements.delete(retirement);
    }
  }

  async replacePrimary(host: { runtime: InteractiveRuntimeHandle; commands: CommandRuntime }): Promise<ManagedSessionRuntime> {
    if (this.closed) {
      await host.runtime.close();
      throw new Error("Runtime Host session registry is closed.");
    }
    const current = this.primaryEntry;
    if (runtimeIsBusy(current.runtime.getSnapshot())) {
      await host.runtime.close();
      throw new Error(`Cannot replace busy session runtime ${current.sessionId}.`);
    }
    const actualSessionId = host.runtime.getSnapshot().info.sessionId;
    if (actualSessionId === current.sessionId) {
      await host.runtime.close();
      throw new Error(`Primary replacement must create a new session, received ${actualSessionId}.`);
    }
    const conflicting = this.entries.get(actualSessionId);
    if (conflicting && conflicting !== current) {
      await host.runtime.close();
      throw new Error(`Runtime session ${actualSessionId} is already registered.`);
    }

    const previous = current.runtime;
    current.unsubscribe();
    this.entries.delete(current.sessionId);
    current.runtime = host.runtime;
    current.commands = host.commands;
    current.sessionId = actualSessionId;
    current.lastActiveAt = Date.now();
    current.unsubscribe = host.runtime.subscribe((update) => {
      current.lastActiveAt = Date.now();
      this.options.onUpdate(update, current);
    });
    this.entries.set(actualSessionId, current);
    await previous.close();
    return current;
  }

  async closeAll(): Promise<void> {
    if (this.closePromise) return await this.closePromise;
    this.closed = true;
    this.closePromise = (async () => {
      const results = await Promise.allSettled(this.list().map(async (entry) => {
        entry.unsubscribe();
        await entry.runtime.close();
      }));
      await Promise.allSettled([...this.initializations.values(), ...this.retirements]);
      this.entries.clear();
      const failures = [...results.filter(result => result.status === "rejected").map(result => result.reason), ...this.cleanupFailures];
      if (failures.length) throw new AggregateError(failures, "Session Runtime cleanup failed.");
    })();
    return await this.closePromise;
  }

  async evictIdle(requiredFreeSlots = 1): Promise<string[]> {
    const candidates = this.list()
      .filter((entry) => {
        // 默认会话接住没指明会话的请求，不参与缓存回收；要关闭它时由 Host 先换上新的。
        if (entry.primary) return false;
        const snapshot = entry.runtime.getSnapshot();
        return !runtimeIsBusy(snapshot) && !snapshot.queuedMessages?.length
          && (this.options.canEvict?.(entry) ?? true);
      })
      .sort((left, right) => left.lastActiveAt - right.lastActiveAt);
    const evicted: string[] = [];
    for (const entry of candidates) {
      if (evicted.length >= Math.max(0, requiredFreeSlots)) break;
      if (this.entries.get(entry.sessionId) !== entry) continue;
      const snapshot = entry.runtime.getSnapshot();
      if (runtimeIsBusy(snapshot) || snapshot.queuedMessages?.length
        || !(this.options.canEvict?.(entry) ?? true)) continue;
      await this.closeSession(entry.sessionId);
      evicted.push(entry.sessionId);
    }
    return evicted;
  }

  private async create(sessionId: string, factoryOptions?: RuntimeHostFactoryOptions): Promise<ManagedSessionRuntime> {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const occupiedSlots = this.entries.size + this.reservations.size;
    if (occupiedSlots > this.sessionRuntimeCacheTarget) {
      await this.evictIdle(occupiedSlots - this.sessionRuntimeCacheTarget);
    }

    let host: { runtime: InteractiveRuntimeHandle; commands: CommandRuntime } | undefined;
    try {
      host = await this.options.createRuntime(sessionId, factoryOptions);
      if (this.closed) {
        throw new Error("Runtime Host session registry is closed.");
      }
      const actualSessionId = host.runtime.getSnapshot().info.sessionId;
      if (actualSessionId !== sessionId) {
        throw new Error(`Runtime Host factory returned session ${actualSessionId}, expected ${sessionId}.`);
      }
      const managed = this.attach(host, false);
      this.entries.set(sessionId, managed);
      return managed;
    } catch (error) {
      try { await host?.runtime.close(); }
      catch (cleanupError) {
        this.cleanupFailures.push(cleanupError);
        throw new AggregateError([error, cleanupError], "Session Runtime initialization and cleanup failed.");
      }
      throw error;
    }
  }

  private attach(host: { runtime: InteractiveRuntimeHandle; commands: CommandRuntime }, primary: boolean): ManagedSessionRuntime {
    const sessionId = host.runtime.getSnapshot().info.sessionId;
    const managed: ManagedSessionRuntime = {
      sessionId,
      runtime: host.runtime,
      commands: host.commands,
      primary,
      lastActiveAt: Date.now(),
      unsubscribe: () => undefined
    };
    managed.unsubscribe = host.runtime.subscribe((update) => {
      managed.lastActiveAt = Date.now();
      this.options.onUpdate(update, managed);
    });
    return managed;
  }
}
