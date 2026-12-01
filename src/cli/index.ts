#!/usr/bin/env node
import { registerSessionManagementCommands } from "./commands/sessionManagement.js";
import { registerConfigurationCommands } from "./commands/configuration.js";
import { registerDocumentCommands } from "./commands/documents.js";
import { registerDesktopCommands } from "./commands/desktop.js";
import { registerSessionInspectionCommands } from "./commands/sessionInspection.js";
import { registerSessionReadingCommands } from "./commands/sessionReading.js";
/**
 * Biny 的命令行入口模块。
 *
 * 这里集中声明 `init`、`run`、`chat`、`tui` 等子命令，并把执行逻辑转交给
 * `commands/` 下的具体实现。入口层只处理参数拼接、默认 TUI 和异常展示，
 * 不直接承载 agent、工具或 TUI 的业务流程。
 */
import { createRequire } from "node:module";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { acpCheckCommand } from "./commands/acp.js";
import { initCommand } from "./commands/init.js";
import { widgetRenderCommand } from "./commands/widget.js";
import { registerApplicationImportCommands } from "./commands/applicationImports.js";
import { registerComputerCommands } from "./commands/computer.js";
import { registerCuCommands } from "./commands/cu.js";
import { registerBrowserCommands } from "./commands/browser.js";
import { registerInAppBrowserCommands } from "./commands/iab.js";
import { registerRemoteCommands } from "./commands/remote.js";
import { referenceKindsCommand, referenceSearchCommand, referenceResolveCommand, referenceGraphCommand,
  referenceTokenCommand, referenceContextCommand, referenceOpenCommand } from "./commands/references.js";
import { registerFatigueCommands } from "./commands/fatigue.js";
import { registerUserInputCommands } from "./commands/userInput.js";
import { registerPersonaCommands } from "./commands/persona.js";
import { registerSoulCommands } from "./commands/soul.js";
import { doctorCommand } from "./commands/doctor.js";
import { runCommand } from "./commands/run.js";
import type { RunCommandOptions } from "../runtime/oneShot.js";
import { chatCommand } from "./commands/chat.js";
import { evalCompareCommand, evalRunCommand } from "./commands/evals.js";
import { resumeCommand } from "./commands/resume.js";
import { sessionsCommand, type SessionsCommandOptions } from "./commands/sessions.js";
import { sessionExportCommand, sessionImportCommand } from "./commands/sessionTransfer.js";
import type { SessionTransferFormat } from "../session/transfer.js";
import { tuiCommand } from "./commands/tui.js";
import { registerSkillCommands } from "./commands/skills.js";
import { runtimeHostCommand } from "./commands/runtimeHost.js";
import { emotionGetCommand, emotionSetBaseCommand, emotionSetContextCommand, emotionStatusCommand } from "./commands/emotion.js";
import { imageEditCommand, imageGenerateCommand, imageModelsCommand } from "./commands/image.js";
import { videoAnalyzeCommand } from "./commands/video.js";
import { telegramDmCommand, telegramDmOwnerCommand, telegramRunCommand } from "./commands/telegram.js";
import {
  activityConfigCommand,
  activityConfigSetCommand,
  activityDigestCommand,
  activityReportCommand,
  activityAnalyzeCommand,
  activityRetryFailedCommand,
  activityRecordingCommand,
  activitySearchCommand,
  activitySessionsCommand,
  activityShowCommand,
  activityStatusCommand,
  activitySummaryCommand
} from "./commands/activity.js";
import {
  automationCreateCommand,
  automationDeleteCommand,
  automationListCommand,
  automationPendingCommand,
  automationPauseCommand,
  automationResumeCommand,
  automationRunCommand,
  daemonInstallCommand,
  daemonRunCommand,
  daemonStatusCommand,
  daemonUninstallCommand,
  sessionGoalActionCommand,
  sessionGoalSetCommand,
  graphActionCommand,
  graphListCommand,
  taskActionCommand,
  taskCreateCommand,
  taskEventsCommand,
  taskGetCommand,
  taskMessageCommand,
  taskWaitCommand,
  taskInspectCommand,
  taskContinueCommand,
  taskListCommand
} from "./commands/runtimeManagement.js";
import {
  diaryRefreshCommand,
  diaryShowCommand,
  heartbeatRunCommand,
  heartbeatShowCommand,
  heartbeatStatusCommand,
  memoryAddCommand,
  memoryArchiveCommand,
  memoryManageCommand,
  memoryExportCommand,
  memoryClearCommand,
  memoryListCommand,
  memorySearchCommand,
  memoryStatsCommand,
  memorySleepCommand,
  temporalFactsCommand,
  temporalDateReferenceCommand,
  temporalCalendarCommand,
  temporalIndexFactsCommand,
  historySearchCommand,
  historyDayCommand,
  reflectionRunCommand,
  reflectionStatusCommand,
  todoClearCommand,
  todoReplaceCommand,
  todoShowCommand
} from "./commands/localCapabilities.js";

// 输出流的异步错误不会被命令的 try/catch 捕获，不能把未交付的结果报告为成功。
process.stdout.on("error", (error: Error) => {
  if (Number(process.exitCode ?? 0) === 0) process.exitCode = 1;
  console.error(`Failed to write standard output: ${error.message}`);
});
process.stderr.on("error", () => {
  if (Number(process.exitCode ?? 0) === 0) process.exitCode = 1;
});

const program = new Command().exitOverride();
// CLI 的工作区以用户执行 biny 时的当前目录为准。
const workspaceRoot = process.cwd();
// `pnpm dev -- <command>` 会把分隔符保留在 tsx 脚本的 argv 中；去掉它，保证开发入口和已安装的 biny 解析一致。
const cliArgv = process.argv[2] === "--"
  ? [...process.argv.slice(0, 2), ...process.argv.slice(3)]
  : process.argv;
