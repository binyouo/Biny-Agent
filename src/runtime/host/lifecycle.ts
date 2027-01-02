import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { constants, existsSync, readFileSync, promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { globalAgentDir, globalConfigDir } from "../../config/paths.js";
import { installedVersion } from "../../utils/installation.js";
import { moveIntoPlace } from "../../utils/fs.js";
import { redactSecrets } from "../../utils/redaction.js";
import { localIpcEndpoint, secureLocalIpcEndpoint } from "../../utils/localIpc.js";
import { restrictWindowsPathAccess } from "../../utils/windowsSecurity.js";
import { asRecord } from "./protocol.js";
import {
  runtimeHostDirectoryName,
  runtimeHostMaxUnixSocketPathLength as maxUnixSocketPathLength,
  runtimeHostProtocolVersion as protocolVersion,
  runtimeHostStartupTimeoutMs as hostStartupTimeoutMs
} from "./protocol.js";
import { runtimeHostSpawnCircuitFor } from "./reconnect.js";
import { RuntimeHostProtocolMismatchError, RuntimeHostStartupError } from "./errors.js";
import type {
  HostRegistration,
  RuntimeHostLock,
  RuntimeHostPaths,
  RuntimeHostSpawnOptions
} from "./types.js";

const startupOutput = new WeakMap<ChildProcess, { bytes: Buffer; truncated: boolean }>();
const startupOutputLimit = 16 * 1024;

function captureStartupOutput(child: ChildProcess): void {
  const state = { bytes: Buffer.alloc(0), truncated: false };
  startupOutput.set(child, state);
  child.stderr?.on("data", (chunk: Buffer | string) => {
    const bytes = Buffer.concat([state.bytes, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    state.truncated ||= bytes.length > startupOutputLimit;
    state.bytes = Buffer.from(bytes.subarray(Math.max(0, bytes.length - startupOutputLimit)));
  });
  (child.stderr as (NodeJS.ReadableStream & { unref?(): void }) | null)?.unref?.();
}

function startupError(child: ChildProcess, reason: "timeout" | "process_exit", detail: number | null): RuntimeHostStartupError {
  const state = startupOutput.get(child);
  let output = state?.bytes.toString("utf8") ?? "";
  if (state?.truncated) output = output.includes("\n") ? output.slice(output.indexOf("\n") + 1) : "";
  output = redactSecrets(output).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "").trim();
  return new RuntimeHostStartupError(reason, detail, {
    pid: child.pid,
    signal: child.signalCode ?? undefined,
    stderr: output.length > 4_000 ? `${output.slice(0, 4_000)}\n[truncated]` : output || undefined
  });
}

export function runtimeHostPaths(
  persistenceRoot: string,
  environment = { platform: process.platform, temporaryDirectory: os.tmpdir(), agentRoot: globalAgentDir() }
): RuntimeHostPaths {
  const paths = environment.platform === "win32" ? path.win32 : path;
  const resolvedRoot = paths.resolve(persistenceRoot);
  const rootHash = createHash("sha256").update(resolvedRoot).digest("hex").slice(0, 24);
  const baseName = `biny-${rootHash}`;
  if (environment.platform === "win32") {
    const fileBase = paths.join(environment.agentRoot, "runtime-host", baseName);
    return {
      endpoint: localIpcEndpoint(fileBase, "win32"),
      registrationPath: `${fileBase}.json`,
      lockPath: `${fileBase}.lock`,
      rootHash
    };
  }
  const temporaryRoot = environment.temporaryDirectory;
  const preferredDirectory = path.join(temporaryRoot, runtimeHostDirectoryName);
  const fallbackDirectory = path.join("/tmp", runtimeHostDirectoryName);
  const preferred = path.join(preferredDirectory, `${baseName}.sock`);
  const directory = preferred.length <= maxUnixSocketPathLength ? preferredDirectory : fallbackDirectory;
  const endpoint = path.join(directory, `${baseName}.sock`);
  return {
    endpoint,
    registrationPath: `${endpoint}.json`,
    lockPath: `${endpoint}.lock`,
    rootHash
  };
}

export function spawnRuntimeHostProcess(
  persistenceRoot: string,
  options: RuntimeHostSpawnOptions
): ChildProcess {
  const endpoint = runtimeHostPaths(persistenceRoot).endpoint;
  const circuitError = runtimeHostSpawnCircuitFor(endpoint).failureError();
  if (circuitError) throw circuitError;
  const plan = runtimeHostLaunchPlan(persistenceRoot, options);
  const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const child = spawn(plan.executable, plan.args, {
    cwd: options.electronAppPath === undefined ? moduleRoot : path.resolve(options.workspaceRoot),
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: plan.env
  });
  captureStartupOutput(child);
  if (options.browserAutomation !== undefined) {
    child.send({ type: "biny.runtime-host.bootstrap", browserAutomation: options.browserAutomation }, (error) => {
      if (error) void terminateSpawnedHost(child);
    });
  }
  child.unref();
  child.channel?.unref();
  return child;
}

export interface RuntimeHostLaunchPlan {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export function runtimeHostLaunchPlan(
  persistenceRoot: string,
  options: RuntimeHostSpawnOptions,
  environment: Pick<NodeJS.Process, "platform" | "execPath"> = process
): RuntimeHostLaunchPlan {
  const entryPath = options.entryPath ?? process.env.BINY_RUNTIME_HOST_ENTRY ?? runtimeHostEntryPath();
  const nodeArgs = entryPath.endsWith(".ts") ? ["--import", "tsx", entryPath] : [entryPath];
  const hostArgs = [
    "--workspace-root",
    path.resolve(options.workspaceRoot),
    "--persistence-root",
    path.resolve(persistenceRoot),
    "--lifecycle-mode", options.lifecycleMode ?? "ephemeral",
    "--idle-grace-ms", String(options.idleGraceMs ?? 30_000),
    ...(options.configDir === undefined ? [] : ["--config-dir", path.resolve(options.configDir)]),
    ...(options.attachmentRoot === undefined ? [] : ["--attachment-root", path.resolve(options.attachmentRoot)]),
    ...(options.sessionId === undefined ? [] : ["--session-id", options.sessionId]),
    ...(options.resumeInterrupted === true ? ["--resume-interrupted"] : []),
    ...(options.browserAutomation === undefined ? [] : ["--browser-automation-bootstrap"])
  ];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BINY_BROWSER_CONTROL_ENDPOINT;
  delete env.BINY_BROWSER_CONTROL_TOKEN;
  delete env.BINY_BROWSER_PROJECT_ID;
  if (options.electronAppPath !== undefined) {
    delete env.ELECTRON_RUN_AS_NODE;
    return {
      executable: environment.execPath,
      args: [path.resolve(options.electronAppPath), "--biny-runtime-host", ...hostArgs],
      env
    };
  }
  if (process.versions.electron === undefined
    && existsSync(path.join(options.configDir ?? globalConfigDir(), "credentials.enc"))) {
    const desktop = desktopApplicationLaunch(options.configDir ?? globalConfigDir(), environment.platform);
    delete env.ELECTRON_RUN_AS_NODE;
    return { executable: desktop.executable, args: [desktop.appPath, "--biny-runtime-host", ...hostArgs], env };
  }
  if (process.versions.electron !== undefined) env.ELECTRON_RUN_AS_NODE = "1";
  return { executable: environment.execPath, args: [...nodeArgs, ...hostArgs], env };
}

/** 按这些参数启动的 Host 会是哪个版本；借桌面版启动又读不出它的版本时返回 unknown，调用方不据此替换。 */
export function runtimeHostLaunchVersion(options: Pick<RuntimeHostSpawnOptions, "configDir" | "electronAppPath">): string {
  const configDir = options.configDir ?? globalConfigDir();
  if (options.electronAppPath !== undefined || process.versions.electron !== undefined || !existsSync(path.join(configDir, "credentials.enc"))) return installedVersion();
  try {
    const { version } = asRecord(JSON.parse(readFileSync(path.join(desktopApplicationLaunch(configDir).appPath, "package.json"), "utf8")));
    return typeof version === "string" ? version : "unknown";
  } catch { return "unknown"; }
}

export interface DesktopLaunch {
  executable: string;
  appPath: string;
  /** 界面程序与后台程序不是同一个文件时，单独记下界面程序。 */
  window?: string;
}

export function desktopApplicationLaunch(configDir = globalConfigDir(), platform: NodeJS.Platform = process.platform): DesktopLaunch {
  const remembered = path.join(configDir, "desktop-host.json");
  if (existsSync(remembered)) {
    const launch = asRecord(JSON.parse(readFileSync(remembered, "utf8")));
    if (typeof launch.executable !== "string" || typeof launch.appPath !== "string"
      || !path.isAbsolute(launch.executable) || !path.isAbsolute(launch.appPath)
      || !existsSync(launch.executable) || !existsSync(launch.appPath)) {
      throw new Error("保存的 Biny Desktop 启动位置已失效，请重新打开已安装的 Biny Desktop。");
    }
    return { executable: launch.executable, appPath: launch.appPath, ...typeof launch.window === "string" && existsSync(launch.window) ? { window: launch.window } : {} };
  }
  const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  if (existsSync(path.join(moduleRoot, "out/main/index.js"))) {
    try {
      const executable = createRequire(import.meta.url)("electron") as unknown;
      if (typeof executable === "string" && existsSync(executable)) return { executable, appPath: moduleRoot };
    } catch (error) {
      if (asRecord(error).code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  for (const app of platform === "darwin" ? [path.join("/Applications", "Biny.app"), path.join(os.homedir(), "Applications", "Biny.app")] : []) {
    // 后面一组是 0.1.3 及更早的 Electron 版，仍可能装在同一位置。
    for (const [helper, entry] of [["electron/Electron.app/Contents/MacOS/Electron", "runtime/shared"], ["../MacOS/Biny", "app.asar"]] as const) {
      const executable = path.join(app, "Contents/Resources", helper), appPath = path.join(app, "Contents/Resources", entry);
      if (existsSync(executable) && existsSync(appPath)) return { executable, appPath };
    }
  }
  throw new Error("模型凭据保存在 Desktop 加密存储中，需要可启动的 Biny Desktop。开发工作区请先运行 pnpm build:desktop-main；安装后请打开一次 Biny Desktop 以登记启动位置。");
}

/**
 * 当前进程启动别的项目的 Host 时用的程序入口。由桌面应用带起来的 Host 用同一个应用入口，才读得到加密保存的模型凭据；
 * 命令行带起来的返回 undefined，按平常的方式启动。
 */
export function currentHostAppPath(configDir?: string, argv: readonly string[] = process.argv): string | undefined {
  const flag = argv.indexOf("--biny-runtime-host");
  if (flag >= 2) return argv[flag - 1];
  return process.versions.electron === undefined ? undefined : desktopApplicationLaunch(configDir ?? globalConfigDir()).appPath;
}

export async function registerDesktopRuntimeHost(launch: DesktopLaunch & { configDir: string }): Promise<void> {
  await fs.mkdir(launch.configDir, { recursive: true });
  const target = path.join(launch.configDir, "desktop-host.json");
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ executable: launch.executable, appPath: launch.appPath, window: launch.window }), { mode: 0o600 });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export function runtimeHostEntryPath(): string {
  const current = fileURLToPath(import.meta.url);
  return path.join(path.dirname(current), `../hostProcess${current.endsWith(".ts") ? ".ts" : ".js"}`);
}

export async function waitForHostRegistration(
  persistenceRoot: string,
  child: ChildProcess,
  timeoutMs = process.platform === "win32" ? 150_000 : hostStartupTimeoutMs
): Promise<HostRegistration> {
  const circuit = runtimeHostSpawnCircuitFor(runtimeHostPaths(persistenceRoot).endpoint);
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const failure = startupError(child, "process_exit", child.exitCode);
      circuit.recordFailure(failure);
      const circuitError = circuit.failureError();
      if (circuitError) throw circuitError;
      throw failure;
    }
    const registration = await readRegistration(runtimeHostPaths(persistenceRoot));
    if (registration) {
      if (isProcessAlive(registration.pid)) {
        circuit.recordSuccess();
        return registration;
      }
      await removeStaleRegistration(registration);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    const failure = startupError(child, "process_exit", child.exitCode);
    circuit.recordFailure(failure);
    const circuitError = circuit.failureError();
    if (circuitError) throw circuitError;
    throw failure;
  }
  const finalRegistration = await readRegistration(runtimeHostPaths(persistenceRoot));
  if (finalRegistration && isProcessAlive(finalRegistration.pid)) {
    circuit.recordSuccess();
    return finalRegistration;
  }
  await terminateSpawnedHost(child);
  const failure = startupError(child, "timeout", timeoutMs);
  circuit.recordFailure(failure);
  const circuitError = circuit.failureError();
  if (circuitError) throw circuitError;
  throw failure;
}

export async function terminateSpawnedHost(child: ChildProcess, graceMs = 250): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hardTimer);
      child.off("exit", finish);
      child.off("error", finish);
      resolve();
    };
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
    }, graceMs);
    const hardTimer = setTimeout(finish, Math.max(graceMs + 1_000, 1_000));
    child.once("exit", finish);
    child.once("error", finish);
    if (child.exitCode !== null || child.signalCode !== null) queueMicrotask(finish);
  });
}

