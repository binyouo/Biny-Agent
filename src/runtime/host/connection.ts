import type { ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { RuntimeHostClient } from "./client.js";
import { RuntimeHostProtocolMismatchError, RuntimeHostUnavailableError } from "./errors.js";
import {
  ensureRuntimeHostDirectory,
  isConnectionRefused,
  isProcessAlive,
  readRegistration,
  registrationMatchesCurrentEnvironment,
  removeStaleRegistration,
  runtimeHostPaths,
  spawnRuntimeHostProcess,
  terminateSpawnedHost,
  waitForHostRegistration
} from "./lifecycle.js";
import { runtimeHostProtocolVersion as protocolVersion } from "./protocol.js";
import type { ConnectedRuntimeHost, HostClientOptions, RuntimeHostSpawnOptions, SpawnedRuntimeHost, SpawnRuntimeHostOptions } from "./types.js";
import { agentDir, ensureAgentDirs, sessionIdFromFile } from "../../session/store.js";
import { listSessionSummaries } from "../../session/events.js";
import { TurnStore } from "../../session/turnStore.js";

export async function connectRuntimeHost(
  persistenceRoot: string,
  options: HostClientOptions = {}
): Promise<RuntimeHostClient | undefined> {
  const paths = runtimeHostPaths(persistenceRoot);
  await ensureRuntimeHostDirectory(path.dirname(paths.registrationPath));
  const registration = await readRegistration(paths);
  if (!registration) return undefined;
  if (registration.protocolVersion !== protocolVersion) {
    if (isProcessAlive(registration.pid)) {
      throw new RuntimeHostProtocolMismatchError(registration.protocolVersion, protocolVersion, registration.pid);
    }
    await removeStaleRegistration(registration);
    return undefined;
  }
  const identityMatches = registrationMatchesCurrentEnvironment(registration, options.spawnOptions ?? { configDir: options.configDir });
  if (!identityMatches && options.spawnOptions === undefined) return undefined;
  try {
    const client = await RuntimeHostClient.connect({
      registration,
      configDir: options.configDir,
      clientId: options.clientId,
      surface: options.surface,
      keepAlive: options.keepAlive,
      handshakeTimeoutMs: options.handshakeTimeoutMs,
      spawnOptions: options.spawnOptions,
      environmentTakeover: !identityMatches
    });
    if (identityMatches) return client;
    try {
      await client.restartOwner();
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  } catch (error) {
    if (!isConnectionRefused(error)) throw error;
    if (isProcessAlive(registration.pid)) throw new RuntimeHostUnavailableError(registration.pid);
    await removeStaleRegistration(registration);
    return undefined;
  }
}

export async function connectOrSpawnRuntimeHostWithOwnership(
  persistenceRoot: string,
  options: SpawnRuntimeHostOptions
): Promise<ConnectedRuntimeHost | undefined> {
  const spawnOptions = toSpawnOptions(options);
  const attached = await connectRuntimeHost(persistenceRoot, {
    clientId: options.clientId,
    surface: options.surface,
    keepAlive: options.keepAlive,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    spawnOptions
  });
  if (attached) return { client: attached };
  try {
    const spawned = await spawnRuntimeHost(persistenceRoot, options);
    return { client: spawned.client, spawnedProcess: spawned.process };
  } catch (error) {
    const raced = await connectRuntimeHost(persistenceRoot, {
      clientId: options.clientId,
      surface: options.surface,
      keepAlive: options.keepAlive,
      handshakeTimeoutMs: options.handshakeTimeoutMs,
      spawnOptions
    });
    if (raced) return { client: raced };
    throw error;
  }
}

export async function connectOrSpawnRuntimeHost(
  persistenceRoot: string,
  options: SpawnRuntimeHostOptions
): Promise<RuntimeHostClient | undefined> {
  return (await connectOrSpawnRuntimeHostWithOwnership(persistenceRoot, options))?.client;
}

export async function spawnRuntimeHost(
  persistenceRoot: string,
  options: SpawnRuntimeHostOptions
): Promise<SpawnedRuntimeHost> {
  await ensureRuntimeHostDirectory(path.dirname(runtimeHostPaths(persistenceRoot).registrationPath));
  const child = spawnRuntimeHostProcess(persistenceRoot, options);
  try {
    const client = await waitForSpawnedRuntimeHost(persistenceRoot, options, child);
    return { process: child, client };
  } catch (error) {
    if (child.exitCode === null) await terminateSpawnedHost(child);
    throw error;
  }
}

export async function findLatestInterruptedSession(persistenceRoot: string): Promise<string | undefined> {
  await ensureAgentDirs(persistenceRoot);
  // 先看 turns/ 目录：绝大多数启动没有任何中断检查点，避免扫描全部会话摘要。
  const turnsDir = path.join(agentDir(persistenceRoot), "turns");
  let turnFiles: string[];
  try {
    turnFiles = (await fs.readdir(turnsDir)).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!turnFiles.length) return undefined;
  const candidateIds = new Set(turnFiles.map((name) => name.slice(0, -5)));
  const summaries = await listSessionSummaries(persistenceRoot);
  for (const summary of summaries) {
    const sessionId = sessionIdFromFile(summary.fileName);
    if (!candidateIds.has(sessionId)) continue;
    if (await new TurnStore(persistenceRoot, sessionId).load()) return sessionId;
  }
  return undefined;
}

async function waitForSpawnedRuntimeHost(
  persistenceRoot: string,
  options: SpawnRuntimeHostOptions,
  child: ChildProcess
): Promise<RuntimeHostClient> {
  await waitForHostRegistration(persistenceRoot, child);
  const client = await connectRuntimeHost(persistenceRoot, {
    clientId: options.clientId,
    surface: options.surface,
    keepAlive: options.keepAlive,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    spawnOptions: toSpawnOptions(options)
  });
  if (!client) throw new Error("Runtime Host registration disappeared before attach.");
  return client;
}

function toSpawnOptions(options: SpawnRuntimeHostOptions): RuntimeHostSpawnOptions {
  return {
    lifecycleMode: options.lifecycleMode,
    idleGraceMs: options.idleGraceMs,
    workspaceRoot: options.workspaceRoot,
    configDir: options.configDir,
    attachmentRoot: options.attachmentRoot,
    sessionId: options.sessionId,
    resumeInterrupted: options.resumeInterrupted,
    entryPath: options.entryPath,
    electronAppPath: options.electronAppPath,
    browserAutomation: options.browserAutomation
  };
}