// 版本号来自 package.json，界面头部和 `--version` 用同一个来源。
const { version: cliVersion } = createRequire(import.meta.url)("../../package.json") as { version: string };

program.name("biny").description("Biny — local-first agent for your terminal and desktop").version(cliVersion)
  .addOption(new Option("--theme <name>", "terminal colors for interactive sessions").choices(["dark", "light"]))
  .configureHelp({ sortSubcommands: true, showGlobalOptions: true })
  .showHelpAfterError("Run biny <command> --help for usage.")
  .addHelpText("before", [
    "Quick start:",
    "  biny                         Start a new terminal chat",
    "  biny resume                  Choose a previous session",
    '  biny run "task" --headless   Run once without interactive prompts',
    "  biny tui --theme light       Use colors for a light terminal",
    ""
  ].join("\n"));
registerSoulCommands(program);
registerPersonaCommands(program, workspaceRoot);
registerFatigueCommands(program);
registerUserInputCommands(program, wrap);
registerSkillCommands(program, workspaceRoot);
registerComputerCommands(program);
registerCuCommands(program);
registerBrowserCommands(program);
registerInAppBrowserCommands(program);
registerRemoteCommands(program, workspaceRoot, wrap);

program.command("acp").description("Inspect external ACP Agents").command("check")
  .argument("<provider>", "configured ACP provider alias").option("--json", "print JSON")
  .action((provider: string, options: { json?: boolean }) => wrap(() => acpCheckCommand(workspaceRoot, provider, options))());

const image = program.command("image").description("Generate and edit images with configured providers");
image.command("models").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => imageModelsCommand(workspaceRoot, options))());
image.command("generate").argument("<prompt...>", "image description").option("--model <model>", "providerAlias:modelId or Gemini model id").option("--aspect <ratio>", "aspect ratio like 16:9, 9:16, 1:1, or auto").option("--size <size>", "alias of --aspect").option("--reference <path>", "reference image (repeatable)", collectStringOption, []).option("--json", "print JSON")
  .action((prompt: string[], options: { model?: string; aspect?: string; size?: string; reference?: string[]; json?: boolean }) => wrap(() => imageGenerateCommand(workspaceRoot, prompt.join(" "), options))());
image.command("edit").argument("<image-path>", "source image to edit").argument("<prompt...>", "edit description").option("--model <model>", "providerAlias:modelId or Gemini model id").option("--aspect <ratio>", "aspect ratio like 16:9, 9:16, 1:1, or auto").option("--size <size>", "alias of --aspect").option("--json", "print JSON")
  .action((editPath: string, prompt: string[], options: { model?: string; aspect?: string; size?: string; json?: boolean }) => wrap(() => imageEditCommand(workspaceRoot, editPath, prompt.join(" "), options))());

const video = program.command("video").description("Analyze video files with Gemini");
video.command("analyze").argument("<video-path>", "video file path or @attachments reference").argument("<prompt...>", "what to analyze").option("--model <model>", "providerAlias:modelId or Gemini model id").option("--json", "print JSON")
  .action((videoPath: string, prompt: string[], options: { model?: string; json?: boolean }) => wrap(() => videoAnalyzeCommand(workspaceRoot, videoPath, prompt.join(" "), options))());

const telegram = program.command("telegram").description("Connect an owner-controlled Telegram bot to this workspace");
telegram.command("run").description("Run the Telegram bridge in the foreground")
  .action(wrap(() => telegramRunCommand(workspaceRoot)));
telegram.command("dm-owner").argument("<message...>", "message to send to the configured owner")
  .action((message: string[]) => wrap(() => telegramDmOwnerCommand(workspaceRoot, message.join(" ")))());
telegram.command("dm").argument("<user-id>", "positive numeric Telegram user ID").argument("<message...>", "message to send")
  .action((userId: string, message: string[]) => wrap(() => telegramDmCommand(userId, message.join(" ")))());

const ref = program.command("ref").description("Search and resolve local @ references");
ref.command("kinds").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => referenceKindsCommand(workspaceRoot, options))());
ref.command("search").argument("[query]", "search text", "").option("--kind <kind>", "reference kind or Chinese name")
  .option("--limit <count>", "maximum results", parsePositiveInteger).option("--json", "print JSON")
  .action((query: string, options: { kind?: string; limit?: number; json?: boolean }) => wrap(() => referenceSearchCommand(workspaceRoot, query, options))());
ref.command("resolve").argument("<uri>", "reference URI").option("--json", "print JSON")
  .action((uri: string, options: { json?: boolean }) => wrap(() => referenceResolveCommand(workspaceRoot, uri, options))());
ref.command("token").argument("<uri>", "reference URI").argument("[label]", "display label")
  .action((uri: string, label?: string) => wrap(() => referenceTokenCommand(workspaceRoot, uri, label))());
ref.command("context").argument("[text]", "message containing @ references").option("--thread <id>", "read latest active user message")
  .option("--json", "print JSON")
  .action((input: string | undefined, options: { thread?: string; json?: boolean }) => wrap(() => referenceContextCommand(workspaceRoot, input, options))());
ref.command("open").argument("<uri>", "reference URI")
  .action((uri: string) => wrap(() => referenceOpenCommand(workspaceRoot, uri))());
