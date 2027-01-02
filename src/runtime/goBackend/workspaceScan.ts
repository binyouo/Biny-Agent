import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { FileSnapshot } from "../../tools/file/safeFileIo.js";
import { mapConcurrent } from "../../utils/concurrency.js";
import { isIgnoredPath } from "../../workspace/ignore.js";
import { scanWorkspace, type WorkspaceScanner, type WorkspaceScanRequest, type WorkspaceScanResult } from "../../workspace/workspaceScan.js";
import type { GoBackend } from "./backend.js";
import { isGoGlob } from "./goGlob.js";
import { GoBackendError } from "./protocol.js";

const resultSchema = z.strictObject({ files: z.array(z.string()), skippedDirectories: z.array(z.string()) });
const snapshotResultSchema = resultSchema.extend({ snapshots: z.array(z.string().regex(/^-?\d+(?::-?\d+){6}$/u).nullable()) });

/** path.matchesGlob 在这个系统上是否忽略大小写。 */
const globIgnoreCase = path.matchesGlob("A", "a*");

/** 首次调用包含启动进程的时间，见 GoBackendClient 的握手超时，不计入这里。 */
export const workspaceScanTimeoutMs = 10_000;

export function createGoWorkspaceScanner(backend: GoBackend, timeoutMs = workspaceScanTimeoutMs): WorkspaceScanner {
  return async ({ snapshots: wanted, ...request }, signal) => {
    // Windows 上 Go 不取快照。
    const withSnapshots = wanted === true && process.platform !== "win32";
    return (await backend.run<WorkspaceScanResult>("workspaceScan", {
      method: withSnapshots ? "workspace.snapshot" : "workspace.scan",
      check: () => assertSupported(request),
      params: () => ({ ...request, root: path.resolve(request.root), globIgnoreCase }),
      timeoutMs,
      signal,
      parse: async result => {
        if (!withSnapshots) {
          const checked = checkedResult(request, resultSchema.parse(result));
          await assertRealDirectories(request.root, checked.files);
          return checked;
        }
        const { snapshots, ...listing } = snapshotResultSchema.parse(result);
        if (snapshots.length !== listing.files.length) throw new Error("Snapshots do not match the files.");
        const checked = checkedResult(request, listing);
        await assertRealDirectories(request.root, checked.files);
        return { ...checked, snapshots: snapshotsByFile(checked.files, snapshots) };
      },
      typescript: async () => await scanWorkspace(request, signal)
    })).value;
  };
}

function snapshotsByFile(files: string[], snapshots: (string | null)[]): Map<string, FileSnapshot> {
  const byFile = new Map<string, FileSnapshot>();
  for (const [index, file] of files.entries()) {
    const text = snapshots[index];
    if (!text) continue;
    const [device, inode, size, mode, links, modifiedAt, changedAt] = text.split(":").map(BigInt) as [bigint, bigint, bigint, bigint, bigint, bigint, bigint];
    byFile.set(file, { device, inode, size, mode, links, modifiedAt, changedAt });
  }
  return byFile;
}

/** Go 也会以同样的原因拒绝，提前判断省一次往返。 */
function assertSupported({ root, ignore, relativeRoot, glob, cursor }: WorkspaceScanRequest): void {
  if ([root, relativeRoot, glob ?? "", cursor ?? "", ...ignore].some(text => /\p{Surrogate}/u.test(text))) throw new GoBackendError("unsupported_lone_surrogate", "A scan parameter contains an unpaired surrogate.");
  if (glob !== undefined && !isGoGlob(glob)) throw new GoBackendError("unsupported_glob", "The glob is outside the subset the Go backend implements.");
}

/**
 * 安全边界：不信任另一个进程对忽略规则、凭据规则和范围的判断，用自己的规则逐条复查。
 * 有一条不该出现就抛错，整个结果作废。
 */
function checkedResult({ ignore, limit, relativeRoot, cursor }: WorkspaceScanRequest, { files, skippedDirectories }: z.infer<typeof resultSchema>): z.infer<typeof resultSchema> {
  if (files.length > limit) throw new Error("More files than requested.");
  const inScope = (file: string) => relativeRoot === "." || file === relativeRoot || file.startsWith(`${relativeRoot}/`);
  for (const [index, file] of files.entries()) {
    if (!isPlainRelativePath(file) || isIgnoredPath(file, ignore) || !inScope(file)) throw new Error("A returned file is outside the allowed scope.");
    if (index > 0 ? file <= files[index - 1]! : cursor !== undefined && file <= cursor) throw new Error("Returned files are not in order.");
  }
  for (const directory of skippedDirectories) {
    if (directory !== "." && (!isPlainRelativePath(directory) || isIgnoredPath(directory, ignore) || !(inScope(directory) || relativeRoot.startsWith(`${directory}/`)))) throw new Error("A skipped directory is outside the allowed scope.");
  }
  return { files: path.sep === "/" ? files : files.map(file => file.replaceAll("/", path.sep)), skippedDirectories };
}

/**
 * 路径文字看不出中间有没有软链，所以对每个父目录取一次真实路径。
 * 扫描从不跟随软链，因此真实路径必须与拼出来的完全相同；目录不存在时 realpath 抛错，结果同样作废。
 */
async function assertRealDirectories(root: string, files: string[]): Promise<void> {
  const realRoot = await fs.realpath(root);
  await mapConcurrent([...new Set(files.map(file => path.dirname(file)))], 16, async directory => {
    const expected = path.join(realRoot, directory);
    if (await fs.realpath(expected) !== expected) throw new Error("A returned file is behind a symbolic link.");
  });
}

/** 拼到根目录后仍在其中：没有空段、. 和 ..，不是绝对路径。 */
function isPlainRelativePath(value: string): boolean {
  return !path.isAbsolute(value) && !value.includes("\0") && !/(?:^|\/)\.{0,2}(?:\/|$)/u.test(value);
}