export async function waitForHostExit(paths: RuntimeHostPaths, registration: HostRegistration): Promise<void> {
  const deadline = Date.now() + hostStartupTimeoutMs;
  while (Date.now() < deadline) {
    const current = await readRegistration(paths);
    if (!isProcessAlive(registration.pid)) return;
    if (current && current.hostEpoch !== registration.hostEpoch && current.pid !== registration.pid) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Runtime Host process ${String(registration.pid)} did not stop within ${String(hostStartupTimeoutMs)}ms.`);
}

export function currentRuntimeHostIdentity(options?: Pick<RuntimeHostSpawnOptions, "configDir">): { configRoot: string; agentRoot: string } {
  return {
    configRoot: path.resolve(options?.configDir ?? globalConfigDir()),
    agentRoot: path.resolve(globalAgentDir())
  };
}

export function registrationMatchesCurrentEnvironment(
  registration: HostRegistration,
  options?: Pick<RuntimeHostSpawnOptions, "configDir">
): boolean {
  const identity = currentRuntimeHostIdentity(options);
  return registration.configRoot === identity.configRoot && registration.agentRoot === identity.agentRoot;
}

export async function readRegistration(paths: RuntimeHostPaths): Promise<HostRegistration | undefined> {
  try {
    const raw = await readPrivateHostFile(paths.registrationPath);
    if (raw === undefined) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    const registration = asRecord(parsed);
    if (
      !Number.isSafeInteger(registration.protocolVersion)
      || registration.endpoint !== paths.endpoint
      || registration.rootHash !== paths.rootHash
      || typeof registration.token !== "string"
      || typeof registration.hostEpoch !== "string"
      || typeof registration.persistenceRoot !== "string"
      || !Number.isSafeInteger(registration.pid)
    ) return undefined;
    return {
      protocolVersion: registration.protocolVersion as number,
      appVersion: typeof registration.appVersion === "string" ? registration.appVersion : undefined,
      endpoint: paths.endpoint,
      registrationPath: paths.registrationPath,
      lockPath: paths.lockPath,
      rootHash: paths.rootHash,
      persistenceRoot: registration.persistenceRoot,
      configRoot: typeof registration.configRoot === "string" ? path.resolve(registration.configRoot) : undefined,
      agentRoot: typeof registration.agentRoot === "string" ? path.resolve(registration.agentRoot) : undefined,
      hostEpoch: registration.hostEpoch,
      token: registration.token,
      pid: registration.pid as number,
      createdAt: typeof registration.createdAt === "string" ? registration.createdAt : ""
    };
  } catch {
    return undefined;
  }
}

export async function writeRegistration(registration: HostRegistration): Promise<void> {
  const temporary = `${registration.registrationPath}.${randomUUID()}.tmp`;
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(temporary, hostWriteNewFlags(), 0o600);
    await handle.writeFile(`${JSON.stringify(registration)}\n`, "utf8");
    if (process.platform !== "win32") await handle.chmod(0o600);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await moveIntoPlace(temporary, registration.registrationPath);
  } finally {
    await handle?.close().catch(() => undefined);
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

class RuntimeHostLockBusyError extends Error {}

export async function acquireHostLock(paths: RuntimeHostPaths, persistenceRoot: string): Promise<RuntimeHostLock> {
  const ownerLock = await acquireHostLockGate(paths, persistenceRoot);
  try {
    const registration = await readRegistration(paths);
    const lockStat = await statIfPresent(paths.lockPath);
    const lockPid = lockStat ? await readLockPid(paths.lockPath) : undefined;

    if (registration && isProcessAlive(registration.pid)) {
      if (registration.protocolVersion !== protocolVersion) {
        throw new RuntimeHostProtocolMismatchError(registration.protocolVersion, protocolVersion, registration.pid);
      }
      throw alreadyRunningError(persistenceRoot);
    }
    if (lockStat && lockPid === undefined) {
      throw new Error("Runtime Host lock exists without a valid owner PID; refusing to remove it.");
    }
    if (lockPid !== undefined && isProcessAlive(lockPid)) throw alreadyRunningError(persistenceRoot);

    if (registration || lockStat) {
      await removeStaleRegistrationArtifacts(registration ?? registrationForPaths(paths, persistenceRoot));
    }
    await removeAbandonedHostLockTemps(paths);
    await publishHostLock(paths.lockPath, process.pid);
    return ownerLock;
  } catch (error) {
    await ownerLock.close().catch(() => undefined);
    throw error;
  }
}

function alreadyRunningError(persistenceRoot: string): Error {
  return new Error(`Runtime Host is already running or starting for ${path.resolve(persistenceRoot)}.`);
}

async function acquireHostLockGate(paths: RuntimeHostPaths, persistenceRoot: string): Promise<RuntimeHostLock> {
  const databasePath = `${paths.lockPath}.authority.sqlite`;
  await ensurePrivateHostLockDatabase(databasePath);
  const database = new DatabaseSync(databasePath, { timeout: 0 });
  try {
    database.exec("BEGIN IMMEDIATE");
    database.exec("PRAGMA user_version = 1");
  } catch (error) {
    try { database.exec("ROLLBACK"); } catch {}
    database.close();
    if (isSqliteBusy(error)) throw new RuntimeHostLockBusyError(alreadyRunningError(persistenceRoot).message);
    throw error;
  }
  let closed = false;
  return {
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        database.exec("ROLLBACK");
      } finally {
        database.close();
      }
    }
  };
}

async function ensurePrivateHostLockDatabase(databasePath: string): Promise<void> {
  try {
    const handle = await fs.open(
      databasePath,
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | hostNoFollowFlag(),
      0o600
    );
    await handle.close();
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
  }
  const stat = await fs.lstat(databasePath);
  if (!isPrivateHostFile(stat)) throw new Error("Runtime Host lock authority must be a private, owned file.");
  if (process.platform !== "win32") await fs.chmod(databasePath, 0o600);
}

function isSqliteBusy(error: unknown): boolean {
  return error instanceof Error && /database (?:table )?is locked/u.test(error.message);
}

async function publishHostLock(lockPath: string, pid: number): Promise<void> {
  const temporaryPath = `${lockPath}.${randomUUID()}.tmp`;
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(temporaryPath, hostWriteNewFlags(), 0o600);
    await handle.writeFile(`${String(pid)}\n`, "utf8");
    if (process.platform !== "win32") await handle.chmod(0o600);
    await handle.sync();
    await fs.link(temporaryPath, lockPath);
  } finally {
    await handle?.close().catch(() => undefined);
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

async function removeAbandonedHostLockTemps(paths: RuntimeHostPaths): Promise<void> {
  const prefix = `${path.basename(paths.lockPath)}.`;
  const entries = await fs.readdir(path.dirname(paths.lockPath));
  for (const entry of entries) {
    if (!entry.startsWith(prefix) || !/^[0-9a-f-]{36}\.tmp$/u.test(entry.slice(prefix.length))) continue;
    const temporaryPath = path.join(path.dirname(paths.lockPath), entry);
    const stat = await statIfPresent(temporaryPath);
    if (stat?.isFile() && stat.nlink <= 2 && hasPrivateHostMode(stat) && isOwnedByCurrentUser(stat)) {
      await fs.rm(temporaryPath, { force: true });
    }
  }
}

export async function readLockPid(lockPath: string): Promise<number | undefined> {
  let handle: FileHandle | undefined;
  try {
    const before = await fs.lstat(lockPath);
    if (!before.isFile()) return undefined;
    handle = await fs.open(lockPath, constants.O_RDONLY | hostNoFollowFlag());
    const stat = await handle.stat();
    if (
      !stat.isFile()
      || stat.ino !== before.ino || stat.dev !== before.dev
      || (stat.nlink !== 1 && stat.nlink !== 2)
      || !hasPrivateHostMode(stat)
      || !isOwnedByCurrentUser(stat)
    ) return undefined;
    const pid = Number((await handle.readFile("utf8")).trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function statIfPresent(filePath: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

export async function removeStaleRegistration(registration: HostRegistration): Promise<void> {
  const paths: RuntimeHostPaths = {
    endpoint: registration.endpoint,
    registrationPath: registration.registrationPath,
    lockPath: registration.lockPath,
    rootHash: registration.rootHash
  };
  let ownerLock: RuntimeHostLock;
  try {
    ownerLock = await acquireHostLockGate(paths, registration.persistenceRoot);
  } catch (error) {
    if (error instanceof RuntimeHostLockBusyError) return;
    throw error;
  }
  try {
    const current = await readRegistration(paths);
    if (current && current.hostEpoch !== registration.hostEpoch) return;
    if (current && isProcessAlive(current.pid)) return;
    const lockStat = await statIfPresent(paths.lockPath);
    if (lockStat) {
      const lockPid = await readLockPid(paths.lockPath);
      if (lockPid === undefined || isProcessAlive(lockPid)) return;
    }
    await removeStaleRegistrationArtifacts(current ?? registration);
    await removeAbandonedHostLockTemps(paths);
  } finally {
    await ownerLock.close();
  }
}

async function removeStaleRegistrationArtifacts(registration: HostRegistration): Promise<void> {
  await fs.rm(registration.registrationPath, { force: true });
  await removeSocketIfStale(registration.endpoint);
  await fs.rm(registration.lockPath, { force: true });
}

function registrationForPaths(paths: RuntimeHostPaths, persistenceRoot: string): HostRegistration {
  return {
    protocolVersion,
    endpoint: paths.endpoint,
    registrationPath: paths.registrationPath,
    lockPath: paths.lockPath,
    rootHash: paths.rootHash,
    persistenceRoot: path.resolve(persistenceRoot),
    configRoot: undefined,
    agentRoot: undefined,
    hostEpoch: "",
    token: "",
    pid: 0,
    createdAt: ""
  };
}

export async function removeRegistration(registration: HostRegistration): Promise<void> {
  const current = await readRegistration({
    endpoint: registration.endpoint,
    registrationPath: registration.registrationPath,
    lockPath: registration.lockPath,
    rootHash: registration.rootHash
  });
  const ownsRegistration = current?.hostEpoch === registration.hostEpoch;
  const lockPid = await readLockPid(registration.lockPath);
  const ownsLock = lockPid === undefined || lockPid === registration.pid;
  if (ownsRegistration) await fs.rm(registration.registrationPath, { force: true });
  if (ownsRegistration || (current === undefined && ownsLock)) await removeSocketIfStale(registration.endpoint);
  if (ownsLock) await fs.rm(registration.lockPath, { force: true });
}

export async function removeSocketIfStale(endpoint: string): Promise<void> {
  if (process.platform === "win32") return;
  try {
    const stat = await fs.lstat(endpoint);
    if (stat.isSymbolicLink()) {
      await fs.unlink(endpoint);
      return;
    }
    if (!stat.isSocket() || !isOwnedByCurrentUser(stat)) {
      throw new Error("Runtime Host endpoint must be an owned Unix socket.");
    }
    await fs.unlink(endpoint);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

export async function ensureRuntimeHostDirectory(directory: string): Promise<void> {
  let stat: Stats;
  try {
    stat = await fs.lstat(directory);
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    stat = await fs.lstat(directory);
  }
  const realParent = await fs.realpath(path.dirname(directory));
  const realDirectory = await fs.realpath(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || realDirectory !== path.join(realParent, path.basename(directory))) {
    throw new Error("Runtime Host directory must be a real directory.");
  }
  if (!isOwnedByCurrentUser(stat)) throw new Error("Runtime Host directory is not owned by the current user.");
  if (process.platform === "win32") await secureWindowsHostDirectory(directory);
  else await fs.chmod(directory, 0o700);
}

const windowsHostDirectories = new Map<string, Promise<void>>();
async function secureWindowsHostDirectory(directory: string): Promise<void> {
  let securing = windowsHostDirectories.get(directory);
  if (!securing) {
    securing = restrictWindowsPathAccess(directory, "directory").catch((error: unknown) => {
      windowsHostDirectories.delete(directory);
      throw error;
    });
    windowsHostDirectories.set(directory, securing);
  }
  await securing;
}

export async function readPrivateHostFile(filePath: string): Promise<string | undefined> {
  let handle: FileHandle | undefined;
  try {
    const before = await fs.lstat(filePath);
    if (!isPrivateHostFile(before)) return undefined;
    handle = await fs.open(filePath, constants.O_RDONLY | hostNoFollowFlag());
    const stat = await handle.stat();
    if (!isPrivateHostFile(stat) || stat.ino !== before.ino || stat.dev !== before.dev) return undefined;
    return await handle.readFile("utf8");
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function secureRuntimeSocket(endpoint: string): Promise<void> {
  if (process.platform === "win32") {
    await secureLocalIpcEndpoint(endpoint);
    return;
  }
  const stat = await fs.lstat(endpoint);
  if (!stat.isSocket() || !isOwnedByCurrentUser(stat)) {
    throw new Error("Runtime Host endpoint must be an owned Unix socket.");
  }
  await fs.chmod(endpoint, 0o600);
}

export function hostWriteNewFlags(): number {
  return constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | hostNoFollowFlag();
}

export function hostNoFollowFlag(): number {
  if (process.platform === "win32") return 0;
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

export function isPrivateHostFile(stat: Stats): boolean {
  return stat.isFile()
    && stat.nlink === 1
    && hasPrivateHostMode(stat)
    && isOwnedByCurrentUser(stat);
}

function hasPrivateHostMode(stat: Stats): boolean {
  return process.platform === "win32" || (stat.mode & 0o077) === 0;
}

export function isOwnedByCurrentUser(stat: Stats): boolean {
  const uid = process.getuid?.();
  return uid === undefined || stat.uid === uid;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}

export function isConnectionRefused(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return code === "ECONNREFUSED" || code === "ENOENT" || code === "EPIPE";
}

export function isNoSuchProcess(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === "ESRCH";
}

export function assertAllowedKeys(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unexpected = Object.keys(record).find((key) => !allowed.includes(key));
  if (unexpected !== undefined) throw new Error(`${label} contains unsupported field: ${unexpected}.`);
}

export function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

export function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
