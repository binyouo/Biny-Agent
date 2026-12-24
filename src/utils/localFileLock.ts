import { randomBytes } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, promises as fs, realpathSync, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { restrictWindowsPathAccess } from "./windowsSecurity.js";

const lockTimeoutMs = 5_000;
const lockPollMs = 25;
const maxLockBytes = 16 * 1024;

interface FileIdentity {
  dev: number;
  ino: number;
}

interface LockAuthority {
  identity: FileIdentity;
  assertBinding(): void;
  close(): void;
}

interface OwnerRecord {
  pid?: unknown;
  nonce?: unknown;
  authority?: unknown;
}

class OwnerMarkerChangedError extends Error {
  constructor() { super("Local file lock changed during access."); }
}

export interface LocalFileWriteLockOptions {
  unownedLegacyMarkerGraceMs?: number;
  /** 默认等 5 秒；持有者要等网络时放宽。 */
  waitMs?: number;
  signal?: AbortSignal;
  /** 锁放在项目里。移动硬盘可能没有访问权限可设，也可能换到别的电脑用，Windows 上不把目录收紧给当前用户。 */
  inProject?: boolean;
}

export async function withLocalFileWriteLock<T>(root: string, lockFileName: string, operation: () => Promise<T>, options: LocalFileWriteLockOptions = {}): Promise<T> {
  const legacyGraceMs = options.unownedLegacyMarkerGraceMs ?? 0;
  if (!Number.isSafeInteger(legacyGraceMs) || legacyGraceMs < 0) throw new Error("Legacy lock grace must be a non-negative integer.");
  if (!lockFileName || lockFileName === "." || lockFileName === ".." || path.basename(lockFileName) !== lockFileName) throw new Error("Lock name must be a file name.");
  const restrict = process.platform === "win32" && !options.inProject;
  await ensureRealDirectory(root, restrict);
  const directory = await fs.realpath(path.resolve(root));
  const directoryIdentity = await fs.lstat(directory);
  const lockPath = path.join(directory, lockFileName);
  const deadline = Date.now() + (options.waitMs ?? lockTimeoutMs);
  let authority: LockAuthority | undefined;
  while (!authority) {
    options.signal?.throwIfAborted();
    authority = await tryAcquireAuthority(lockPath, directoryIdentity, restrict);
    if (!authority) await waitForLock(deadline);
  }

  let handle: FileHandle | undefined;
  try {
    const nonce = randomBytes(8).toString("hex");
    while (!handle) {
      authority.assertBinding();
      try {
        handle = await fs.open(lockPath, writeNewFlags(), 0o600);
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
        if (await removeDeadOwnerLock(lockPath, authority, legacyGraceMs)) continue;
        await waitForLock(deadline);
        options.signal?.throwIfAborted();
      }
    }
    // 锁标记只在当前进程存活期间存在，并在释放时立即 unlink；写入 OS 页缓存后同机进程立即可见，
    // 无需额外对临时锁文件执行高耗时的磁盘 fsync。
    await handle.writeFile(`${JSON.stringify({ pid: process.pid, nonce, authority: authority.identity })}\n`, "utf8");
    await handle.chmod(0o600);
    const identity = await assertLockBinding(lockPath, handle);
    authority.assertBinding();
    try {
      return await operation();
    } finally {
      authority.assertBinding();
      await assertLockBinding(lockPath, handle, identity);
      await assertOwnerNonce(lockPath, nonce);
      authority.assertBinding();
      await fs.unlink(lockPath);
    }
  } finally {
    await handle?.close().catch(() => undefined);
    authority.close();
  }
}

async function waitForLock(deadline: number): Promise<void> {
  if (Date.now() >= deadline) throw new Error("Timed out waiting for the local file write lock.");
  await new Promise<void>((resolve) => setTimeout(resolve, lockPollMs));
}

