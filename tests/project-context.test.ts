import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { collectProjectContext } from "../src/project/ProjectContext.js";

async function main(): Promise<void> {
  await testBrokenPackageJsonDegrades();
  await testJsoncTsconfigParses();
  await testBrokenTsconfigDegrades();
  await testUnreadableSrcDirectoryDegrades();
}

async function testBrokenPackageJsonDegrades(): Promise<void> {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-project-context-package-"));
  try {
    await writeFile(path.join(workspaceRoot, "package.json"), "{ not json", "utf8");
    const context = await collectProjectContext(workspaceRoot, []);
    assert.equal(context.packageJson, undefined);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function testJsoncTsconfigParses(): Promise<void> {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-project-context-jsonc-"));
  try {
    await writeFile(path.join(workspaceRoot, "tsconfig.json"), `{
  // 编译选项
  "compilerOptions": {
    "strict": true, /* 块注释 */
    "jsx": "react-jsx",
  },
  "include": ["src"],
}
`, "utf8");
    const context = await collectProjectContext(workspaceRoot, []);
    assert.equal(context.tsconfig?.compilerOptions.strict, true);
    assert.equal(context.tsconfig?.compilerOptions.jsx, "react-jsx");
    assert.deepEqual(context.tsconfig?.include, ["src"]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function testBrokenTsconfigDegrades(): Promise<void> {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-project-context-tsconfig-"));
  try {
    await writeFile(path.join(workspaceRoot, "tsconfig.json"), "{ broken", "utf8");
    const context = await collectProjectContext(workspaceRoot, []);
    assert.equal(context.tsconfig, undefined);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function testUnreadableSrcDirectoryDegrades(): Promise<void> {
  if (typeof process.getuid === "function" && process.getuid() === 0) return;
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-project-context-eacces-"));
  const locked = path.join(workspaceRoot, "src", "locked");
  try {
    await mkdir(locked, { recursive: true });
    await writeFile(path.join(workspaceRoot, "src", "ok.ts"), "export {};\n", "utf8");
    await writeFile(path.join(locked, "hidden.ts"), "export {};\n", "utf8");
    await chmod(locked, 0o000);
    const context = await collectProjectContext(workspaceRoot, []);
    assert.ok(context.srcTree.some((entry) => entry.includes("src/ok.ts")));
  } finally {
    await chmod(locked, 0o700).catch(() => undefined);
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

await main();
