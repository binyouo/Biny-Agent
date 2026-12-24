// 临时：在真实的 exFAT 卷上试一遍 Agent 会做的文件操作，整理完问题后删除。用法：windows-survey-exfat.ts <卷上的目录>
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { atomicWriteUtf8File, deleteBoundRegularFile, moveBoundRegularFile, snapshotRegularFile } from "../src/tools/file/safeFileIo.js";
import { loadProjectSettings, saveProjectSettings } from "../src/config/projectSettings.js";
import { withLocalFileWriteLock } from "../src/utils/localFileLock.js";
import { resolveWorkspacePath } from "../src/workspace/resolvePath.js";

const project = path.join(path.resolve(process.argv[2]!), "project");
mkdirSync(project);
// 和工具一样先解析成真实路径，映射的网络驱动器会变成 \\\\主机\\共享。
const file = (name: string): string => resolveWorkspacePath(project, name, []);
const step = async (name: string, run: () => unknown): Promise<void> => {
  try { console.log("SURVEY exfat", name, "ok", JSON.stringify(await run() ?? null)); }
  catch (error) {
    const { code, message, cause } = error as NodeJS.ErrnoException;
    console.log("SURVEY exfat", name, "FAILED", code ?? "", message.split("\n")[0], cause instanceof Error ? cause.message.slice(0, 400) : "");
  }
};
await step("hard link", () => { writeFileSync(file("a"), "1"); linkSync(file("a"), file("b")); });
await step("inode", () => { writeFileSync(file("i"), ""); const { ino } = lstatSync(file("i")); writeFileSync(file("i"), "x"); return { same: ino === lstatSync(file("i")).ino }; });
await step("create", async () => await atomicWriteUtf8File(file("new.txt"), "one", null));
await step("edit", async () => { await atomicWriteUtf8File(file("new.txt"), "two!", await snapshotRegularFile(file("new.txt"))); return readFileSync(file("new.txt"), "utf8"); });
await step("move", async () => { await moveBoundRegularFile(file("new.txt"), file("moved.txt"), await snapshotRegularFile(file("new.txt"))); return readFileSync(file("moved.txt"), "utf8"); });
await step("rename", () => {
  mkdirSync(file("folder"));
  const before = lstatSync(file("moved.txt"), { bigint: true }), long = path.join(file("folder"), `${"long-name-".repeat(12)}.txt`);
  renameSync(file("moved.txt"), long);
  const after = lstatSync(long, { bigint: true });
  renameSync(long, file("moved.txt"));
  return { sameInode: before.ino === after.ino, sameTime: before.mtimeNs === after.mtimeNs };
});
await step("delete", async () => { await deleteBoundRegularFile(file("moved.txt"), await snapshotRegularFile(file("moved.txt"))); });
await step("project settings", async () => { await saveProjectSettings(project, {}); return await loadProjectSettings(project); });
await step("lock", async () => await withLocalFileWriteLock(project, ".x.lock", async () => "locked", { inProject: true }));
await step("left", () => readdirSync(project));