async function tryAcquireAuthority(lockPath: string, directoryIdentity: FileIdentity, restrict: boolean): Promise<LockAuthority | undefined> {
  const directory = path.dirname(lockPath);
  const databasePath = `${lockPath}.authority.sqlite`;
  const assertDirectory = (): void => {
    const stat = lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory() || !sameIdentity(stat, directoryIdentity)
      || realpathSync(directory) !== directory) throw new Error("Local file lock directory changed during access.");
  };
  assertDirectory();
  try {
    const descriptor = openSync(databasePath, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | noFollowFlag(), 0o600);
    closeSync(descriptor);
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
  }
  const identityAtPath = (): FileIdentity & { size: number } => {
    assertDirectory();
    const stat = lstatSync(databasePath);
    const uid = process.getuid?.();
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size > (process.platform === "darwin" ? 1 : 0)
      || (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || (uid !== undefined && stat.uid !== uid)))) {
      throw new Error("Local file lock authority must be an empty, private, owned single-link file.");
    }
    for (const suffix of ["-journal", "-wal", "-shm"]) {
      try { lstatSync(`${databasePath}${suffix}`); } catch (error) {
        if (isNotFound(error)) continue;
        throw error;
      }
      throw new Error("Local file lock authority has an unexpected SQLite side file.");
    }
    return { dev: stat.dev, ino: stat.ino, size: stat.size };
  };
  let identity = identityAtPath();
  const assertBinding = (): void => {
    if (!sameIdentity(identity, identityAtPath())) throw new Error("Local file lock authority changed during access.");
  };
  if (restrict) {
    await restrictOnce(databasePath, "file", identity);
    assertBinding();
  }
  const database = new DatabaseSync(databasePath, { timeout: 0 });
  try {
    // macOS 的 exFAT、FAT32 上，空文件没有固定编号，SQLite 打开时会先写入一个字节，此后才固定。
    const opened = identityAtPath();
    if (identity.size === 0 && opened.size === 1 && identity.dev === opened.dev) identity = opened;
    assertBinding();
    database.exec("PRAGMA journal_mode = MEMORY; BEGIN IMMEDIATE");
    assertBinding();
  } catch (error) {
    database.close();
    if (error instanceof Error && /database (?:table )?is locked/u.test(error.message)) return undefined;
    throw error;
  }
  let closed = false;
  return {
    identity: { dev: identity.dev, ino: identity.ino },
    assertBinding,
    close(): void {
      if (closed) return;
      closed = true;
      try { database.exec("ROLLBACK"); } finally { database.close(); }
    }
  };
}

async function ensureRealDirectory(root: string, restrict: boolean): Promise<void> {
  try {
    const stat = await fs.lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Local storage root must be a real directory.");
  } catch (error) {
    if (!isNotFound(error)) throw error;
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
  }
  const stat = await fs.lstat(root);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("Local storage root must be a real directory.");
  }
  if (restrict) await restrictOnce(root, "directory", stat);
  else if (process.platform !== "win32") await fs.chmod(root, 0o700);
}

const restrictedPaths = new Map<string, { identity: FileIdentity; done: Promise<void> }>();
/** 设置 Windows 权限要启动一次 PowerShell。同一进程里每个目录和锁库只设一次，路径换成别的文件后重新设置。 */
async function restrictOnce(target: string, kind: "directory" | "file", identity: FileIdentity): Promise<void> {
  let restricted = restrictedPaths.get(target);
  if (!restricted || !sameIdentity(restricted.identity, identity)) {
    restricted = { identity: { dev: identity.dev, ino: identity.ino }, done: restrictWindowsPathAccess(target, kind) };
    restrictedPaths.set(target, restricted);
  }
  try { await restricted.done; } catch (error) {
    if (restrictedPaths.get(target) === restricted) restrictedPaths.delete(target);
    throw error;
  }
}

