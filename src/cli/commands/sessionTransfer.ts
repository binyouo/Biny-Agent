import { promises as fs } from "node:fs";
import path from "node:path";
import {
  exportSessionBundle,
  exportSessionClaudeCode,
  importSessionFile,
  type ExportedSessionFile,
  type SessionTransferFormat
} from "../../session/transfer.js";
import { ensureAgentDirs } from "../../session/store.js";

export interface SessionExportOptions {
  format?: "biny" | "claude";
  out?: string;
  json?: boolean;
}

export interface SessionImportOptions {
  format?: SessionTransferFormat;
  conversationId?: string;
  json?: boolean;
}

export async function sessionExportCommand(
  workspaceRoot: string,
  session: string,
  options: SessionExportOptions = {}
): Promise<void> {
  await ensureAgentDirs(workspaceRoot);
  const format = options.format ?? "biny";
  const exported = format === "claude"
    ? await exportSessionClaudeCode(workspaceRoot, session)
    : await exportSessionBundle(workspaceRoot, session);
  const target = await writeExportFile(exported, options.out);
  await fs.chmod(target, 0o600);
  if (options.json) {
    console.log(JSON.stringify({ file: target, format, baseName: exported.baseName }));
    return;
  }
  console.log(`Exported ${format} session to ${target}`);
}

export async function sessionImportCommand(
  workspaceRoot: string,
  sourcePath: string,
  options: SessionImportOptions = {}
): Promise<void> {
  await ensureAgentDirs(workspaceRoot);
  const imported = await importSessionFile(workspaceRoot, sourcePath, { format: options.format, conversationId: options.conversationId });
  if (options.json) {
    console.log(JSON.stringify(imported));
    return;
  }
  console.log(`Imported ${imported.format} session as ${imported.sessionId} (${String(imported.eventCount)} events)`);
  console.log(`  file: ${imported.filePath}`);
  if (imported.attachmentsRestored > 0 || imported.attachmentsSkipped > 0) {
    console.log(`  attachments: ${String(imported.attachmentsRestored)} restored, ${String(imported.attachmentsSkipped)} skipped`);
    for (const issue of imported.skippedAttachmentIssues) {
      console.log(`    skipped ${issue.name} (${issue.reason})`);
    }
  }
}

async function writeExportFile(exported: ExportedSessionFile, out: string | undefined): Promise<string> {
  const directory = process.cwd();
  for (let suffix = 0; suffix < 1_000; suffix += 1) {
    const name = suffix === 0 ? exported.baseName : `${exported.baseName}-${String(suffix)}`;
    const target = out === undefined ? path.join(directory, `${name}.${exported.extension}`) : path.resolve(out);
    try {
      await fs.writeFile(target, exported.content, { encoding: "utf8", mode: 0o600, flag: out === undefined ? "wx" : "w" });
      return target;
    } catch (error) {
      if (out === undefined && typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error("Cannot export session: all 1,000 default filenames are occupied. Use --out to choose an output path.");
}
