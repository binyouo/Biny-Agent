import { InvalidArgumentError, type Command } from "commander";

export function registerSessionReadingCommands(program: Command, session: Command, workspaceRoot: string, wrap: (action: () => Promise<void>) => () => Promise<void>): void {
  const integer = (value: string): number => {
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < 0) throw new InvalidArgumentError("Expected a nonnegative integer.");
    return result;
  };
  const limit = (value: string): number => {
    const result = integer(value);
    if (result < 1 || result > 200) throw new InvalidArgumentError("Limit must be between 1 and 200.");
    return result;
  };
  session.command("messages").argument("<id>").description("Read the current message branch, including compacted messages")
    .option("--offset <number>", "first message index", integer, 0).option("--limit <number>", "maximum messages", limit, 20)
    .option("--full", "include full text and structured message parts").option("--json", "print JSON")
    .action((id: string, options: { offset: number; limit: number; full?: boolean; json?: boolean }) => wrap(async () => {
      const { readSessionMessages } = await import("../../session/inspection.js");
      console.log(JSON.stringify(await readSessionMessages(workspaceRoot, id, options), null, options.json ? undefined : 2));
    })());
  session.command("search").argument("<query>").description("Find sessions in the current workspace by title, labels or message text")
    .option("--limit <number>", "maximum sessions", limit, 20).option("--cursor <cursor>", "continue the same search")
    .option("--json", "print JSON")
    .action((query: string, options: { limit: number; cursor?: string; json?: boolean }) => wrap(async () => {
      const { searchSessions } = await import("../../session/inspection.js");
      console.log(JSON.stringify(await searchSessions(workspaceRoot, query, options), null, options.json ? undefined : 2));
    })());
  program.command("usage").description("Summarize persisted model usage across local workspaces").option("--json", "print JSON")
    .action((options: { json?: boolean }) => wrap(async () => {
      const result = await readUsage();
      console.log(options.json ? JSON.stringify(result) : result.report);
    })());
}

async function readUsage() {
  const { loadGlobalConfig } = await import("../../config/loader.js");
  // 汇总用量不依赖配置，配置损坏时照常使用默认实现。
  const settings = (await loadGlobalConfig().catch(() => undefined))?.goBackend;
  if (!settings?.enabled || !settings.modules.usageScan) return await (await import("../../session/inspection.js")).readGlobalUsage();
  const { readGlobalUsageWithGo } = await import("../../runtime/goBackend/usageScan.js");
  const { result, fallbacks, closeError } = await readGlobalUsageWithGo({ settings });
  const reasons = [...fallbacks].map(([reason, files]) => `${reason} (${String(files)} files)`);
  if (reasons.length) console.error(`Go usage scan used the TypeScript implementation for some files: ${reasons.join(", ")}`);
  if (closeError) console.error(closeError.message);
  return result;
}