for (const action of ["link", "unlink"] as const) {
  ref.command(action).argument("<source-uri>").argument("<target-uri>").option("--json", "print JSON")
    .action((source: string, target: string, options: { json?: boolean }) => wrap(() => referenceGraphCommand(workspaceRoot, action, source, target, options))());
}
for (const action of ["backlinks", "outlinks", "related", "graph", "promote", "pin", "unpin"] as const) {
  ref.command(action).argument("<uri>").option("--json", "print JSON")
    .action((uri: string, options: { json?: boolean }) => wrap(() => referenceGraphCommand(workspaceRoot, action, uri, undefined, options))());
}
ref.command("pins").option("--json", "print JSON")
  .action((options: { json?: boolean }) => wrap(() => referenceGraphCommand(workspaceRoot, "pins", undefined, undefined, options))());
ref.command("snippet").argument("<message-uri>").requiredOption("--start <offset>", "inclusive offset", parseNonNegativeInteger)
  .requiredOption("--end <offset>", "exclusive offset", parsePositiveInteger).option("--json", "print JSON")
  .action((uri: string, options: { start: number; end: number; json?: boolean }) => wrap(() => referenceGraphCommand(workspaceRoot, "snippet", uri, undefined, options))());
ref.command("scratch").argument("<content>").option("--ttl-ms <milliseconds>", "time to live", parsePositiveInteger)
  .option("--json", "print JSON")
  .action((content: string, options: { ttlMs?: number; json?: boolean }) => wrap(() => referenceGraphCommand(workspaceRoot, "scratch", content, undefined, options))());

program.command("init").description("Initialize global Biny config and workspace data").action(wrap(() => initCommand(workspaceRoot)));
program.command("doctor").description("Check local environment and configuration").action(wrap(() => doctorCommand(workspaceRoot)));
program
  .command("chat")
  .description("Start a new interactive terminal session (alias of tui)")
  .action(() => wrap(() => chatCommand(workspaceRoot, cliVersion, program.opts<{ theme?: string }>().theme))());
program.command("tui").description("Start terminal UI mode")
  .action(wrap(() => tuiCommand(workspaceRoot, cliVersion, undefined, "new", program.opts<{ theme?: string }>().theme)));
program
  .command("runtime-host", { hidden: true })
  .description("Run the shared Runtime Host process")
  .option("--workspace-root <path>", "workspace root")
  .option("--persistence-root <path>", "session and runtime persistence root")
  .option("--config-dir <path>", "global config directory")
  .option("--attachment-root <path>", "attachment directory")
  .option("--session-id <id>", "session to resume")
  .option("--resume-interrupted", "resume the latest interrupted turn")
  .allowUnknownOption()
  .action(() => wrap(runtimeHostCommand)());
const daemon = program.command("daemon").description("Manage the local resident Runtime Host");
daemon.command("install").description("Install and load a user LaunchAgent").action(wrap(() => daemonInstallCommand(workspaceRoot)));
daemon.command("uninstall").description("Unload and remove the user LaunchAgent").action(wrap(() => daemonUninstallCommand(workspaceRoot)));
daemon.command("status").description("Show LaunchAgent and Runtime Host status").action(wrap(() => daemonStatusCommand(workspaceRoot)));
daemon.command("run").description("Run the Runtime Host in the foreground").action(wrap(() => daemonRunCommand(workspaceRoot)));

const automation = program.command("automation").description("Manage durable local automations");
automation.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => automationListCommand(workspaceRoot, options))());
automation.command("pending").argument("[automationId]", "filter by automation id").option("--json", "print JSON").action((automationId: string | undefined, options: { json?: boolean }) => wrap(() => automationPendingCommand(workspaceRoot, automationId, options))());
automation
  .command("create")
  .argument("<name>", "automation name")
  .requiredOption("--prompt <text>", "prompt to execute")
  .requiredOption("--trigger <type>", "heartbeat, cron, interval, or once")
  .option("--cron <expression>", "cron expression")
  .option("--timezone <iana-name>", "IANA time zone for cron schedules")
  .option("--interval-ms <milliseconds>", "interval in milliseconds", parsePositiveInteger)
  .option("--at <timestamp>", "ISO timestamp for once")
  .option("--jitter-ms <milliseconds>", "maximum schedule jitter", parseNonNegativeInteger)
  .option("--session <id>", "heartbeat target session")
  .option("--max-fires <count>", "maximum fire count", parsePositiveInteger)
  .option("--expires-at <timestamp>", "ISO expiry timestamp")
  .option("--json", "print JSON")
  .action((name: string, options: { prompt: string; trigger: string; cron?: string; timezone?: string; intervalMs?: number; at?: string; jitterMs?: number; session?: string; maxFires?: number; expiresAt?: string; json?: boolean }) => wrap(() => automationCreateCommand(workspaceRoot, {
    name,
    triggerType: options.trigger as "heartbeat" | "cron" | "interval" | "once",
    schedule: { cron: options.cron, timezone: options.timezone, intervalMs: options.intervalMs, at: options.at, jitterMs: options.jitterMs },
    executionTemplate: { prompt: options.prompt, sessionId: options.session },
    maxFires: options.maxFires,
    expiresAt: options.expiresAt
  }, options))());
for (const [name, action] of [["pause", automationPauseCommand], ["resume", automationResumeCommand], ["run", automationRunCommand], ["delete", automationDeleteCommand]] as const) {
  automation.command(name).argument("<automationId>", "automation id").option("--json", "print JSON").action((automationId: string, options: { json?: boolean }) => wrap(() => action(workspaceRoot, automationId, options))());
}

const task = program.command("task").description("Manage durable TaskRuns");
task
  .command("create")
  .argument("<task...>", "task text")
  .option("--session <id>", "session id")
  .option("--parent-run <id>", "parent AgentRun id")
  .option("--agent <name>", "named subagent definition")
  .option("--verification <json>", "deterministic verification contract JSON")
  .option("--json", "print JSON")
  .action((input: string[], options: { session?: string; parentRun?: string; agent?: string; verification?: string; json?: boolean }) => wrap(() => taskCreateCommand(workspaceRoot, input.join(" "), { json: options.json, sessionId: options.session, parentRunId: options.parentRun, agent: options.agent, verification: options.verification }))());
