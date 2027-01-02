import path from "node:path";
import { z } from "zod";
import type { SessionFileRequest } from "../../session/events.js";
import { maxSessionFileBytes } from "../../session/limits.js";
import { GoBackendError } from "./protocol.js";

export const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u;

const integerText = z.string().regex(/^(?:0|-?[1-9]\d*)$/u);
/** Go 实际读的那个文件的身份。 */
export const sessionFileIdentitySchema = z.strictObject({ dev: integerText, ino: integerText, size: integerText, mtimeNs: integerText, ctimeNs: integerText });

const storageDirectories = ({ storage }: SessionFileRequest) => [storage.workspace, storage.global, storage.globalSessions, storage.sessions];

/** 不必问就知道 Go 会拒绝的会话文件。 */
export function checkSessionFile(request: SessionFileRequest): void {
  const directories = storageDirectories(request);
  const paths = [request.filePath, ...directories.map(directory => directory.path)];
  if (process.platform === "win32") throw new GoBackendError("unsupported_platform", "The Go backend does not read session files on Windows.");
  if (paths.some(value => loneSurrogate.test(value))) throw new GoBackendError("unsupported_lone_surrogate", "A path contains an unpaired surrogate.");
  if (paths.some(value => value.includes("\u0000") || path.resolve(value) !== value)) throw new GoBackendError("unsupported_path", "A path is not a normalized absolute path.");
  // 目录的身份是 JS 数字，超出安全整数时已经舍入，写不出准确的值。
  if (directories.some(({ device, inode }) => !Number.isSafeInteger(device) || !Number.isSafeInteger(inode))) throw new GoBackendError("unsupported_file_binding", "A directory identity is not exact.");
  if (request.size > maxSessionFileBytes) throw new GoBackendError("unsupported_file_size", "The session file is over the size limit.");
}

export function sessionFileParams(request: SessionFileRequest) {
  const [workspace, global, globalSessions, sessions] = storageDirectories(request).map(directory => ({ path: directory.path, dev: deviceText(BigInt(directory.device)), ino: String(directory.inode) }));
  return { path: request.filePath, size: request.size, directories: { workspace, global, globalSessions, sessions } };
}

/** Go 读的必须就是调用方打开的这个文件，并且从那以后没有变过。 */
export async function assertSameSessionFile({ handle, size }: SessionFileRequest, file: z.infer<typeof sessionFileIdentitySchema>): Promise<void> {
  const own = await handle.stat({ bigint: true });
  if (file.dev !== deviceText(own.dev) || file.ino !== String(own.ino) || file.size !== String(own.size) || file.size !== String(size)
    || file.mtimeNs !== String(own.mtimeNs) || file.ctimeNs !== String(own.ctimeNs)) throw new Error("The Go backend read another version of the file.");
}

/** macOS 的 dev_t 是 32 位，按无符号 32 位写，与 Go 一侧相同。 */
function deviceText(device: bigint): string {
  return String(BigInt.asUintN(process.platform === "darwin" ? 32 : 64, device));
}
