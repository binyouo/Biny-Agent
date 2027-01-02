import type { ChildProcess } from "node:child_process";
import type { CommandSurface } from "../commandRegistry.js";
import type { InteractiveAgentHost } from "../InteractiveAgentRuntime.js";
import type { RuntimeHostClient } from "./client.js";
import type { RuntimeHostResourceRegistry } from "./resources.js";
import type { BrowserAutomationEndpoint } from "../../tools/browser.js";
import type { RuntimeHostJournalStatus } from "./journal.js";

export type HostSurface = CommandSurface | "cli";

export interface HostOperationResult<T = unknown> {
  accepted: boolean;
  sessionId?: string;
  revision: number;
  result?: T;
  reason?: string;
  errorCode?: string;
  errorData?: unknown;
}

export interface RuntimeHostSessionSummary {
  sessionId: string;
  snapshot: import("../agentEvents.js").InteractiveRuntimeSnapshot;
  primary: boolean;
  lastActiveAt: number;
}

export interface HostRegistration {
  protocolVersion: number;
  /** 启动这个 Host 的 Biny 版本；0.1.3 及更早的没有写。 */
  appVersion?: string;
  endpoint: string;
  registrationPath: string;
  lockPath: string;
  rootHash: string;
  persistenceRoot: string;
  configRoot?: string;
  agentRoot?: string;
  hostEpoch: string;
  token: string;
  pid: number;
  createdAt: string;
}

export interface RuntimeHostPaths {
  endpoint: string;
  registrationPath: string;
  lockPath: string;
  rootHash: string;
}

export interface RuntimeHostLock {
  close(): Promise<void>;
}

export interface RuntimeHostSpawnOptions {
  lifecycleMode?: "ephemeral" | "service";
  idleGraceMs?: number;
  workspaceRoot: string;
  configDir?: string;
  attachmentRoot?: string;
  sessionId?: string;
  resumeInterrupted?: boolean;
  entryPath?: string;
  electronAppPath?: string;
  browserAutomation?: BrowserAutomationEndpoint;
}

export type RuntimeIsolation = "shared" | "worktree";

export interface RuntimeHostFactoryOptions {
  readonly workspaceRoot?: string;
  readonly sessionId?: string;
  readonly fresh?: boolean;
  readonly runOptions?: import("../oneShot.js").RunCommandOptions;
  readonly processLifetime?: "runtime" | "execution-environment";
  readonly isolation?: RuntimeIsolation;
  readonly resourceRegistry?: RuntimeHostResourceRegistry;
  readonly resourceBoot?: "blocking" | "background";
  /** 重建前留着的排队消息。 */
  readonly heldQueue?: import("../InteractiveAgentRuntime.js").HeldQueue;
}

export interface HostClientOptions {
  configDir?: string;
  clientId?: string;
  surface?: HostSurface;
  keepAlive?: boolean;
  spawnOptions?: RuntimeHostSpawnOptions;
  handshakeTimeoutMs?: number;
}

export type RuntimeHostLifecycle = "initializing" | "ready" | "failed" | "closing";

export interface RuntimeHostInfo {
  lifecycle: RuntimeHostLifecycle;
  error?: string;
  endpoint: string;
  hostEpoch: string;
  sequence?: number;
  persistenceRoot: string;
  protocolRevision: number;
  capabilities: readonly string[];
}

export interface RuntimeHostStatus extends RuntimeHostInfo {
  journal: RuntimeHostJournalStatus | { state: "initializing" };
}

export type RuntimeHostFactory = (sessionId?: string, options?: RuntimeHostFactoryOptions) => Promise<InteractiveAgentHost>;

export interface RuntimeHostStartOptions {
  onClosing?: () => void;
  workspaceRoot?: string;
  createRuntime: RuntimeHostFactory;
  resumeInterrupted?: boolean;
  configDir?: string;
  onBrowserAutomationChange?: (endpoint: BrowserAutomationEndpoint | undefined) => void;
  sessionRuntimeCacheTarget?: number;
  shutdownDrainMs?: number;
}

export interface SpawnRuntimeHostOptions extends HostClientOptions, RuntimeHostSpawnOptions {}

export interface SpawnedRuntimeHost {
  process: ChildProcess;
  client: RuntimeHostClient;
}

export interface ConnectedRuntimeHost {
  client: RuntimeHostClient;
  spawnedProcess?: ChildProcess;
}

export type OperationLane = "query" | "mutation" | "admission" | "control" | "run";