for (const [name, action] of [["start", "start"], ["cancel", "cancel"], ["approve", "approve"], ["resume", "resume"], ["retry", "retry"]] as const) {
  const cmd = task.command(name).argument("<taskRunId>", "TaskRun id");
  if (name === "cancel") cmd.option("--reason <text>", "cancellation reason");
  if (name === "start") cmd.option("--retry-safety <safety>", "safe, idempotent, unsafe, or unknown");
  if (name === "approve") cmd.requiredOption("--approval-id <id>", "exact approval id shown by the current needs_approval result");
  cmd.option("--json", "print JSON")
    .action((taskRunId: string, options: { reason?: string; retrySafety?: string; approvalId?: string; json?: boolean }) => wrap(() => taskActionCommand(workspaceRoot, action, taskRunId, options))());
}
task.command("run").argument("<taskRunId>", "TaskRun id").option("--retry-safety <safety>", "safe, idempotent, unsafe, or unknown").option("--json", "print JSON").action((taskRunId: string, options: { retrySafety?: string; json?: boolean }) => wrap(() => taskActionCommand(workspaceRoot, "run", taskRunId, options))());
task.command("get").argument("<taskRunId>", "TaskRun id").option("--json", "print JSON").action((taskRunId: string, options: { json?: boolean }) => wrap(() => taskGetCommand(workspaceRoot, taskRunId, options))());
task.command("message").argument("<taskRunId>", "TaskRun id").argument("<message...>", "message to the active child")
  .requiredOption("--session <id>", "owning session id").option("--message-id <id>", "stable message identity for a retry").option("--json", "print JSON")
  .action((taskRunId: string, message: string[], options: { session: string; messageId?: string; json?: boolean }) => wrap(() => taskMessageCommand(workspaceRoot, taskRunId, message.join(" "), options))());
task.command("continue").argument("<taskRunId>", "completed TaskRun id").argument("<message...>", "additional bounded task")
  .requiredOption("--session <id>", "owning session id").option("--message-id <id>", "stable continuation identity").option("--json", "print JSON")
  .action((taskRunId: string, message: string[], options: { session: string; messageId?: string; json?: boolean }) => wrap(() => taskContinueCommand(workspaceRoot, taskRunId, message.join(" "), options))());
task.command("inspect").argument("<taskRunId>", "TaskRun id").requiredOption("--session <id>", "owning session id")
  .option("--attempt-id <id>", "inspect a historical attempt").option("--after-sequence <n>", "Worker event cursor", parseNonNegativeInteger)
  .option("--limit <n>", "maximum events", parsePositiveInteger).option("--json", "print JSON")
  .action((taskRunId: string, options: { session: string; attemptId?: string; afterSequence?: number; limit?: number; json?: boolean }) => wrap(() => taskInspectCommand(workspaceRoot, taskRunId, options))());
task.command("wait").argument("<taskRunId>", "TaskRun id").requiredOption("--session <id>", "owning session id")
  .option("--wait-ms <ms>", "wait up to 60000ms for an update", parseNonNegativeInteger, 0).option("--after-revision <revision>", "last observed revision", parseNonNegativeInteger).option("--json", "print JSON")
  .action((taskRunId: string, options: { session: string; waitMs?: number; afterRevision?: number; json?: boolean }) => wrap(() => taskWaitCommand(workspaceRoot, taskRunId, options))());
task.command("list").option("--newest-first", "show the newest tasks first").option("--status <status>", "TaskRun status").option("--limit <count>", "maximum rows", parsePositiveInteger)
  .option("--cursor <cursor>", "continue from the previous page's nextCursor", parseTaskCursor).option("--json", "print JSON")
  .action((options: { status?: string; limit?: number; cursor?: number; newestFirst?: boolean; json?: boolean }) => wrap(() => taskListCommand(workspaceRoot, options))());
task.command("events").argument("<taskRunId>", "TaskRun id").option("--limit <count>", "maximum events", parsePositiveInteger).option("--json", "print JSON").action((taskRunId: string, options: { limit?: number; json?: boolean }) => wrap(() => taskEventsCommand(workspaceRoot, taskRunId, options))());