async function removeDeadOwnerLock(lockPath: string, authority: LockAuthority, legacyGraceMs: number): Promise<boolean> {
  authority.assertBinding();
  const initial = await safeLockStat(lockPath);
  if (!initial) return true;
  let owner: OwnerRecord | undefined;
  try {
    owner = await readOwnerRecord(lockPath);
  } catch (error) {
    if (isNotFound(error)) return true;
    if (error instanceof OwnerMarkerChangedError) {
      authority.assertBinding();
      return false;
    }
    throw error;
  }
  const ownerAuthority = parseIdentity(owner?.authority);
  if (owner?.authority !== undefined && (!ownerAuthority || !sameIdentity(ownerAuthority, authority.identity))) {
    if (!ownerAuthority || !Number.isSafeInteger(owner.pid) || Number(owner.pid) <= 0 || processIsAlive(Number(owner.pid))) {
      throw new Error("Local file lock authority changed; refusing to reclaim the owner marker.");
    }
  }
  if (!ownerAuthority && Number.isSafeInteger(owner?.pid) && Number(owner?.pid) > 0 && processIsAlive(Number(owner?.pid))) return false;
  const hasOwnerPid = Number.isSafeInteger(owner?.pid) && Number(owner?.pid) > 0;
  if (legacyGraceMs > 0 && !ownerAuthority && !hasOwnerPid && Date.now() - initial.mtimeMs <= legacyGraceMs) return false;
  const current = await safeLockStat(lockPath);
  if (!current || !sameIdentity(initial, current)) return false;
  authority.assertBinding();
  await fs.unlink(lockPath).catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
  });
  return true;
}

async function readOwnerRecord(lockPath: string): Promise<OwnerRecord | undefined> {
  const handle = await fs.open(lockPath, constants.O_RDONLY | noFollowFlag());
  try {
    const identity = await assertLockBinding(lockPath, handle);
    const stat = await handle.stat();
    if (stat.size > maxLockBytes) throw new Error("Local file lock owner marker is too large.");
    const raw = await handle.readFile("utf8");
    await assertLockBinding(lockPath, handle, identity);
    let value: unknown;
    try { value = JSON.parse(raw) as unknown; } catch { return undefined; }
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    return value as OwnerRecord;
  } finally {
    await handle.close();
  }
}

async function assertOwnerNonce(lockPath: string, nonce: string): Promise<void> {
  if ((await readOwnerRecord(lockPath))?.nonce !== nonce) throw new Error("Local file lock owner changed during access.");
}

function parseIdentity(value: unknown): FileIdentity | undefined {
  if (typeof value !== "object" || value === null || !("dev" in value) || !("ino" in value)) return undefined;
  // NTFS 的文件编号常超过 2^53。写入和读取时舍入一致，仍可比较。
  if (!Number.isInteger(value.dev) || !Number.isInteger(value.ino)) return undefined;
  return { dev: value.dev as number, ino: value.ino as number };
}

async function safeLockStat(lockPath: string): Promise<Stats | undefined> {
  try {
    const stat = await fs.lstat(lockPath);
    if (stat.isFile() && stat.nlink === 0) return undefined;
    const reason = stat.isSymbolicLink() ? "symbolic link"
      : !stat.isFile() ? "not a regular file"
      : stat.nlink !== 1 ? "multiple links"
      : await fs.realpath(lockPath) !== lockPath ? "noncanonical path" : undefined;
    if (reason) throw new Error(`Local file lock must be a single-link regular file (${path.basename(lockPath)}: ${reason}).`);
    return stat;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function assertLockBinding(
  lockPath: string,
  handle: FileHandle,
  expected?: Pick<Stats, "dev" | "ino">
): Promise<Pick<Stats, "dev" | "ino">> {
  const descriptor = await handle.stat();
  const target = await safeLockStat(lockPath);
  if (!descriptor.isFile() || (descriptor.nlink !== 0 && descriptor.nlink !== 1)) {
    throw new Error("Local file lock changed during access.");
  }
  if (expected && !sameIdentity(expected, descriptor)) throw new Error("Local file lock changed during access.");
  if (!target || descriptor.nlink === 0 || !sameIdentity(descriptor, target)) {
    const current = await handle.stat();
    if ((current.nlink !== 0 && current.nlink !== 1) || !sameIdentity(descriptor, current)) {
      throw new Error("Local file lock changed during access.");
    }
    throw new OwnerMarkerChangedError();
  }
  return { dev: descriptor.dev, ino: descriptor.ino };
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH");
  }
}

function writeNewFlags(): number {
  return constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY
    | noFollowFlag();
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function sameIdentity(left: Pick<Stats, "dev" | "ino">, right: Pick<Stats, "dev" | "ino">): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}
