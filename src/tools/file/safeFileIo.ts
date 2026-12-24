import { isUtf8 } from "node:buffer";
import { randomBytes } from "node:crypto";
import { constants, promises as fs, type BigIntStats } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { moveIntoPlace, syncDirectory } from "../../utils/fs.js";
import { FileChangeUncertainError } from "./fileChange.js";

export const maxEditFileBytes = 1024 * 1024;
const nonBlockingReadFlag = process.platform === "win32" || typeof constants.O_NONBLOCK !== "number" ? 0 : constants.O_NONBLOCK;

export interface FileSnapshot {
  device: bigint;
  inode: bigint;
  size: bigint;
  mode: bigint;
  links: bigint;
  modifiedAt: bigint;
  changedAt: bigint;
}

interface FileIdentity {
  device: bigint;
  inode: bigint;
}

interface CreatedDirectory {
  path: string;
  identity: FileIdentity;
}

export interface BoundedFileRead {
  content: string;
  truncated: boolean;
  snapshot: FileSnapshot;
}

export interface Utf8LineVisitResult {
  snapshot: FileSnapshot;
  completed: boolean;
  hasRemaining: boolean;
  linesVisited: number;
}

const maxStreamedLineBytes = 1024 * 1024;

export async function visitBoundUtf8Lines(
  filePath: string,
  visit: (line: string, lineNumber: number) => boolean | void | Promise<boolean | void>,
  signal?: AbortSignal,
  drain?: () => boolean | void | Promise<boolean | void>
): Promise<Utf8LineVisitResult> {
  signal?.throwIfAborted();
  const handle = await openBoundRegularFile(filePath);
  try {
    const initial = await assertFileBinding(filePath, handle);
    const decoder = new StringDecoder("utf8");
    let pending = "";
    let position = 0;
    let lineNumber = 0;
    let completed = true;
    while (true) {
      signal?.throwIfAborted();
      const chunk = Buffer.allocUnsafe(64 * 1024);
      const result = await handle.read(chunk, 0, chunk.length, position);
      if (result.bytesRead === 0) break;
      position += result.bytesRead;
      pending += decoder.write(chunk.subarray(0, result.bytesRead));
      if (Buffer.byteLength(pending, "utf8") > maxStreamedLineBytes && !pending.includes("\n")) {
        if (drain && await drain() === false) { completed = false; break; }
        throw new Error(`File contains a line exceeding the ${String(maxStreamedLineBytes)}-byte streamed line limit.`);
      }
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        signal?.throwIfAborted();
        const rawLine = pending.slice(0, newline);
        if (Buffer.byteLength(rawLine, "utf8") > maxStreamedLineBytes) {
          if (drain && await drain() === false) { completed = false; break; }
          throw new Error(`File contains a line exceeding the ${String(maxStreamedLineBytes)}-byte streamed line limit.`);
        }
        pending = pending.slice(newline + 1);
        lineNumber += 1;
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        const continuation = visit(line, lineNumber);
        if ((continuation instanceof Promise ? await continuation : continuation) === false) {
          completed = false;
          break;
        }
        newline = pending.indexOf("\n");
      }
      if (completed && drain && await drain() === false) completed = false;
      if (!completed) break;
    }
    if (completed) {
      pending += decoder.end();
      if (pending.length > 0) {
        if (Buffer.byteLength(pending, "utf8") > maxStreamedLineBytes) {
          throw new Error(`File contains a line exceeding the ${String(maxStreamedLineBytes)}-byte streamed line limit.`);
        }
        lineNumber += 1;
        const continuation = visit(pending, lineNumber);
        if ((continuation instanceof Promise ? await continuation : continuation) === false) completed = false;
        pending = "";
      }
    }
    if (completed && drain && await drain() === false) completed = false;
    signal?.throwIfAborted();
    const current = await assertFileBinding(filePath, handle);
    signal?.throwIfAborted();
    if (!sameFileSnapshot(initial, current)) throw new Error("File changed while it was being read.");
    const hasRemaining = pending.length > 0 || (!completed && decoder.end().length > 0) || BigInt(position) < current.size;
    return { snapshot: current, completed, hasRemaining, linesVisited: lineNumber };
  } finally {
    await handle.close();
  }
}