const memory = program.command("memory").description("Manage local memory");
memory.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => memoryListCommand(workspaceRoot, options))());
memory.command("stats").description("Show memory store counts and maintenance status").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => memoryStatsCommand(workspaceRoot, options))());
memory.command("search").argument("<query...>", "search query").option("--tag <tag...>", "filter entries carrying any given tag").option("--thread-id <id>", "filter by one thread ID").option("--user-id <id>", "filter by one user ID and shared entries").option("--user-ids <ids...>", "filter by any user ID and shared entries").option("--limit <count>", "maximum matches", parsePositiveInteger).option("--threshold <score>", "minimum similarity between 0 and 1", parseUnitInterval).option("--json", "print JSON").action((query: string[], options: { limit?: number; threshold?: number; tag?: string[]; threadId?: string; userId?: string; userIds?: string[]; json?: boolean }) => wrap(() => memorySearchCommand(workspaceRoot, query.join(" "), options))());
memory.command("add").argument("[content]", "memory text").option("--entry <json>", "structured memory JSON instead of text").option("--json", "print JSON").action((content: string | undefined, options: { entry?: string; json?: boolean }) => wrap(() => memoryAddCommand(workspaceRoot, content, options))());
memory.command("archive").description("Export conversation transcripts to local Markdown; does not archive facts").action(wrap(memoryExportCommand));
memory.command("archive-entry").argument("<id>", "memory id").requiredOption("--yes", "confirm archive").option("--json", "print JSON").action((id: string, options: { yes?: boolean; json?: boolean }) => wrap(() => memoryArchiveCommand(workspaceRoot, id, options))());
memory.command("get").argument("<id>").option("--json", "print JSON").action((id: string, options: { json?: boolean }) => wrap(() => memoryManageCommand(workspaceRoot, "get", id, options))());
memory.command("update").argument("<id>").requiredOption("--entry <json>", "patch fields").option("--json", "print JSON").action((id: string, options: { entry: string; json?: boolean }) => wrap(() => memoryManageCommand(workspaceRoot, "update", id, options))());
memory.command("delete").argument("<id>").requiredOption("--yes", "confirm permanent deletion").option("--json", "print JSON").action((id: string, options: { yes?: boolean; json?: boolean }) => wrap(() => memoryManageCommand(workspaceRoot, "delete", id, options))());
memory.command("restore").argument("<id>", "archive id").option("--json", "print JSON").action((id: string, options: { json?: boolean }) => wrap(() => memoryManageCommand(workspaceRoot, "restore", id, options))());
memory.command("archived").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => memoryManageCommand(workspaceRoot, "archived", undefined, options))());
memory.command("grep").argument("<query...>", "literal text in conversation history").option("--json", "print JSON").action((query: string[], options: { json?: boolean }) => wrap(() => historySearchCommand(query.join(" "), { json: options.json, literal: true }))());
memory.command("facts").requiredOption("--from <day>", "inclusive YYYY-MM-DD").requiredOption("--to <day>", "exclusive YYYY-MM-DD")
  .option("--session-id <id>", "filter one session").option("--limit <n>", "maximum results, up to 50")
  .option("--offset <n>", "pagination offset").option("--json", "print JSON")
  .action((options: { from: string; to: string; sessionId?: string; limit?: string; offset?: string; json?: boolean }) => wrap(() => temporalFactsCommand(options))());
memory.command("date-ref").requiredOption("--from <day>", "inclusive YYYY-MM-DD").requiredOption("--to <day>", "exclusive YYYY-MM-DD")
  .requiredOption("--time-zone <zone>", "IANA time zone").option("--label <text>", "display label").option("--json", "print JSON")
  .action((options: { from: string; to: string; timeZone: string; label?: string; json?: boolean }) => wrap(() => temporalDateReferenceCommand(options))());
memory.command("calendar").requiredOption("--from <day>", "inclusive YYYY-MM-DD").requiredOption("--to <day>", "exclusive YYYY-MM-DD")
  .requiredOption("--time-zone <zone>", "IANA time zone").option("--allow-calendar", "explicitly request macOS Calendar access")
  .option("--json", "print JSON")
  .action((options: { from: string; to: string; timeZone: string; allowCalendar?: boolean; json?: boolean }) => wrap(() => temporalCalendarCommand(options))());
memory.command("index-facts").argument("<session-id>").option("--json", "print JSON").action((sessionId: string, options: { json?: boolean }) => wrap(() => temporalIndexFactsCommand(workspaceRoot, sessionId, options))());
memory.command("clear").requiredOption("--yes", "confirm clear").option("--thread-id <id>", "clear active memories for one thread only").option("--json", "print JSON").action((options: { yes?: boolean; threadId?: string; json?: boolean }) => wrap(() => memoryClearCommand(workspaceRoot, options))());
const history = program.command("history").description("Search past conversation transcripts");
history.command("day").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--json", "print JSON")
  .action((date: string, options: { json?: boolean }) => wrap(() => historyDayCommand(date, options))());
history.command("search").argument("<query...>", "full-text query over past user and assistant messages").option("--limit <n>", "maximum hits", parsePositiveInteger, 8).option("--json", "print JSON").action((query: string[], options: { limit: number; json?: boolean }) => wrap(() => historySearchCommand(query.join(" "), { limit: options.limit, json: options.json }))());

memory.command("sleep").option("--run", "run maintenance now").option("--preview", "preview without mutation").option("--runs", "recent maintenance runs").option("--cancel", "cancel active maintenance").option("--yes", "confirm maintenance").option("--json", "print JSON").action((options: Parameters<typeof memorySleepCommand>[1]) => wrap(() => memorySleepCommand(workspaceRoot, options))());

const diary = program.command("diary").description("Show or refresh daily notes");
diary.command("show").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--json", "print JSON").action((date: string, options: { json?: boolean }) => wrap(() => diaryShowCommand(workspaceRoot, date, options))());
diary.command("refresh").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--force", "refresh even when markers exist").option("--json", "print JSON").action((date: string, options: { force?: boolean; json?: boolean }) => wrap(() => diaryRefreshCommand(workspaceRoot, date, options))());

const reflection = program.command("reflection").description("Run or inspect daily self-reflection");
reflection.command("status").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--json", "print JSON").action((date: string, options: { json?: boolean }) => wrap(() => reflectionStatusCommand(workspaceRoot, date, options))());
reflection.command("run").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--force", "rewrite an existing diary").option("--json", "print JSON").action((date: string, options: { force?: boolean; json?: boolean }) => wrap(() => reflectionRunCommand(workspaceRoot, date, options))());

const heartbeat = program.command("heartbeat").description("Inspect or trigger Heartbeat");
heartbeat.command("status").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => heartbeatStatusCommand(workspaceRoot, options))());
heartbeat.command("run").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => heartbeatRunCommand(workspaceRoot, options))());
heartbeat.command("show").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => heartbeatShowCommand(workspaceRoot, options))());

