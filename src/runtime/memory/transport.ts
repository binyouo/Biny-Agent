import { createServer, request, type ClientRequest, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Writable } from "node:stream";
import { globalAgentDir, globalConfigDir } from "../../config/paths.js";
import { dataKeyHandoff, hasDataKey } from "../../config/sealedFile.js";
import { secureLocalIpcEndpoint } from "../../utils/localIpc.js";
import {
  acquireHostLock, desktopApplicationLaunch, ensureRuntimeHostDirectory, isProcessAlive, readRegistration, removeRegistration,
  removeSocketIfStale, runtimeHostLaunchPlan, runtimeHostPaths, terminateSpawnedHost, writeRegistration
} from "../host/lifecycle.js";
import { runtimeHostProtocolVersion } from "../host/protocol.js";
import type { HostRegistration } from "../host/types.js";
import type { AgentMemoryOwner } from "./owner.js";

const maximumBodyBytes = 16 * 1024 * 1024;

export async function canonicalMemoryRoot(root: string): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  return realpath(root);
}

export function memoryOwnerPaths(root: string) {
  return runtimeHostPaths(path.join(root, ".memory-owner"));
}

export async function serveMemoryOwner(root: string, configRoot: string, owner: AgentMemoryOwner, lifecycle?: {
  idleGraceMs: number;
  onIdle(): void;
}): Promise<{ close(): Promise<void> }> {
  const paths = memoryOwnerPaths(root);
  const lock = await (async () => {
    await ensureRuntimeHostDirectory(path.dirname(paths.registrationPath));
    return acquireHostLock(paths, path.join(root, ".memory-owner"));
  })().catch(async error => {
    await owner.close();
    throw error;
  });
  const registration: HostRegistration = {
    ...paths, persistenceRoot: path.join(root, ".memory-owner"), agentRoot: root, configRoot,
    protocolVersion: runtimeHostProtocolVersion, hostEpoch: randomUUID(), token: randomUUID(),
    pid: process.pid, createdAt: new Date().toISOString()
  };
  let closing = false;
  let activeRequests = 0;
  let idleSince: number | undefined;
  const clients = new Set<import("node:http").ServerResponse>();
  const server = createServer((req, res) => {
    void (async () => {
      if (closing) throw new Error("Memory owner is closing.");
      if (req.headers.authorization !== `Bearer ${registration.token}`) {
        res.writeHead(401).end();
        return;
      }
      if (req.method === "GET" && req.url === "/lease") {
        idleSince = undefined;
        clients.add(res);
        res.once("close", () => { clients.delete(res); });
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.flushHeaders();
        return;
      }
      if (req.method !== "POST" || req.url !== "/memory") {
        res.writeHead(404).end();
        return;
      }
      activeRequests += 1;
      idleSince = undefined;
      try {
        const body = JSON.parse(await readBody(req)) as unknown;
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid memory request.");
        const input = body as Record<string, unknown>;
        if (typeof input.action !== "string" || !input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)) {
          throw new Error("Invalid memory request.");
        }
        const controller = new AbortController();
        const maintenance = ["sleep.run", "embedding.rebuild", "embedding.download", "embedding.remove", "maintain"].includes(input.action);
        const disconnect = () => { if (!res.writableEnded && !maintenance) controller.abort(); };
        res.once("close", disconnect);
        try {
          const result = await owner.execute(input.action, input.payload as Record<string, unknown>, controller.signal);
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result: result ?? null }));
        } finally { res.off("close", disconnect); }
      } finally { activeRequests -= 1; }
    })().catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  });
  server.requestTimeout = 30_000;
  try {
    await removeSocketIfStale(paths.endpoint);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(paths.endpoint, resolve); });
    await secureLocalIpcEndpoint(paths.endpoint);
    await writeRegistration(registration);
  } catch (error) {
    server.closeAllConnections();
    await Promise.allSettled([closeServer(server), owner.close(), lock.close()]);
    throw error;
  }
  const idleTimer = lifecycle && setInterval(() => {
    if (closing) return;
    if (clients.size || activeRequests || owner.hasPendingWork) { idleSince = undefined; return; }
    idleSince ??= performance.now();
    if (performance.now() - idleSince < lifecycle.idleGraceMs) return;
    closing = true;
    lifecycle.onIdle();
  }, Math.min(1_000, Math.max(10, lifecycle.idleGraceMs)));
  idleTimer?.unref();
  let closingPromise: Promise<void> | undefined;
  return {
    close() {
      closingPromise ??= (async () => {
        closing = true;
        if (idleTimer) clearInterval(idleTimer);
        const closed = closeServer(server);
        const ownerResult = await Promise.allSettled([owner.close()]);
        server.closeAllConnections();
        const results = [...ownerResult, ...await Promise.allSettled([closed, removeRegistration(registration), lock.close()])];
        const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
        if (failures.length) throw new AggregateError(failures, "Memory owner cleanup failed.");
      })();
      return closingPromise;
    }
  };
}

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function readBody(stream: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maximumBodyBytes) throw new Error("Memory request exceeds the message limit.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const leases = new Map<string, { epoch: string; request: ClientRequest; ready: Promise<void> }>();

async function retainMemoryOwner(registration: HostRegistration): Promise<void> {
  const key = registration.endpoint;
  const existing = leases.get(key);
  if (existing?.epoch === registration.hostEpoch) return existing.ready;
  existing?.request.destroy();
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const req = request({ socketPath: key, method: "GET", path: "/lease",
    headers: { authorization: `Bearer ${registration.token}` } }, res => {
    req.setTimeout(0);
    if (res.statusCode !== 200) {
      res.resume();
      rejectReady(new Error(`Memory owner cannot retain clients (HTTP ${res.statusCode}); restart the owner.`));
      return;
    }
    res.resume();
    req.socket?.unref();
    resolveReady();
  });
  const lease = { epoch: registration.hostEpoch, request: req, ready };
  leases.set(key, lease);
  req.on("error", rejectReady);
  req.on("close", () => { if (leases.get(key) === lease) leases.delete(key); });
  req.setTimeout(5_000, () => { req.destroy(new Error("Memory owner client retention timed out.")); });
  req.end();
  return ready;
}

export async function memoryRequest<T>(registration: HostRegistration, action: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const retention = retainMemoryOwner(registration);
  if (signal) {
    let abort!: () => void;
    try {
      await Promise.race([retention, new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      })]);
    } finally { signal.removeEventListener("abort", abort); }
  } else await retention;
  signal?.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const req = request({ socketPath: registration.endpoint, method: "POST", path: "/memory", signal,
      headers: { authorization: `Bearer ${registration.token}`, "content-type": "application/json" }
    }, res => {
      void readBody(res).then(body => {
        const result = JSON.parse(body) as { result: T; error?: string };
        if (res.statusCode !== 200) throw new Error(result.error ?? `Memory owner returned HTTP ${res.statusCode}.`);
        resolve(result.result);
      }).catch(reject);
    });
    req.on("error", reject);
    req.end(JSON.stringify({ action, payload }));
  });
}