export class FileReadLimitError extends Error {
  constructor(readonly actualBytes: bigint, readonly maxBytes: number) {
    super(`File is ${String(actualBytes)} bytes, exceeding the ${String(maxBytes)}-byte read limit.`);
    this.name = "FileReadLimitError";
  }
}

export async function readBoundedUtf8File(filePath: string, maxBytes: number, overflow: "reject" | "truncate", signal?: AbortSignal): Promise<BoundedFileRead> {
  const result = await readBoundedFile(filePath, maxBytes, overflow, signal);
  return { ...result, content: result.content.toString("utf8") };
}

export async function readBoundedBinaryFile(filePath: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  return (await readBoundedFile(filePath, maxBytes, "reject", signal)).content;
}

async function readBoundedFile(
  filePath: string,
  maxBytes: number,
  overflow: "reject" | "truncate",
  signal?: AbortSignal
): Promise<{ content: Buffer; truncated: boolean; snapshot: FileSnapshot }> {
  signal?.throwIfAborted();
  const { handle, snapshot: initial } = await openBoundRegularFileWithSnapshot(filePath);
  try {
    if (overflow === "reject" && initial.size > BigInt(maxBytes)) {
      throw new FileReadLimitError(initial.size, maxBytes);
    }

    const chunks: Buffer[] = [];
    let bytesRead = 0;
    const readLimit = maxBytes + 1;
    while (bytesRead < readLimit) {
      signal?.throwIfAborted();
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, readLimit - bytesRead));
      const result = await handle.read(chunk, 0, chunk.length, bytesRead);
      signal?.throwIfAborted();
      if (result.bytesRead === 0) break;
      chunks.push(chunk.subarray(0, result.bytesRead));
      bytesRead += result.bytesRead;
    }

    const current = await assertFileBinding(filePath, handle);
    if (!sameFileSnapshot(initial, current)) throw new Error("File changed while it was being read.");
    const truncated = bytesRead > maxBytes || current.size > BigInt(maxBytes);
    if (overflow === "reject" && truncated) {
      throw new FileReadLimitError(current.size > BigInt(bytesRead) ? current.size : BigInt(bytesRead), maxBytes);
    }
    return {
      content: Buffer.concat(chunks, bytesRead).subarray(0, maxBytes),
      truncated,
      snapshot: current
    };
  } finally {
    await handle.close();
  }
}

export async function readUtf8FileForEdit(filePath: string, signal?: AbortSignal, requireValidUtf8 = false): Promise<{ content: string; snapshot: FileSnapshot }> {
  const result = await readBoundedFile(filePath, maxEditFileBytes, "reject", signal);
  if (requireValidUtf8 && !isUtf8(result.content)) {
    throw new Error("File is not valid UTF-8. Localized edits cannot safely rewrite this file.");
  }
  return { content: result.content.toString("utf8"), snapshot: result.snapshot };
}

export async function atomicWriteUtf8File(filePath: string, content: string, expectedSnapshot: FileSnapshot | null | undefined, signal?: AbortSignal, onCommit?: (evidence: string) => void | Promise<void>): Promise<number> {
  return atomicWriteFile(filePath, content, expectedSnapshot, signal, onCommit);
}

export async function atomicWriteBinaryFile(filePath: string, content: Uint8Array, signal?: AbortSignal, onCommit?: (evidence: string) => void | Promise<void>): Promise<number> {
  return atomicWriteFile(filePath, content, null, signal, onCommit);
}