const todo = program.command("todo").description("Manage the current session Todo list");
program.command("widget").description("Render a self-contained interactive HTML/SVG widget")
  .requiredOption("--html <file>", "HTML fragment file")
  .requiredOption("--title <text>", "accessible widget title")
  .option("--description <text>", "widget description")
  .option("--out <file>", "save a standalone HTML document")
  .option("--json", "print the widget and document as JSON")
  .action((options: Parameters<typeof widgetRenderCommand>[0]) => wrap(() => widgetRenderCommand(options))());
todo.command("show").option("--session <id>", "session id; defaults to latest").option("--json", "print JSON").action((options: { session?: string; json?: boolean }) => wrap(() => todoShowCommand(workspaceRoot, options.session, options))());
todo.command("replace").requiredOption("--todos <json>", "complete Todo list JSON").option("--session <id>", "session id; defaults to latest").option("--json", "print JSON").action((options: { todos: string; session?: string; json?: boolean }) => wrap(() => todoReplaceCommand(workspaceRoot, options.session, options.todos, options))());
todo.command("clear").requiredOption("--yes", "confirm clear").option("--session <id>", "session id; defaults to latest").option("--json", "print JSON").action((options: { yes?: boolean; session?: string; json?: boolean }) => wrap(() => todoClearCommand(workspaceRoot, options.session, options))());

const goal = program.command("goal").description("Manage session goals");
registerSessionManagementCommands(program, goal, workspaceRoot, wrap);
goal.command("show").option("--session <id>", "session id").option("--json", "print JSON").action((options: { session: string; json?: boolean }) => wrap(() => sessionGoalActionCommand(workspaceRoot, "show", options))());
goal.command("set").argument("<objective>", "complete goal objective").requiredOption("--session <id>", "session id").option("--token-budget <tokens>", "optional token budget", parsePositiveInteger).option("--json", "print JSON").action((objective: string, options: { session: string; tokenBudget?: number; json?: boolean }) => wrap(() => sessionGoalSetCommand(workspaceRoot, objective, options))());
goal.command("clear").requiredOption("--session <id>", "session id").option("--json", "print JSON").action((options: { session: string; json?: boolean }) => wrap(() => sessionGoalActionCommand(workspaceRoot, "clear", options))());
for (const action of ["pause", "resume"] as const) {
  goal.command(action).requiredOption("--session <id>", "session id").option("--json", "print JSON").action((options: { session: string; json?: boolean }) => wrap(() => sessionGoalActionCommand(workspaceRoot, action, options))());
}

const graph = program.command("graph").description("Manage durable Agent Graphs");
graph.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => graphListCommand(workspaceRoot, options))());
for (const [name, action] of [["pause", "pause"], ["resume", "resume"], ["cancel", "cancel"], ["inspect", "inspect"]] as const) {
  graph.command(name).argument("<graphId>", "graph id").option("--json", "print JSON").action((graphId: string, options: { json?: boolean }) => wrap(() => graphActionCommand(workspaceRoot, action, graphId, options))());
}
graph.command("events").argument("<graphId>", "graph id")
  .option("--cursor <cursor>", "continue from the previous page's nextCursor", parseTaskCursor)
  .option("--limit <count>", "maximum events (1-1000, default 100)", parseGraphEventLimit).option("--json", "print JSON")
  .action((graphId: string, options: { cursor?: number; limit?: number; json?: boolean }) => wrap(() => graphActionCommand(workspaceRoot, "events", graphId, options))());

program
  .command("sessions")
  .description("List recorded sessions")
  .option("--limit <count>", "maximum sessions in one page", parsePositiveInteger)
  .option("--cursor <cursor>", "continue from a previous page")
  .option("--parent <session-id>", "only list direct children of a session")
  .option("--json", "print the page as JSON")
  .action((options: SessionsCommandOptions) => wrap(() => sessionsCommand(workspaceRoot, options))());
registerApplicationImportCommands(program, workspaceRoot);
const session = program.command("session").description("Manage sessions, usage and context");
session
  .command("list")
  .description("List recorded sessions")
  .option("--limit <count>", "maximum sessions in one page", parsePositiveInteger)
  .option("--cursor <cursor>", "continue from a previous page")
  .option("--parent <session-id>", "only list direct children of a session")
  .option("--json", "print the page as JSON")
  .action((options: SessionsCommandOptions) => wrap(() => sessionsCommand(workspaceRoot, options))());
registerConfigurationCommands(program, wrap);
registerDocumentCommands(program, workspaceRoot, wrap);
registerDesktopCommands(program, session, workspaceRoot, wrap);
registerSessionInspectionCommands(program, session, workspaceRoot, wrap);
registerSessionReadingCommands(program, session, workspaceRoot, wrap);
session
  .command("export")
  .description("Export a session to a Biny bundle (.json) or Claude Code (.jsonl) file")
  .argument("<session>", "session id or .jsonl path")
  .addOption(new Option("--format <format>", "biny (default) or claude").choices(["biny", "claude"]).default("biny"))
  .option("-o, --out <path>", "output file path; defaults to ./<sessionId>.<ext>")
  .option("--json", "print the result as JSON")
  .action((sessionRef: string, options: { format: "biny" | "claude"; out?: string; json?: boolean }) => {
    return wrap(() => sessionExportCommand(workspaceRoot, sessionRef, { format: options.format, out: options.out, json: options.json }))();
  });
session
  .command("import")
  .description("Import a Biny, Claude Code, Codex, or ChatGPT session file as a new session")
  .argument("<file>", "path to the session file to import")
  .addOption(new Option("--format <format>", "source format (auto-detected by default)").choices(["biny", "claude", "codex", "chatgpt"]))
  .option("--conversation <id>", "conversation to select from a ChatGPT export")
  .option("--json", "print the result as JSON")
  .action((file: string, options: { format?: SessionTransferFormat; conversation?: string; json?: boolean }) => {
    return wrap(() => sessionImportCommand(workspaceRoot, file, { format: options.format, conversationId: options.conversation, json: options.json }))();
  });