const starting = new Map<string, Promise<HostRegistration>>();

export async function discoverMemoryOwner(root = globalAgentDir(), configRoot = globalConfigDir(), start = true): Promise<HostRegistration | undefined> {
  const canonical = start ? await canonicalMemoryRoot(root) : await realpath(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (canonical === undefined) return undefined;
  const paths = memoryOwnerPaths(canonical);
  const current = await readRegistration(paths);
  if (current && isProcessAlive(current.pid)) {
    if (current.protocolVersion !== runtimeHostProtocolVersion || current.agentRoot !== canonical
      || path.resolve(current.configRoot ?? "") !== path.resolve(configRoot)) {
      throw new Error("Memory owner has a different protocol or configuration root; stop that owner before changing environments.");
    }
    return current;
  }
  if (!start) return undefined;
  let pending = starting.get(canonical);
  if (!pending) {
    pending = spawnMemoryOwner(canonical, configRoot);
    starting.set(canonical, pending);
    void pending.finally(() => { if (starting.get(canonical) === pending) starting.delete(canonical); }).catch(() => undefined);
  }
  return pending;
}

// 由自带运行时的桌面客户端在进程内指定，不覆盖其他客户端的磁盘登记。
let desktopMemoryEntry: string | undefined;
export function setDesktopMemoryEntry(appPath: string): void {
  desktopMemoryEntry = path.resolve(appPath);
}

async function spawnMemoryOwner(root: string, configRoot: string): Promise<HostRegistration> {
  const currentFile = fileURLToPath(import.meta.url);
  const entryPath = path.join(path.dirname(currentFile), `../memoryProcess${currentFile.endsWith(".ts") ? ".ts" : ".js"}`);
  const plan = runtimeHostLaunchPlan(path.join(root, ".memory-owner"), {
    workspaceRoot: root, configDir: configRoot, entryPath, lifecycleMode: "service",
    electronAppPath: process.versions.electron === undefined && !(hasDataKey() && desktopMemoryEntry) ? undefined : desktopMemoryEntry ?? desktopApplicationLaunch(configRoot).appPath
  });
  const args = plan.args.map(arg => arg === "--biny-runtime-host" ? "--biny-memory-owner" : arg);
  const key = dataKeyHandoff(3);
  const child = spawn(plan.executable, args, {
    env: { ...plan.env, ...key.env, BINY_AGENT_DIR: root }, detached: true, windowsHide: true,
    stdio: ["ignore", "ignore", "ignore", ...key.pipe ? ["pipe" as const] : []]
  });
  key.send(child.stdio[3] as Writable | undefined);
  let failure: Error | undefined;
  child.once("error", error => { failure = error; });
  child.unref();
  // Windows 首次启动要设置目录权限，程序文件还会先被安全软件扫描一遍，和 Host 用同样的上限。
  const deadline = Date.now() + (process.platform === "win32" ? 150_000 : 15_000);
  while (Date.now() < deadline) {
    const registered = await readRegistration(memoryOwnerPaths(root));
    if (registered && isProcessAlive(registered.pid)) return registered;
    if (failure) throw failure;
    await new Promise<void>(resolve => setTimeout(resolve, 25));
  }
  if (child.exitCode === null) await terminateSpawnedHost(child);
  throw new Error("Memory owner did not become ready.");
}
