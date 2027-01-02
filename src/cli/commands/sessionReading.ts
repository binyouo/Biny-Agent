import { InvalidArgumentError, type Command } from "commander";
import type { GoBackendModule } from "../../runtime/goBackend/backend.js";
import type { SessionMessagesOptions } from "../../session/inspection.js";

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
      console.log(JSON.stringify(await readMessages(workspaceRoot, id, options), null, options.json ? undefined : 2));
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

/** 只读查看两个开关。loadGlobalConfig 会收紧配置文件的权限，开关关闭时这个命令不应改动它。 */
async function goModuleRequested(module: GoBackendModule): Promise<boolean> {
  const [{ readFile, stat }, { globalConfigPath }, { maxConfigFileBytes }] = await Promise.all([import("node:fs/promises"), import("../../config/paths.js"), import("../../config/loader.js")]);
  try {
    const filePath = globalConfigPath();
    // 打开命名管道会一直等待写入方，因此先确认是普通文件。
    const target = await stat(filePath);
    if (!target.isFile() || target.size > maxConfigFileBytes) return false;
    // 带 BOM 的配置无法加载，但开关仍算打开，由 goBackendSettings 说明原因。
    const config = JSON.parse((await readFile(filePath, "utf8")).replace(/^\ufeff/u, "")) as { goBackend?: { enabled?: unknown; modules?: Partial<Record<GoBackendModule, unknown>> } } | null;
    return config?.goBackend?.enabled === true && config.goBackend.modules?.[module] === true;
  } catch {
    return false;
  }
}

/** 两个开关没有都打开，或者配置无法加载时返回 undefined。feature 用在无法加载的说明里。 */
async function goBackendSettings(module: GoBackendModule, feature: string) {
  if (!await goModuleRequested(module)) return undefined;
  const [{ loadGlobalConfig }, { globalConfigPath }] = await Promise.all([import("../../config/loader.js"), import("../../config/paths.js")]);
  try {
    const { goBackend } = await loadGlobalConfig();
    return goBackend.enabled && goBackend.modules[module] ? goBackend : undefined;
  } catch {
    // 加载错误的原文可能带有配置里的内容，只给出原因。
    console.error(`${feature} was not used because the configuration could not be loaded: ${await configFailureReason(globalConfigPath())}`);
    return undefined;
  }
}

/** loadGlobalConfig 把各种失败包成同一类错误，重新检查文件来区分，不依赖错误文字。 */
async function configFailureReason(filePath: string): Promise<"config_unreadable" | "config_not_json" | "config_invalid"> {
  const { lstat, readFile } = await import("node:fs/promises");
  let content: string;
  try {
    const target = await lstat(filePath);
    if (!target.isFile() || target.nlink !== 1) return "config_unreadable";
    content = await readFile(filePath, "utf8");
  } catch {
    return "config_unreadable";
  }
  try {
    JSON.parse(content);
    return "config_invalid";
  } catch {
    return "config_not_json";
  }
}

async function readMessages(workspaceRoot: string, session: string, page: SessionMessagesOptions) {
  const settings = await goBackendSettings("sessionMessages", "Go session messages");
  if (!settings) return await (await import("../../session/inspection.js")).readSessionMessages(workspaceRoot, session, page);
  const { readSessionMessagesWithGo } = await import("../../runtime/goBackend/sessionMessages.js");
  const { result, closeError } = await readSessionMessagesWithGo(workspaceRoot, session, page, { settings });
  if (closeError) console.error(closeError.message);
  return result;
}

async function readUsage() {
  // 汇总用量不依赖配置，配置损坏时照常使用默认实现。
  const settings = await goBackendSettings("usageScan", "Go usage scan");
  if (!settings) return await (await import("../../session/inspection.js")).readGlobalUsage();
  const { readGlobalUsageWithGo } = await import("../../runtime/goBackend/usageScan.js");
  const { result, fallbacks, closeError } = await readGlobalUsageWithGo({ settings });
  const reasons = [...fallbacks].map(([reason, files]) => `${reason} (${String(files)} files)`);
  if (reasons.length) console.error(`Go usage scan used the TypeScript implementation for some files: ${reasons.join(", ")}`);
  if (closeError) console.error(closeError.message);
  return result;
}