const activity = program.command("activity").description("Inspect local Activity Recorder data");
activity.command("retry-failed").description("Requeue failed analyses for the Desktop background analyzer").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => activityRetryFailedCommand(workspaceRoot, options))());
activity.command("analyze").argument("<session-id>", "activity session to analyze again").option("--json", "print JSON").action((sessionId: string, options: { json?: boolean }) => wrap(() => activityAnalyzeCommand(workspaceRoot, sessionId, options))());
activity.command("status").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => activityStatusCommand(workspaceRoot, options))());
for (const [name, enabled] of [["start", true], ["stop", false]] as const) {
  activity.command(name).description(enabled ? "Enable recording via the shared config" : "Pause recording via the shared config").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => activityRecordingCommand(workspaceRoot, enabled, options))());
}
activity.command("show").argument("<session-id>", "activity session to inspect").option("--json", "print JSON").action((sessionId: string, options: { json?: boolean }) => wrap(() => activityShowCommand(workspaceRoot, sessionId, options))());
const activityConfig = activity.command("config").description("Print the recorder config");
activityConfig.option("--json", "print JSON").action((options: { json?: boolean }) => wrap(() => activityConfigCommand(workspaceRoot, options))());
activityConfig
  .command("set")
  .argument("<key>", "ActivitySettings key, e.g. jpegQuality")
  .argument("<value>", "JSON value or raw string")
  .option("--json", "print JSON")
  .action((key: string, value: string, _options: { json?: boolean }, command: Command) => wrap(() => activityConfigSetCommand(workspaceRoot, key, value, command.optsWithGlobals<{ json?: boolean }>()))());
const activitySearch = activity
  .command("search")
  .argument("<query...>", "keyword query")
  .option("--limit <count>", "maximum results", parsePositiveInteger)
  .option("--json", "print JSON")
  .action((query: string[], options: { limit?: number; json?: boolean }) => wrap(() => activitySearchCommand(workspaceRoot, query.join(" "), options))());
activitySearch
  .command("semantic")
  .argument("<query...>", "semantic query")
  .option("--limit <count>", "maximum results", parsePositiveInteger)
  .option("--json", "print JSON")
  .action((query: string[], options: { limit?: number; json?: boolean }) => wrap(() => activitySearchCommand(workspaceRoot, query.join(" "), { ...options, semantic: true }))());
activity
  .command("sessions")
  .argument("[limit]", "maximum sessions", parsePositiveInteger)
  .option("--since <timestamp>", "ISO lower bound")
  .option("--json", "print JSON")
  .action((limit: number | undefined, options: { since?: string; json?: boolean }) => wrap(() => activitySessionsCommand(workspaceRoot, { ...options, limit }))());
activity
  .command("digest")
  .option("--lookback <minutes>", "minutes to include", parsePositiveInteger)
  .option("--max-analyzed <count>", "maximum analyzed sessions", parsePositiveInteger)
  .option("--json", "print JSON")
  .action((options: { lookback?: number; maxAnalyzed?: number; json?: boolean }) => wrap(() => activityDigestCommand(workspaceRoot, { lookbackMin: options.lookback, maxAnalyzed: options.maxAnalyzed, json: options.json }))());
activity
  .command("report")
  .argument("[date]", "today, yesterday, or YYYY-MM-DD", "today")
  .option("--force", "regenerate the report from stored analysis without using the cached report")
  .option("--skeleton", "render stored analysis without requesting the model")
  .option("--json", "print JSON")
  .action((date: string, options: { force?: boolean; skeleton?: boolean; json?: boolean }) => wrap(() => activityReportCommand(workspaceRoot, date, options))());
activity
  .command("summary")
  .argument("<kind>", "daily or weekly")
  .argument("[date]", "YYYY-MM-DD; weekly 使用七天范围的结束日", localDateKey())
  .option("--narrative", "generate model narrative")
  .option("--json", "print JSON")
  .action((kind: string, date: string, options: { narrative?: boolean; json?: boolean }) => wrap(async () => {
    if (kind !== "daily" && kind !== "weekly") throw new Error("summary kind 只支持 daily 或 weekly。");
    await activitySummaryCommand(workspaceRoot, kind, date, options);
  })());
const emotion = program.command("emotion").description("Read and update local emotion snapshots");
emotion.action(wrap(() => emotionStatusCommand()));
emotion.command("status").description("Show current emotion state").action(wrap(() => emotionStatusCommand()));
emotion
  .command("set-base")
  .argument("<mood>", "base mood")
  .argument("<energy>", "energy from 0 to 10")
  .argument("<valence>", "valence from 0 to 10")
  .argument("[description...]", "reason")
  .action((mood: string, energy: string, valence: string, description: string[]) => wrap(() => emotionSetBaseCommand(mood, energy, valence, description))());
emotion
  .command("set-context")
  .argument("<sessionId>", "session or chat id")
  .argument("<mood>", "context mood")
  .argument("<valence>", "valence from 0 to 10")
  .argument("[trigger...]", "reason")
  .action((sessionId: string, mood: string, valence: string, trigger: string[]) => wrap(() => emotionSetContextCommand(sessionId, mood, valence, trigger))());
emotion
  .command("get")
  .argument("[sessionId]", "session or chat id")
  .action((sessionId?: string) => wrap(() => emotionGetCommand(sessionId))());