async function atomicWriteFile(
  filePath: string,
  content: string | Uint8Array,
  expectedSnapshot: FileSnapshot | null | undefined,
  signal?: AbortSignal,
  onCommit?: (evidence: string) => void | Promise<void>
): Promise<number> {
  signal?.throwIfAborted();
  const directory = path.dirname(filePath);
  let directorySnapshot: FileIdentity;
  try {
    directorySnapshot = await snapshotDirectory(directory);
  } catch (error) {
    if (isNotFound(error)) throw new Error("The target parent directory must already exist.");
    throw error;
  }
  const currentTarget = await snapshotTarget(filePath);
  const targetSnapshot = expectedSnapshot === undefined ? currentTarget : expectedSnapshot;
  if (!sameOptionalFileSnapshot(targetSnapshot, currentTarget)) {
    throw new Error("The target file changed before the atomic write started.");
  }

  const temporaryPath = path.join(
    directory,
    `.biny-write-${String(process.pid)}-${randomBytes(8).toString("hex")}.tmp`
  );
  let backupPath: string | undefined;
  let backupSnapshot: FileSnapshot | undefined;
  let preserveBackup = false;
  let handle: FileHandle | undefined;
  let temporarySnapshot: FileSnapshot | undefined;
  let committed = false;
  try {
    await assertDirectoryBinding(directory, directorySnapshot);
    handle = await fs.open(
      temporaryPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag(),
      targetSnapshot ? Number(targetSnapshot.mode & 0o777n) : 0o666
    );
    temporarySnapshot = await assertFileBinding(temporaryPath, handle, true);
    if (targetSnapshot) await handle.chmod(Number(targetSnapshot.mode & 0o777n));
    signal?.throwIfAborted();
    await handle.writeFile(content, { encoding: "utf8", signal });
    signal?.throwIfAborted();
    await handle.sync();
    signal?.throwIfAborted();
    temporarySnapshot = await assertFileBinding(temporaryPath, handle, true);
    await assertDirectoryBinding(directory, directorySnapshot);
    const targetBeforeCommit = await snapshotTarget(filePath);
    if (!sameOptionalFileSnapshot(targetSnapshot, targetBeforeCommit)) {
      throw new Error("The target file changed before the atomic write could be committed.");
    }
    signal?.throwIfAborted();

    if (targetSnapshot === null) {
      let moved: boolean;
      try {
        moved = await placeNewFile(temporaryPath, filePath);
      } catch (error) {
        if (isAlreadyExists(error)) {
          throw new Error("The target file appeared before the atomic write could be committed.");
        }
        throw error;
      }
      committed = true;
      if (!moved) await fs.unlink(temporaryPath);
      temporarySnapshot = undefined;
    } else {
      backupPath = path.join(
        directory,
        `.biny-backup-${String(process.pid)}-${randomBytes(8).toString("hex")}.tmp`
      );
      try {
        await fs.link(filePath, backupPath);
        backupSnapshot = await requiredTargetSnapshot(backupPath);
      } catch (error) {
        // 刚核对过版本。磁盘不支持硬链接时留不住旧版本，直接替换。
        if (!isHardLinkUnsupported(error)) throw error;
        backupPath = undefined;
      }
      if (backupSnapshot && !sameStableFileVersion(targetSnapshot, backupSnapshot)) {
        throw new Error("The target file changed while its approved version was being pinned.");
      }
      signal?.throwIfAborted();

      await moveIntoPlace(temporaryPath, filePath);
      temporarySnapshot = undefined;
      committed = true;
      if (backupPath) {
        const displacedSnapshot = await requiredTargetSnapshot(backupPath);
        backupSnapshot = displacedSnapshot;
        if (!sameStableFileVersion(targetSnapshot, displacedSnapshot)) {
          preserveBackup = true;
          await assertFileBinding(filePath, handle, true);
          // Windows 不能覆盖仍被打开的文件，先放开自己的句柄。
          await handle.close();
          await moveIntoPlace(backupPath, filePath);
          backupPath = undefined;
          backupSnapshot = undefined;
          committed = false;
          throw new Error("The target file changed during the atomic commit and the external version was restored.");
        }
        await fs.unlink(backupPath);
        backupPath = undefined;
        backupSnapshot = undefined;
      }
    }
    await assertFileBinding(filePath, handle, true);
    await syncDirectory(directory).catch(() => undefined);
    await reportCommitted(onCommit, `Atomic file commit completed for ${path.basename(filePath)}.`);
    return Buffer.byteLength(content, "utf8");
  } catch (error) {
    if (committed && !(error instanceof FileChangeUncertainError)) {
      throw new FileChangeUncertainError(`File write committed, but post-commit verification or cleanup failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    throw error;
  } finally {
    if (!committed && handle && temporarySnapshot) {
      try {
        temporarySnapshot = await assertFileBinding(temporaryPath, handle, true);
      } catch {
        temporarySnapshot = undefined;
      }
    }
    await handle?.close().catch(() => undefined);
    if (!committed && temporarySnapshot) {
      await removeBoundTemporaryFile(directory, directorySnapshot, temporaryPath, temporarySnapshot);
    }
    if (backupPath && backupSnapshot && !preserveBackup) {
      await removeBoundAuxiliaryFile(directory, directorySnapshot, backupPath, backupSnapshot);
    }
  }
}

export async function atomicWriteWorkspaceUtf8File(
  workspaceRoot: string,
  filePath: string,
  content: string,
  expectedSnapshot: FileSnapshot | null | undefined,
  signal?: AbortSignal,
  onCommit?: (evidence: string) => void | Promise<void>
): Promise<number> {
  signal?.throwIfAborted();
  const createdDirectories = await createMissingWorkspaceDirectories(workspaceRoot, path.dirname(filePath), signal);
  let committed = false;
  try {
    signal?.throwIfAborted();
    const bytes = await atomicWriteUtf8File(filePath, content, expectedSnapshot, signal, onCommit);
    committed = true;
    return bytes;
  } finally {
    if (!committed) await removeCreatedDirectories(createdDirectories);
  }
}

export async function snapshotRegularFile(filePath: string, signal?: AbortSignal): Promise<FileSnapshot> {
  signal?.throwIfAborted();
  const handle = await openBoundRegularFile(filePath);
  try {
    signal?.throwIfAborted();
    return await assertFileBinding(filePath, handle);
  } finally {
    await handle.close();
  }
}

export async function deleteBoundRegularFile(
  filePath: string,
  expectedSnapshot: FileSnapshot,
  signal?: AbortSignal,
  onCommit?: (evidence: string) => void | Promise<void>
): Promise<void> {
  signal?.throwIfAborted();
  const directory = path.dirname(filePath);
  const directoryIdentity = await snapshotDirectory(directory);
  const handle = await openBoundRegularFile(filePath);
  const quarantinePath = path.join(
    directory,
    `.biny-delete-${String(process.pid)}-${randomBytes(8).toString("hex")}.tmp`
  );
  let quarantined = false;
  try {
    const initial = await assertFileBinding(filePath, handle);
    if (!sameFileSnapshot(initial, expectedSnapshot)) {
      throw new Error("The delete target changed after the tool call was prepared.");
    }
    await assertDirectoryBinding(directory, directoryIdentity);
    signal?.throwIfAborted();
    const beforeCommit = await assertFileBinding(filePath, handle);
    if (!sameFileSnapshot(beforeCommit, expectedSnapshot)) {
      throw new Error("The delete target changed before it could be removed.");
    }

    await moveIntoPlace(filePath, quarantinePath);
    quarantined = true;
    if (!sameFileContent(await assertFileBinding(quarantinePath, handle), expectedSnapshot)) {
      throw new Error("The delete target changed during the atomic removal.");
    }
    await fs.unlink(quarantinePath);
    quarantined = false;
    await reportCommitted(onCommit, `Atomic file deletion completed for ${path.basename(filePath)}.`);
    await syncDirectory(directory).catch(() => undefined);
  } catch (error) {
    if (quarantined) {
      try {
        await assertDirectoryBinding(directory, directoryIdentity);
        await assertFileBinding(quarantinePath, handle);
        if (await snapshotTarget(filePath) === null) {
          await moveIntoPlace(quarantinePath, filePath);
          quarantined = false;
        }
      } catch {}
    }
    if (quarantined && !(error instanceof FileChangeUncertainError)) {
      throw new FileChangeUncertainError(`File deletion could not be rolled back safely: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    throw error;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function moveBoundRegularFile(
  sourcePath: string,
  destinationPath: string,
  expectedSnapshot: FileSnapshot,
  signal?: AbortSignal,
  onCommit?: (evidence: string) => void | Promise<void>
): Promise<void> {
  signal?.throwIfAborted();
  const source = path.resolve(sourcePath);
  const destination = path.resolve(destinationPath);
  if (source === destination) throw new Error("The move source and destination must differ.");

  const sourceDirectory = path.dirname(source);
  const destinationDirectory = path.dirname(destination);
  const sourceDirectorySnapshot = await snapshotDirectory(sourceDirectory);
  const destinationDirectorySnapshot = await snapshotDirectory(destinationDirectory);
  const handle = await openBoundRegularFile(source);
  let linked = false;
  let sourceRemoved = false;
  try {
    const initial = await assertFileBinding(source, handle, true);
    if (!sameFileSnapshot(initial, expectedSnapshot)) {
      throw new Error("The move source changed after the tool call was prepared.");
    }
    if (await snapshotTarget(destination) !== null) {
      throw new Error("The move destination already exists.");
    }
    await assertDirectoryBinding(sourceDirectory, sourceDirectorySnapshot);
    await assertDirectoryBinding(destinationDirectory, destinationDirectorySnapshot);
    signal?.throwIfAborted();

    const beforeCommit = await assertFileBinding(source, handle, true);
    if (!sameFileSnapshot(beforeCommit, expectedSnapshot)) {
      throw new Error("The move source changed before it could be moved.");
    }
    if (await snapshotTarget(destination) !== null) {
      throw new Error("The move destination appeared before it could be moved.");
    }

    try {
      sourceRemoved = await placeNewFile(source, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EXDEV") {
        throw new Error("The move source and destination must be on the same filesystem.");
      }
      if (isAlreadyExists(error)) throw new Error("The move destination appeared before it could be moved.");
      throw error;
    }
    linked = !sourceRemoved;

    if (!sameFileContent(await assertFileBinding(destination, handle), expectedSnapshot)) {
      throw new Error("The move destination does not contain the prepared source file.");
    }
    if (linked) {
      const sourceBeforeUnlink = await assertFileBinding(source, handle);
      if (!sameStableFileVersion(sourceBeforeUnlink, expectedSnapshot)) {
        throw new Error("The move source changed during the move commit.");
      }
      await fs.unlink(source);
      sourceRemoved = true;
      linked = false;
    }
    await reportCommitted(onCommit, `Atomic file move committed from ${path.basename(source)} to ${path.basename(destination)}.`);
    await syncDirectory(sourceDirectory).catch(() => undefined);
    if (destinationDirectory !== sourceDirectory) await syncDirectory(destinationDirectory).catch(() => undefined);
  } catch (error) {
    if (linked && !sourceRemoved) {
      try {
        await assertFileBinding(destination, handle);
        if (await snapshotTarget(source) === null) sourceRemoved = true;
        if (!sourceRemoved) {
          await fs.unlink(destination);
          linked = false;
        }
      } catch {}
    }
    if ((linked || sourceRemoved) && !(error instanceof FileChangeUncertainError)) {
      throw new FileChangeUncertainError(`File move could not be rolled back safely: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    throw error;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** 把文件放到还不存在的位置，已有文件时以 EEXIST 失败。返回 source 是否已经移走。 */
async function placeNewFile(source: string, destination: string): Promise<boolean> {
  try {
    await fs.link(source, destination);
    return false;
  } catch (error) {
    if (!isHardLinkUnsupported(error)) throw error;
  }
  // 先占住文件名再改名换上，别的程序同时新建的文件不会被覆盖。
  await (await fs.open(destination, "wx")).close();
  try {
    await moveIntoPlace(source, destination);
    return true;
  } catch (error) {
    await fs.unlink(destination).catch(() => undefined);
    throw error;
  }
}

async function reportCommitted(onCommit: ((evidence: string) => void | Promise<void>) | undefined, evidence: string): Promise<void> {
  try {
    await onCommit?.(evidence);
  } catch (error) {
    throw new FileChangeUncertainError(`File side effect committed, but its evidence callback failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

async function createMissingWorkspaceDirectories(
  workspaceRoot: string,
  targetDirectory: string,
  signal?: AbortSignal
): Promise<CreatedDirectory[]> {
  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const absoluteTarget = path.resolve(targetDirectory);
  const relative = path.relative(canonicalRoot, absoluteTarget);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("The target parent directory escapes the workspace.");
  }

  const created: CreatedDirectory[] = [];
  let current = canonicalRoot;
  try {
    await snapshotDirectory(current);
    for (const segment of relative.split(path.sep).filter(Boolean)) {
      signal?.throwIfAborted();
      const parentIdentity = await snapshotDirectory(current);
      const candidate = path.join(current, segment);
      let madeDirectory = false;
      try {
        await fs.mkdir(candidate);
        madeDirectory = true;
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
      }
      await assertDirectoryBinding(current, parentIdentity);
      const identity = await snapshotDirectory(candidate);
      if (madeDirectory) created.push({ path: candidate, identity });
      current = candidate;
    }
    signal?.throwIfAborted();
    return created;
  } catch (error) {
    await removeCreatedDirectories(created);
    throw error;
  }
}

async function removeCreatedDirectories(created: readonly CreatedDirectory[]): Promise<void> {
  for (const directory of [...created].reverse()) {
    try {
      const current = await snapshotDirectory(directory.path);
      if (sameIdentity(current, directory.identity)) await fs.rmdir(directory.path);
    } catch {}
  }
}

export async function openBoundRegularFile(filePath: string): Promise<FileHandle> {
  return (await openBoundRegularFileWithSnapshot(filePath)).handle;
}

/** 核对普通文件可读且路径绑定未变，仅执行一次 open + binding 校验并返回快照。 */
export async function snapshotReadableRegularFile(filePath: string, signal?: AbortSignal): Promise<FileSnapshot> {
  signal?.throwIfAborted();
  const { handle, snapshot } = await openBoundRegularFileWithSnapshot(filePath);
  await handle.close();
  return snapshot;
}

async function openBoundRegularFileWithSnapshot(filePath: string): Promise<{ handle: FileHandle; snapshot: FileSnapshot }> {
  let handle: FileHandle;
  try {
    handle = await fs.open(filePath, constants.O_RDONLY | noFollowFlag() | nonBlockingReadFlag);
  } catch (error) {
    if (isSymbolicLinkError(error)) throw new Error("File changed to a symbolic link before it could be opened.");
    throw error;
  }
  try {
    const snapshot = await assertFileBinding(filePath, handle);
    return { handle, snapshot };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function assertFileBinding(filePath: string, handle: FileHandle, requireSingleLink = false): Promise<FileSnapshot> {
  const [descriptorStat, pathStat, real] = await Promise.all([
    handle.stat({ bigint: true }),
    fs.lstat(filePath, { bigint: true }),
    fs.realpath(filePath)
  ]);
  if (
    !descriptorStat.isFile()
    || !pathStat.isFile()
    || pathStat.isSymbolicLink()
    || descriptorStat.dev !== pathStat.dev
    || descriptorStat.ino !== pathStat.ino
    || (requireSingleLink && (descriptorStat.nlink !== 1n || pathStat.nlink !== 1n))
    || real !== path.resolve(filePath)
  ) {
    throw new Error("File path changed during access.");
  }
  return fileSnapshot(descriptorStat);
}

async function snapshotTarget(filePath: string): Promise<FileSnapshot | null> {
  try {
    const stat = await fs.lstat(filePath, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isFile() || await fs.realpath(filePath) !== path.resolve(filePath)) {
      throw new Error("Atomic write target must remain a regular file at its canonical path.");
    }
    return fileSnapshot(stat);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function requiredTargetSnapshot(filePath: string): Promise<FileSnapshot> {
  const snapshot = await snapshotTarget(filePath);
  if (!snapshot) throw new Error("Atomic write auxiliary file disappeared during access.");
  return snapshot;
}

async function snapshotDirectory(directory: string): Promise<FileIdentity> {
  const stat = await fs.lstat(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== path.resolve(directory)) {
    throw new Error("Atomic write parent must remain a real canonical directory.");
  }
  return { device: stat.dev, inode: stat.ino };
}

async function assertDirectoryBinding(directory: string, expected: FileIdentity): Promise<void> {
  const current = await snapshotDirectory(directory);
  if (!sameIdentity(expected, current)) throw new Error("Atomic write parent directory changed during access.");
}

async function removeBoundTemporaryFile(
  directory: string,
  directorySnapshot: FileIdentity,
  temporaryPath: string,
  temporarySnapshot: FileSnapshot
): Promise<void> {
  try {
    await assertDirectoryBinding(directory, directorySnapshot);
    const stat = await fs.lstat(temporaryPath, { bigint: true });
    const current = fileSnapshot(stat);
    if (!stat.isSymbolicLink() && stat.isFile() && stat.nlink === 1n && sameFileSnapshot(current, temporarySnapshot)) {
      await fs.unlink(temporaryPath);
    }
  } catch {}
}

async function removeBoundAuxiliaryFile(
  directory: string,
  directorySnapshot: FileIdentity,
  auxiliaryPath: string,
  auxiliarySnapshot: FileSnapshot
): Promise<void> {
  try {
    await assertDirectoryBinding(directory, directorySnapshot);
    const current = await requiredTargetSnapshot(auxiliaryPath);
    if (sameFileSnapshot(current, auxiliarySnapshot)) await fs.unlink(auxiliaryPath);
  } catch {}
}

function fileSnapshot(stat: BigIntStats): FileSnapshot {
  return {
    device: stat.dev,
    inode: stat.ino,
    size: stat.size,
    mode: stat.mode,
    links: stat.nlink,
    modifiedAt: stat.mtimeNs,
    changedAt: stat.ctimeNs
  };
}

export function sameOptionalFileSnapshot(left: FileSnapshot | null, right: FileSnapshot | null): boolean {
  if (left === null || right === null) return left === right;
  return sameFileSnapshot(left, right);
}

function sameIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.device === right.device && left.inode === right.inode;
}

export function sameFileSnapshot(left: FileSnapshot, right: FileSnapshot): boolean {
  return left.device === right.device
    && left.inode === right.inode
    && left.size === right.size
    && left.mode === right.mode
    && left.links === right.links
    && left.modifiedAt === right.modifiedAt
    && left.changedAt === right.changedAt;
}

function sameStableFileVersion(left: FileSnapshot, right: FileSnapshot): boolean {
  return sameIdentity(left, right) && sameFileContent(left, right);
}

/** 只比内容，用在已经由同一个句柄证明是同一文件的地方。Windows 的 exFAT 改名后文件编号会变。 */
function sameFileContent(left: FileSnapshot, right: FileSnapshot): boolean {
  return left.size === right.size
    && left.mode === right.mode
    && left.modifiedAt === right.modifiedAt;
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

/** exFAT、FAT32 和部分网络盘没有硬链接，各系统报告的错误不同。 */
function isHardLinkUnsupported(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && ["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS", "EISDIR"].includes(String(error.code));
}

function isSymbolicLinkError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error.code === "ELOOP" || error.code === "EMLINK");
}
