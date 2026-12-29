import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type TreeEntry = { path: string; type: "file" | "directory" } | { path: string; type: "symlink"; target: string };

/** 在新的临时目录里建出 root 和 outside，结束后删除。布局见 fixtures/go-contract/workspace-scan/README.txt。 */
export async function withWorkspaceTree<T>(tree: TreeEntry[], run: (root: string) => Promise<T>): Promise<T> {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-workspace-tree-")));
  try {
    const root = path.join(base, "root");
    await mkdir(root);
    await mkdir(path.join(base, "outside"));
    await writeFile(path.join(base, "outside/secret.txt"), "");
    for (const entry of tree) {
      const target = path.join(root, entry.path);
      await mkdir(entry.type === "directory" ? target : path.dirname(target), { recursive: true });
      if (entry.type === "file") await writeFile(target, "", { flag: "wx" });
      if (entry.type === "symlink") await symlink(entry.target, target);
    }
    return await run(root);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}