program
  .command("run")
  .description("Run a one-shot agent task")
  .option("-m, --model <alias>", "override the configured model alias for this run")
  .option("--max-steps <steps>", "override the hard step limit", parsePositiveInteger)
  .option("--soft-steps <steps>", "override the soft step limit", parsePositiveInteger)
  .option("--permission-mode <mode>", "override permission mode: ask, read-only, auto, full-access")
  .option("--headless", "run non-interactively (defaults to full-access unless --permission-mode is set)")
  .option("--isolated", "run in a dedicated git worktree session")
  .option("--attachment <path>", "attach a workspace image (repeatable)", collectStringOption, [])
  .option("--verification <json>", "deterministic verification contract JSON")
  .option("--deadline-at-ms <timestamp>", "external Unix deadline in milliseconds", parsePositiveInteger)
  .option("--finalization-reserve-ms <milliseconds>", "reserve time for final checks and handoff", parseNonNegativeInteger)
  .option("--json", "print one machine-readable JSON result")
  .argument("<input...>", "task text (use '-' to include piped stdin)")
  .action((input: string[], options: RunCommandOptions) => wrap(async () => {
    const joined = await resolveRunInput(input);
    await runCommand(workspaceRoot, joined, options);
  })());
const evals = program.command("eval").description("Run and compare agent evaluations");
evals
  .command("run")
  .description("Run the built-in eval suite and write a report")
  .option("--label <label>", "label for this run, used in the report and comparisons")
  .option("--out <path>", "where to write the JSON report")
  .option("--task <id...>", "only run these task ids")
  .action((options: { label?: string; out?: string; task?: string[] }) => wrap(() => evalRunCommand(workspaceRoot, {
    ...(options.label === undefined ? {} : { label: options.label }),
    ...(options.out === undefined ? {} : { out: options.out }),
    ...(options.task === undefined ? {} : { tasks: options.task })
  }))());
evals
  .command("compare")
  .description("Compare two eval reports")
  .argument("<baseline>", "baseline report path")
  .argument("<candidate>", "candidate report path")
  .action((baseline: string, candidate: string) => wrap(() => evalCompareCommand(baseline, candidate))());

program
  .command("resume")
  .description("Resume an existing session in the TUI")
  .argument("[session]", "session id or .jsonl path; omit to choose from the session picker")
  .action((session: string | undefined) => wrap(() => resumeCommand(workspaceRoot, cliVersion, session, program.opts<{ theme?: string }>().theme))());


try {
  // 仅根选项启动 TUI；存在命令名时保留解析器的拼写建议和未知命令错误。
  const rootArguments = program.parseOptions(cliArgv.slice(2));
  if (rootArguments.operands.length === 0 && rootArguments.unknown.length === 0) {
    program.action(wrap(() => tuiCommand(workspaceRoot, cliVersion, undefined, "new", program.opts<{ theme?: string }>().theme)));
  }
  await program.parseAsync(cliArgv);
} catch (error) {
  if (error instanceof CommanderError) {
    // Commander 已输出帮助或参数错误；自然退出让输出流错误仍能更新最终状态。
    if (Number(process.exitCode ?? 0) === 0) process.exitCode = error.exitCode;
  } else {
    // 兜底捕获未经过 wrap() 的子命令异常，避免向普通用户终端倾倒 Node 堆栈。
    console.error(error instanceof Error ? error.message : String(error));
    const code = error && typeof error === "object" && "exitCode" in error && typeof (error as { exitCode?: unknown }).exitCode === "number"
      ? (error as { exitCode: number }).exitCode : 1;
    process.exitCode = code;
  }
}

function wrap(fn: () => Promise<void>): () => Promise<void> {
  // 所有命令都经过 wrap，保证异步异常不会打印冗长堆栈到普通用户界面。
  return async () => {
    try {
      await fn();
    } catch (error) {
      // CLI 层只负责把错误展示给用户，详细事件记录由 runtime / agent 层处理。
      console.error(error instanceof Error ? error.message : String(error));
      const code = error && typeof error === "object" && "exitCode" in error && typeof (error as { exitCode?: unknown }).exitCode === "number"
        ? (error as { exitCode: number }).exitCode : 1;
      process.exitCode = code;
    }
  };
}

// commander 只接管 InvalidArgumentError（打印单行错误后退出）；普通 Error 会穿透
// parseAsync 变成未处理异常，把堆栈打到终端，绕过 wrap() 的干净错误展示。
function parsePositiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new InvalidArgumentError(`Expected a positive integer, got: ${value}`);
  return parsed;
}

function parseUnitInterval(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) throw new InvalidArgumentError(`Expected a number between 0 and 1, got: ${value}`);
  return parsed;
}

async function resolveRunInput(parts: string[]): Promise<string> {
  if (!parts.includes("-")) return parts.join(" ");
  if (process.stdin.isTTY) throw new Error("'-' reads piped stdin, but standard input is a TTY.");
  const chunks: Buffer[] = [];
  let bytes = 0;
  const maxBytes = 512 * 1024;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buffer.length;
    if (bytes > maxBytes) throw new Error("Piped stdin exceeds the 512 KiB limit.");
    chunks.push(buffer);
  }
  const stdinText = Buffer.concat(chunks).toString("utf8").trim();
  const promptParts = parts.filter((part) => part !== "-");
  if (!promptParts.length) {
    if (!stdinText) throw new Error("Piped stdin was empty.");
    return stdinText;
  }
  return stdinText ? `${promptParts.join(" ")}\n\n${stdinText}` : promptParts.join(" ");
}

function collectStringOption(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function parseNonNegativeInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new InvalidArgumentError(`Expected a non-negative integer, got: ${value}`);
  return parsed;
}

function parseGraphEventLimit(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000) throw new InvalidArgumentError(`Expected a page size between 1 and 1000, got: ${value}`);
  return parsed;
}

function parseTaskCursor(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(parsed)) throw new InvalidArgumentError(`Expected a non-negative safe integer, got: ${value}`);
  return parsed;
}

function localDateKey(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${String(year)}-${month}-${day}`;
}
