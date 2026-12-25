import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { agentDir, isHeartbeatSessionId, listSessionFilePaths, sessionFilePath, sessionIdFromFile } from "../session/store.js";
import { moveIntoPlace } from "../utils/fs.js";

export async function resolveHeartbeatSessionId(persistenceRoot: string): Promise<string> {
  const bindingPath = path.join(agentDir(persistenceRoot), "heartbeat-session");
  let bound: string | undefined;
  try {
    bound = (await fs.readFile(bindingPath, "utf8")).trim();
    if (!isHeartbeatSessionId(bound)) throw new Error("Invalid heartbeat session binding.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (bound) {
    try {
      await fs.stat(sessionFilePath(persistenceRoot, bound));
      return bound;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const legacy = bound ? [] : await Promise.all((await listSessionFilePaths(persistenceRoot))
    .filter(file => isHeartbeatSessionId(sessionIdFromFile(file)))
    .map(async file => ({ id: sessionIdFromFile(file), modified: (await fs.stat(file)).mtimeMs })));
  legacy.sort((a, b) => b.modified - a.modified || b.id.localeCompare(a.id));
  const id = legacy[0]?.id ?? `heartbeat-${randomUUID()}`;
  await writeBinding(bindingPath, id);
  return id;
}

/**
 * 心跳间隔通常长于 provider 缓存有效期，每次都冷发整段历史；历史过长时换绑一个新会话，
 * 旧会话原样保留可查。调用方持有项目的心跳租约。
 */
export async function rotateHeartbeatSession(persistenceRoot: string): Promise<void> {
  await writeBinding(path.join(agentDir(persistenceRoot), "heartbeat-session"), `heartbeat-${randomUUID()}`);
}

async function writeBinding(bindingPath: string, id: string): Promise<void> {
  const temporary = `${bindingPath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${id}\n`, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, bindingPath);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
