/**
 * 项目对话指针：每个项目只有一个固定对话，你在这里说要做的事，由它分派成一件件「事」（见 projectWork.ts）。
 *
 * 指针放在项目自己的数据目录里，Desktop 写，这个项目的 Host 读：指针指向的会话带上分派规则和 ProjectWork 工具。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { agentDir, sessionFilePath } from "../session/store.js";
import { moveIntoPlace } from "../utils/fs.js";

const pointerSchema = z.object({ version: z.literal(1), sessionId: z.string().regex(/^[A-Za-z0-9._-]{1,200}$/u) }).strict();
const pointerPath = (persistenceRoot: string): string => path.join(agentDir(persistenceRoot), "project-main.json");

export async function writeProjectMainPointer(persistenceRoot: string, sessionId: string): Promise<void> {
  const target = pointerPath(persistenceRoot);
  const content = `${JSON.stringify(pointerSchema.parse({ version: 1, sessionId }))}\n`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** 项目对话的会话 ID；还没建过、指针损坏或会话已删除时返回 undefined。 */
export async function readProjectMainPointer(persistenceRoot: string): Promise<string | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(pointerPath(persistenceRoot), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  const parsed = pointerSchema.safeParse(value);
  if (!parsed.success) return undefined;
  try {
    await fs.stat(sessionFilePath(persistenceRoot, parsed.data.sessionId));
    return parsed.data.sessionId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
