#!/usr/bin/env node
import { createRequire } from "node:module";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import type { RunCommandOptions } from "../runtime/oneShot.js";
import type { SessionsCommandOptions } from "./commands/sessions.js";
import type { SessionTransferFormat } from "../session/transfer.js";
import type { memorySleepCommand } from "./commands/localCapabilities.js";
import type { widgetRenderCommand } from "./commands/widget.js";

process.stdout.on("error", (error: Error) => {
  if (Number(process.exitCode ?? 0) === 0) process.exitCode = 1;
  console.error(`Failed to write standard output: ${error.message}`);
});
process.stderr.on("error", () => {
  if (Number(process.exitCode ?? 0) === 0) process.exitCode = 1;
});

const workspaceRoot = process.cwd();
const cliArgv = process.argv[2] === "--"
  ? [...process.argv.slice(0, 2), ...process.argv.slice(3)]
  : process.argv;
const { version: cliVersion } = createRequire(import.meta.url)("../../package.json") as { version: string };

const inlineCommandNames = new Set([
  "acp", "image", "video", "telegram", "ref", "init", "doctor", "chat", "tui", "runtime-host",
  "daemon", "automation", "background", "personal", "react", "task", "memory", "history", "diary", "reflection", "heartbeat",
  "todo", "widget", "graph", "sessions", "activity", "emotion", "run", "eval", "resume"
]);

const userArgs = cliArgv.slice(2);
if (userArgs.length === 1 && (userArgs[0] === "-V" || userArgs[0] === "--version")) {
  process.stdout.write(`${cliVersion}\n`);
} else if (userArgs[0] === "runtime-host" && !userArgs.includes("-h") && !userArgs.includes("--help")) {
  await wrap(async () => {
    const { runtimeHostCommand } = await import("./commands/runtimeHost.js");
    await runtimeHostCommand();
  })();
} else {
  const program = new Command().exitOverride();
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

  program.command("acp").description("Inspect external ACP Agents").command("check")
    .argument("<provider>", "configured ACP provider alias").option("--json", "print JSON")
    .action((provider: string, options: { json?: boolean }) => wrap(async () => {
      const { acpCheckCommand } = await import("./commands/acp.js");
      await acpCheckCommand(workspaceRoot, provider, options);
    })());

  const image = program.command("image").description("Generate and edit images with configured providers");
  image.command("models").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { imageModelsCommand } = await import("./commands/image.js");
    await imageModelsCommand(workspaceRoot, options);
  })());
  image.command("generate").argument("<prompt...>", "image description").option("--model <model>", "providerAlias:modelId or Gemini model id").option("--aspect <ratio>", "aspect ratio like 16:9, 9:16, 1:1, or auto").option("--size <size>", "alias of --aspect").option("--reference <path>", "reference image (repeatable)", collectStringOption, []).option("--json", "print JSON")
    .action((prompt: string[], options: { model?: string; aspect?: string; size?: string; reference?: string[]; json?: boolean }) => wrap(async () => {
      const { imageGenerateCommand } = await import("./commands/image.js");
      await imageGenerateCommand(workspaceRoot, prompt.join(" "), options);
    })());
  image.command("edit").argument("<image-path>", "source image to edit").argument("<prompt...>", "edit description").option("--model <model>", "providerAlias:modelId or Gemini model id").option("--aspect <ratio>", "aspect ratio like 16:9, 9:16, 1:1, or auto").option("--size <size>", "alias of --aspect").option("--json", "print JSON")
    .action((editPath: string, prompt: string[], options: { model?: string; aspect?: string; size?: string; json?: boolean }) => wrap(async () => {
      const { imageEditCommand } = await import("./commands/image.js");
      await imageEditCommand(workspaceRoot, editPath, prompt.join(" "), options);
    })());

  const video = program.command("video").description("Analyze video files with Gemini");
  video.command("analyze").argument("<video-path>", "video file path or @attachments reference").argument("<prompt...>", "what to analyze").option("--model <model>", "providerAlias:modelId or Gemini model id").option("--json", "print JSON")
    .action((videoPath: string, prompt: string[], options: { model?: string; json?: boolean }) => wrap(async () => {
      const { videoAnalyzeCommand } = await import("./commands/video.js");
      await videoAnalyzeCommand(workspaceRoot, videoPath, prompt.join(" "), options);
    })());

  const telegram = program.command("telegram").description("Connect an owner-controlled Telegram bot to this workspace");
  telegram.command("run").description("Run the Telegram bridge in the foreground")
    .action(wrap(async () => {
      const { telegramRunCommand } = await import("./commands/telegram.js");
      await telegramRunCommand(workspaceRoot);
    }));
  telegram.command("dm-owner").argument("<message...>", "message to send to the configured owner")
    .action((message: string[]) => wrap(async () => {
      const { telegramDmOwnerCommand } = await import("./commands/telegram.js");
      await telegramDmOwnerCommand(workspaceRoot, message.join(" "));
    })());
  telegram.command("dm").argument("<user-id>", "positive numeric Telegram user ID").argument("<message...>", "message to send")
    .action((userId: string, message: string[]) => wrap(async () => {
      const { telegramDmCommand } = await import("./commands/telegram.js");
      await telegramDmCommand(userId, message.join(" "));
    })());

  const ref = program.command("ref").description("Search and resolve local @ references");
  ref.command("kinds").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { referenceKindsCommand } = await import("./commands/references.js");
    await referenceKindsCommand(workspaceRoot, options);
  })());
  ref.command("search").argument("[query]", "search text", "").option("--kind <kind>", "reference kind or Chinese name")
    .option("--limit <count>", "maximum results", parsePositiveInteger).option("--json", "print JSON")
    .action((query: string, options: { kind?: string; limit?: number; json?: boolean }) => wrap(async () => {
      const { referenceSearchCommand } = await import("./commands/references.js");
      await referenceSearchCommand(workspaceRoot, query, options);
    })());
  ref.command("resolve").argument("<uri>", "reference URI").option("--json", "print JSON")
    .action((uri: string, options: { json?: boolean }) => wrap(async () => {
      const { referenceResolveCommand } = await import("./commands/references.js");
      await referenceResolveCommand(workspaceRoot, uri, options);
    })());
  ref.command("token").argument("<uri>", "reference URI").argument("[label]", "display label")
    .action((uri: string, label?: string) => wrap(async () => {
      const { referenceTokenCommand } = await import("./commands/references.js");
      await referenceTokenCommand(workspaceRoot, uri, label);
    })());
  ref.command("context").argument("[text]", "message containing @ references").option("--thread <id>", "read latest active user message")
    .option("--json", "print JSON")
    .action((input: string | undefined, options: { thread?: string; json?: boolean }) => wrap(async () => {
      const { referenceContextCommand } = await import("./commands/references.js");
      await referenceContextCommand(workspaceRoot, input, options);
    })());
  ref.command("open").argument("<uri>", "reference URI")
    .action((uri: string) => wrap(async () => {
      const { referenceOpenCommand } = await import("./commands/references.js");
      await referenceOpenCommand(workspaceRoot, uri);
    })());
  for (const action of ["link", "unlink"] as const) {
    ref.command(action).argument("<source-uri>").argument("<target-uri>").option("--json", "print JSON")
      .action((source: string, target: string, options: { json?: boolean }) => wrap(async () => {
        const { referenceGraphCommand } = await import("./commands/references.js");
        await referenceGraphCommand(workspaceRoot, action, source, target, options);
      })());
  }
  for (const action of ["backlinks", "outlinks", "related", "graph", "promote", "pin", "unpin"] as const) {
    ref.command(action).argument("<uri>").option("--json", "print JSON")
      .action((uri: string, options: { json?: boolean }) => wrap(async () => {
        const { referenceGraphCommand } = await import("./commands/references.js");
        await referenceGraphCommand(workspaceRoot, action, uri, undefined, options);
      })());
  }
  ref.command("pins").option("--json", "print JSON")
    .action((options: { json?: boolean }) => wrap(async () => {
      const { referenceGraphCommand } = await import("./commands/references.js");
      await referenceGraphCommand(workspaceRoot, "pins", undefined, undefined, options);
    })());
  ref.command("snippet").argument("<message-uri>").requiredOption("--start <offset>", "inclusive offset", parseNonNegativeInteger)
    .requiredOption("--end <offset>", "exclusive offset", parsePositiveInteger).option("--json", "print JSON")
    .action((uri: string, options: { start: number; end: number; json?: boolean }) => wrap(async () => {
      const { referenceGraphCommand } = await import("./commands/references.js");
      await referenceGraphCommand(workspaceRoot, "snippet", uri, undefined, options);
    })());
  ref.command("scratch").argument("<content>").option("--ttl-ms <milliseconds>", "time to live", parsePositiveInteger)
    .option("--json", "print JSON")
    .action((content: string, options: { ttlMs?: number; json?: boolean }) => wrap(async () => {
      const { referenceGraphCommand } = await import("./commands/references.js");
      await referenceGraphCommand(workspaceRoot, "scratch", content, undefined, options);
    })());

  program.command("init").description("Initialize global Biny config and workspace data").action(wrap(async () => {
    const { initCommand } = await import("./commands/init.js");
    await initCommand(workspaceRoot);
  }));
  program.command("doctor").description("Check local environment and configuration").action(wrap(async () => {
    const { doctorCommand } = await import("./commands/doctor.js");
    await doctorCommand(workspaceRoot);
  }));
  program
    .command("chat")
    .description("Start a new interactive terminal session (alias of tui)")
    .action(() => wrap(async () => {
      const { chatCommand } = await import("./commands/chat.js");
      await chatCommand(workspaceRoot, cliVersion, program.opts<{ theme?: string }>().theme);
    })());
  program.command("tui").description("Start terminal UI mode")
    .action(wrap(async () => {
      const { tuiCommand } = await import("./commands/tui.js");
      await tuiCommand(workspaceRoot, cliVersion, undefined, "new", program.opts<{ theme?: string }>().theme);
    }));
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
    .action(() => wrap(async () => {
      const { runtimeHostCommand } = await import("./commands/runtimeHost.js");
      await runtimeHostCommand();
    })());

  const daemon = program.command("daemon").description("Manage the local resident Runtime Host");
  daemon.command("install").description("Install and load a user LaunchAgent").action(wrap(async () => {
    const { daemonInstallCommand } = await import("./commands/runtimeManagement.js");
    await daemonInstallCommand(workspaceRoot);
  }));
  daemon.command("uninstall").description("Unload and remove the user LaunchAgent").action(wrap(async () => {
    const { daemonUninstallCommand } = await import("./commands/runtimeManagement.js");
    await daemonUninstallCommand(workspaceRoot);
  }));
  daemon.command("status").description("Show LaunchAgent and Runtime Host status").action(wrap(async () => {
    const { daemonStatusCommand } = await import("./commands/runtimeManagement.js");
    await daemonStatusCommand(workspaceRoot);
  }));
  daemon.command("run").description("Run the Runtime Host in the foreground").action(wrap(async () => {
    const { daemonRunCommand } = await import("./commands/runtimeManagement.js");
    await daemonRunCommand(workspaceRoot);
  }));

  const automation = program.command("automation").description("Manage durable local automations");
  automation.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { automationListCommand } = await import("./commands/runtimeManagement.js");
    await automationListCommand(workspaceRoot, options);
  })());
  automation.command("pending").argument("[automationId]", "filter by automation id").option("--json", "print JSON").action((automationId: string | undefined, options: { json?: boolean }) => wrap(async () => {
    const { automationPendingCommand } = await import("./commands/runtimeManagement.js");
    await automationPendingCommand(workspaceRoot, automationId, options);
  })());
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
    .option("--source-session <id>", "conversation the routine was asked for in; defaults to BINY_AGENT_SESSION_ID")
    .option("--json", "print JSON")
    .action((name: string, options: { prompt: string; trigger: string; cron?: string; timezone?: string; intervalMs?: number; at?: string; jitterMs?: number; session?: string; maxFires?: number; expiresAt?: string; sourceSession?: string; json?: boolean }) => wrap(async () => {
      const { automationCreateCommand } = await import("./commands/runtimeManagement.js");
      await automationCreateCommand(workspaceRoot, {
        name,
        triggerType: options.trigger as "heartbeat" | "cron" | "interval" | "once",
        schedule: { cron: options.cron, timezone: options.timezone, intervalMs: options.intervalMs, at: options.at, jitterMs: options.jitterMs },
        executionTemplate: { prompt: options.prompt, sessionId: options.session },
        maxFires: options.maxFires,
        expiresAt: options.expiresAt,
        sourceSessionId: options.sourceSession ?? process.env.BINY_AGENT_SESSION_ID
      }, options);
    })());
  for (const [name, fnName] of [["pause", "automationPauseCommand"], ["resume", "automationResumeCommand"], ["run", "automationRunCommand"], ["delete", "automationDeleteCommand"]] as const) {
    automation.command(name).argument("<automationId>", "automation id").option("--json", "print JSON").action((automationId: string, options: { json?: boolean }) => wrap(async () => {
      const mod = await import("./commands/runtimeManagement.js");
      await mod[fnName](workspaceRoot, automationId, options);
    })());
  }

  const background = program.command("background").description("Run jobs for the personal assistant in hidden background conversations");
  background.command("start").argument("<title>", "short title in the user's language")
    .requiredOption("--task <text>", "what to do, the specifics and what done looks like")
    .option("--session <id>", "the main conversation dispatching it; defaults to BINY_AGENT_SESSION_ID").option("--json", "print JSON")
    .action((title: string, options: { task: string; session?: string; json?: boolean }) => wrap(async () => {
      const session = options.session ?? process.env.BINY_AGENT_SESSION_ID;
      if (!session) throw new Error("Specify --session or BINY_AGENT_SESSION_ID.");
      const { backgroundStartCommand } = await import("./commands/runtimeManagement.js");
      await backgroundStartCommand(workspaceRoot, title, { ...options, session });
    })());
  background.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { backgroundListCommand } = await import("./commands/runtimeManagement.js");
    await backgroundListCommand(workspaceRoot, options);
  })());
  background.command("message").argument("<runId>", "background run id").argument("<message...>", "extra instructions").option("--json", "print JSON")
    .action((runId: string, message: string[], options: { json?: boolean }) => wrap(async () => {
      const { backgroundMessageCommand } = await import("./commands/runtimeManagement.js");
      await backgroundMessageCommand(workspaceRoot, runId, message.join(" "), options);
    })());
  background.command("stop").argument("<runId>", "background run id").option("--json", "print JSON")
    .action((runId: string, options: { json?: boolean }) => wrap(async () => {
      const { backgroundStopCommand } = await import("./commands/runtimeManagement.js");
      await backgroundStopCommand(workspaceRoot, runId, options);
    })());

  program.command("react").description("React to a message in this conversation with an emoji").argument("<emoji>", "one emoji")
    .option("--message <id>", "message id; defaults to the user's latest message").option("--remove", "remove your reaction instead")
    .option("--session <id>", "conversation; defaults to BINY_AGENT_SESSION_ID").option("--json", "print JSON")
    .action((emoji: string, options: { message?: string; remove?: boolean; session?: string; json?: boolean }) => wrap(async () => {
      const session = options.session ?? process.env.BINY_AGENT_SESSION_ID;
      if (!session) throw new Error("Specify --session or BINY_AGENT_SESSION_ID.");
      const { reactCommand } = await import("./commands/runtimeManagement.js");
      await reactCommand(workspaceRoot, emoji, { ...options, session });
    })());

  const personal = program.command("personal").description("Personal assistant settings the assistant keeps for you");
  const prefs = personal.command("prefs").description("Preferences about when the assistant should speak up");
  const printPreferences = (value: unknown, json?: boolean): void => { console.log(json ? JSON.stringify(value) : JSON.stringify(value, null, 2)); };
  prefs.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { listPersonalPreferences } = await import("../runtime/personalPreferences.js");
    printPreferences(await listPersonalPreferences(), options.json);
  })());
  prefs.command("add").argument("<text...>", "the preference in the user's words, e.g. 价格变化超过 ¥100 再告诉我").option("--json", "print JSON")
    .action((text: string[], options: { json?: boolean }) => wrap(async () => {
      const { addPersonalPreference } = await import("../runtime/personalPreferences.js");
      printPreferences(await addPersonalPreference(text.join(" ")), options.json);
    })());
  prefs.command("remove").argument("<id>", "preference id from list").option("--json", "print JSON")
    .action((id: string, options: { json?: boolean }) => wrap(async () => {
      const { removePersonalPreference } = await import("../runtime/personalPreferences.js");
      if (!await removePersonalPreference(id)) throw new Error(`Unknown preference: ${id}`);
      printPreferences({ removed: id }, options.json);
    })());

  const task = program.command("task").description("Manage durable TaskRuns");
  task
    .command("create")
    .argument("<task...>", "task text")
    .option("--session <id>", "session id")
    .option("--parent-run <id>", "parent AgentRun id")
    .option("--agent <name>", "named subagent definition")
    .option("--verification <json>", "deterministic verification contract JSON")
    .option("--json", "print JSON")
    .action((input: string[], options: { session?: string; parentRun?: string; agent?: string; verification?: string; json?: boolean }) => wrap(async () => {
      const { taskCreateCommand } = await import("./commands/runtimeManagement.js");
      await taskCreateCommand(workspaceRoot, input.join(" "), { json: options.json, sessionId: options.session, parentRunId: options.parentRun, agent: options.agent, verification: options.verification });
    })());
  for (const [name, action] of [["start", "start"], ["cancel", "cancel"], ["approve", "approve"], ["resume", "resume"], ["retry", "retry"]] as const) {
    const cmd = task.command(name).argument("<taskRunId>", "TaskRun id");
    if (name === "cancel") cmd.option("--reason <text>", "cancellation reason");
    if (name === "start") cmd.option("--retry-safety <safety>", "safe, idempotent, unsafe, or unknown");
    if (name === "approve") cmd.requiredOption("--approval-id <id>", "exact approval id shown by the current needs_approval result");
    cmd.option("--json", "print JSON")
      .action((taskRunId: string, options: { reason?: string; retrySafety?: string; approvalId?: string; json?: boolean }) => wrap(async () => {
        const { taskActionCommand } = await import("./commands/runtimeManagement.js");
        await taskActionCommand(workspaceRoot, action, taskRunId, options);
      })());
  }
  task.command("run").argument("<taskRunId>", "TaskRun id").option("--retry-safety <safety>", "safe, idempotent, unsafe, or unknown").option("--json", "print JSON").action((taskRunId: string, options: { retrySafety?: string; json?: boolean }) => wrap(async () => {
    const { taskActionCommand } = await import("./commands/runtimeManagement.js");
    await taskActionCommand(workspaceRoot, "run", taskRunId, options);
  })());
  task.command("get").argument("<taskRunId>", "TaskRun id").option("--json", "print JSON").action((taskRunId: string, options: { json?: boolean }) => wrap(async () => {
    const { taskGetCommand } = await import("./commands/runtimeManagement.js");
    await taskGetCommand(workspaceRoot, taskRunId, options);
  })());
  task.command("message").argument("<taskRunId>", "TaskRun id").argument("<message...>", "message to the active child")
    .requiredOption("--session <id>", "owning session id").option("--message-id <id>", "stable message identity for a retry").option("--json", "print JSON")
    .action((taskRunId: string, message: string[], options: { session: string; messageId?: string; json?: boolean }) => wrap(async () => {
      const { taskMessageCommand } = await import("./commands/runtimeManagement.js");
      await taskMessageCommand(workspaceRoot, taskRunId, message.join(" "), options);
    })());
  task.command("continue").argument("<taskRunId>", "completed TaskRun id").argument("<message...>", "additional bounded task")
    .requiredOption("--session <id>", "owning session id").option("--message-id <id>", "stable continuation identity").option("--json", "print JSON")
    .action((taskRunId: string, message: string[], options: { session: string; messageId?: string; json?: boolean }) => wrap(async () => {
      const { taskContinueCommand } = await import("./commands/runtimeManagement.js");
      await taskContinueCommand(workspaceRoot, taskRunId, message.join(" "), options);
    })());
  task.command("inspect").argument("<taskRunId>", "TaskRun id").requiredOption("--session <id>", "owning session id")
    .option("--attempt-id <id>", "inspect a historical attempt").option("--after-sequence <n>", "Worker event cursor", parseNonNegativeInteger)
    .option("--limit <n>", "maximum events", parsePositiveInteger).option("--json", "print JSON")
    .action((taskRunId: string, options: { session: string; attemptId?: string; afterSequence?: number; limit?: number; json?: boolean }) => wrap(async () => {
      const { taskInspectCommand } = await import("./commands/runtimeManagement.js");
      await taskInspectCommand(workspaceRoot, taskRunId, options);
    })());
  task.command("wait").argument("<taskRunId>", "TaskRun id").requiredOption("--session <id>", "owning session id")
    .option("--wait-ms <ms>", "wait up to 60000ms for an update", parseNonNegativeInteger, 0).option("--after-revision <revision>", "last observed revision", parseNonNegativeInteger).option("--json", "print JSON")
    .action((taskRunId: string, options: { session: string; waitMs?: number; afterRevision?: number; json?: boolean }) => wrap(async () => {
      const { taskWaitCommand } = await import("./commands/runtimeManagement.js");
      await taskWaitCommand(workspaceRoot, taskRunId, options);
    })());
  task.command("list").option("--newest-first", "show the newest tasks first").option("--status <status>", "TaskRun status").option("--limit <count>", "maximum rows", parsePositiveInteger)
    .option("--cursor <cursor>", "continue from the previous page's nextCursor", parseTaskCursor).option("--json", "print JSON")
    .action((options: { status?: string; limit?: number; cursor?: number; newestFirst?: boolean; json?: boolean }) => wrap(async () => {
      const { taskListCommand } = await import("./commands/runtimeManagement.js");
      await taskListCommand(workspaceRoot, options);
    })());
  task.command("events").argument("<taskRunId>", "TaskRun id").option("--limit <count>", "maximum events", parsePositiveInteger).option("--json", "print JSON").action((taskRunId: string, options: { limit?: number; json?: boolean }) => wrap(async () => {
    const { taskEventsCommand } = await import("./commands/runtimeManagement.js");
    await taskEventsCommand(workspaceRoot, taskRunId, options);
  })());

  const memory = program.command("memory").description("Manage local memory");
  memory.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { memoryListCommand } = await import("./commands/localCapabilities.js");
    await memoryListCommand(workspaceRoot, options);
  })());
  memory.command("stats").description("Show memory store counts and maintenance status").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { memoryStatsCommand } = await import("./commands/localCapabilities.js");
    await memoryStatsCommand(workspaceRoot, options);
  })());
  memory.command("search").argument("<query...>", "search query").option("--tag <tag...>", "filter entries carrying any given tag").option("--thread-id <id>", "filter by one thread ID").option("--user-id <id>", "filter by one user ID and shared entries").option("--user-ids <ids...>", "filter by any user ID and shared entries").option("--limit <count>", "maximum matches", parsePositiveInteger).option("--threshold <score>", "minimum similarity between 0 and 1", parseUnitInterval).option("--json", "print JSON").action((query: string[], options: { limit?: number; threshold?: number; tag?: string[]; threadId?: string; userId?: string; userIds?: string[]; json?: boolean }) => wrap(async () => {
    const { memorySearchCommand } = await import("./commands/localCapabilities.js");
    await memorySearchCommand(workspaceRoot, query.join(" "), options);
  })());
  memory.command("add").argument("[content]", "memory text").option("--entry <json>", "structured memory JSON instead of text").option("--json", "print JSON").action((content: string | undefined, options: { entry?: string; json?: boolean }) => wrap(async () => {
    const { memoryAddCommand } = await import("./commands/localCapabilities.js");
    await memoryAddCommand(workspaceRoot, content, options);
  })());
  memory.command("archive").description("Export conversation transcripts to local Markdown; does not archive facts").action(wrap(async () => {
    const { memoryExportCommand } = await import("./commands/localCapabilities.js");
    await memoryExportCommand();
  }));
  memory.command("archive-entry").argument("<id>", "memory id").requiredOption("--yes", "confirm archive").option("--json", "print JSON").action((id: string, options: { yes?: boolean; json?: boolean }) => wrap(async () => {
    const { memoryArchiveCommand } = await import("./commands/localCapabilities.js");
    await memoryArchiveCommand(workspaceRoot, id, options);
  })());
  memory.command("get").argument("<id>").option("--json", "print JSON").action((id: string, options: { json?: boolean }) => wrap(async () => {
    const { memoryManageCommand } = await import("./commands/localCapabilities.js");
    await memoryManageCommand(workspaceRoot, "get", id, options);
  })());
  memory.command("update").argument("<id>").requiredOption("--entry <json>", "patch fields").option("--json", "print JSON").action((id: string, options: { entry: string; json?: boolean }) => wrap(async () => {
    const { memoryManageCommand } = await import("./commands/localCapabilities.js");
    await memoryManageCommand(workspaceRoot, "update", id, options);
  })());
  memory.command("delete").argument("<id>").requiredOption("--yes", "confirm permanent deletion").option("--json", "print JSON").action((id: string, options: { yes?: boolean; json?: boolean }) => wrap(async () => {
    const { memoryManageCommand } = await import("./commands/localCapabilities.js");
    await memoryManageCommand(workspaceRoot, "delete", id, options);
  })());
  memory.command("restore").argument("<id>", "archive id").option("--json", "print JSON").action((id: string, options: { json?: boolean }) => wrap(async () => {
    const { memoryManageCommand } = await import("./commands/localCapabilities.js");
    await memoryManageCommand(workspaceRoot, "restore", id, options);
  })());
  memory.command("archived").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { memoryManageCommand } = await import("./commands/localCapabilities.js");
    await memoryManageCommand(workspaceRoot, "archived", undefined, options);
  })());
  memory.command("grep").argument("<query...>", "literal text in conversation history").option("--json", "print JSON").action((query: string[], options: { json?: boolean }) => wrap(async () => {
    const { historySearchCommand } = await import("./commands/localCapabilities.js");
    await historySearchCommand(query.join(" "), { json: options.json, literal: true });
  })());
  memory.command("facts").requiredOption("--from <day>", "inclusive YYYY-MM-DD").requiredOption("--to <day>", "exclusive YYYY-MM-DD")
    .option("--session-id <id>", "filter one session").option("--limit <n>", "maximum results, up to 50")
    .option("--offset <n>", "pagination offset").option("--json", "print JSON")
    .action((options: { from: string; to: string; sessionId?: string; limit?: string; offset?: string; json?: boolean }) => wrap(async () => {
      const { temporalFactsCommand } = await import("./commands/localCapabilities.js");
      await temporalFactsCommand(options);
    })());
  memory.command("date-ref").requiredOption("--from <day>", "inclusive YYYY-MM-DD").requiredOption("--to <day>", "exclusive YYYY-MM-DD")
    .requiredOption("--time-zone <zone>", "IANA time zone").option("--label <text>", "display label").option("--json", "print JSON")
    .action((options: { from: string; to: string; timeZone: string; label?: string; json?: boolean }) => wrap(async () => {
      const { temporalDateReferenceCommand } = await import("./commands/localCapabilities.js");
      await temporalDateReferenceCommand(options);
    })());
  memory.command("calendar").requiredOption("--from <day>", "inclusive YYYY-MM-DD").requiredOption("--to <day>", "exclusive YYYY-MM-DD")
    .requiredOption("--time-zone <zone>", "IANA time zone").option("--allow-calendar", "explicitly request macOS Calendar access")
    .option("--json", "print JSON")
    .action((options: { from: string; to: string; timeZone: string; allowCalendar?: boolean; json?: boolean }) => wrap(async () => {
      const { temporalCalendarCommand } = await import("./commands/localCapabilities.js");
      await temporalCalendarCommand(options);
    })());
  memory.command("index-facts").argument("<session-id>").option("--json", "print JSON").action((sessionId: string, options: { json?: boolean }) => wrap(async () => {
    const { temporalIndexFactsCommand } = await import("./commands/localCapabilities.js");
    await temporalIndexFactsCommand(workspaceRoot, sessionId, options);
  })());
  memory.command("clear").requiredOption("--yes", "confirm clear").option("--thread-id <id>", "clear active memories for one thread only").option("--json", "print JSON").action((options: { yes?: boolean; threadId?: string; json?: boolean }) => wrap(async () => {
    const { memoryClearCommand } = await import("./commands/localCapabilities.js");
    await memoryClearCommand(workspaceRoot, options);
  })());
  const history = program.command("history").description("Search past conversation transcripts");
  history.command("day").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--json", "print JSON")
    .action((date: string, options: { json?: boolean }) => wrap(async () => {
      const { historyDayCommand } = await import("./commands/localCapabilities.js");
      await historyDayCommand(date, options);
    })());
  history.command("search").argument("<query...>", "full-text query over past user and assistant messages").option("--limit <n>", "maximum hits", parsePositiveInteger, 8)
    .option("--session <id>", "only search one conversation").option("--json", "print JSON").action((query: string[], options: { limit: number; session?: string; json?: boolean }) => wrap(async () => {
    const { historySearchCommand } = await import("./commands/localCapabilities.js");
    await historySearchCommand(query.join(" "), { limit: options.limit, sessionId: options.session, json: options.json });
  })());

  memory.command("sleep").option("--run", "run maintenance now").option("--preview", "preview without mutation").option("--runs", "recent maintenance runs").option("--cancel", "cancel active maintenance").option("--yes", "confirm maintenance").option("--json", "print JSON").action((options: Parameters<typeof memorySleepCommand>[1]) => wrap(async () => {
    const { memorySleepCommand: run } = await import("./commands/localCapabilities.js");
    await run(workspaceRoot, options);
  })());

  const diary = program.command("diary").description("Show or refresh daily notes");
  diary.command("show").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--personal", "show the personal assistant diary").option("--json", "print JSON").action((date: string, options: { json?: boolean; personal?: boolean }) => wrap(async () => {
    const { diaryShowCommand } = await import("./commands/localCapabilities.js");
    await diaryShowCommand(workspaceRoot, date, options);
  })());
  diary.command("refresh").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--force", "refresh even when markers exist").option("--json", "print JSON").action((date: string, options: { force?: boolean; json?: boolean }) => wrap(async () => {
    const { diaryRefreshCommand } = await import("./commands/localCapabilities.js");
    await diaryRefreshCommand(workspaceRoot, date, options);
  })());

  const reflection = program.command("reflection").description("Run or inspect daily self-reflection");
  reflection.command("status").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--json", "print JSON").action((date: string, options: { json?: boolean }) => wrap(async () => {
    const { reflectionStatusCommand } = await import("./commands/localCapabilities.js");
    await reflectionStatusCommand(workspaceRoot, date, options);
  })());
  reflection.command("run").argument("[date]", "today, yesterday, or YYYY-MM-DD", "today").option("--force", "rewrite an existing diary").option("--json", "print JSON").action((date: string, options: { force?: boolean; json?: boolean }) => wrap(async () => {
    const { reflectionRunCommand } = await import("./commands/localCapabilities.js");
    await reflectionRunCommand(workspaceRoot, date, options);
  })());

  const heartbeat = program.command("heartbeat").description("Inspect or trigger Heartbeat");
  heartbeat.command("status").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { heartbeatStatusCommand } = await import("./commands/localCapabilities.js");
    await heartbeatStatusCommand(workspaceRoot, options);
  })());
  heartbeat.command("run").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { heartbeatRunCommand } = await import("./commands/localCapabilities.js");
    await heartbeatRunCommand(workspaceRoot, options);
  })());
  heartbeat.command("show").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { heartbeatShowCommand } = await import("./commands/localCapabilities.js");
    await heartbeatShowCommand(workspaceRoot, options);
  })());

  const todo = program.command("todo").description("Manage the current session Todo list");
  program.command("widget").description("Render a self-contained interactive HTML/SVG widget")
    .requiredOption("--html <file>", "HTML fragment file")
    .requiredOption("--title <text>", "accessible widget title")
    .option("--description <text>", "widget description")
    .option("--out <file>", "save a standalone HTML document")
    .option("--json", "print the widget and document as JSON")
    .action((options: Parameters<typeof widgetRenderCommand>[0]) => wrap(async () => {
      const { widgetRenderCommand: run } = await import("./commands/widget.js");
      await run(options);
    })());
  todo.command("show").option("--session <id>", "session id; defaults to latest").option("--json", "print JSON").action((options: { session?: string; json?: boolean }) => wrap(async () => {
    const { todoShowCommand } = await import("./commands/localCapabilities.js");
    await todoShowCommand(workspaceRoot, options.session, options);
  })());
  todo.command("replace").requiredOption("--todos <json>", "complete Todo list JSON").option("--session <id>", "session id; defaults to latest").option("--json", "print JSON").action((options: { todos: string; session?: string; json?: boolean }) => wrap(async () => {
    const { todoReplaceCommand } = await import("./commands/localCapabilities.js");
    await todoReplaceCommand(workspaceRoot, options.session, options.todos, options);
  })());
  todo.command("clear").requiredOption("--yes", "confirm clear").option("--session <id>", "session id; defaults to latest").option("--json", "print JSON").action((options: { yes?: boolean; session?: string; json?: boolean }) => wrap(async () => {
    const { todoClearCommand } = await import("./commands/localCapabilities.js");
    await todoClearCommand(workspaceRoot, options.session, options);
  })());

  const goal = program.command("goal").description("Manage session goals");
  goal.command("show").option("--session <id>", "session id").option("--json", "print JSON").action((options: { session: string; json?: boolean }) => wrap(async () => {
    const { sessionGoalActionCommand } = await import("./commands/runtimeManagement.js");
    await sessionGoalActionCommand(workspaceRoot, "show", options);
  })());
  goal.command("set").argument("<objective>", "complete goal objective").requiredOption("--session <id>", "session id").option("--token-budget <tokens>", "optional token budget", parsePositiveInteger).option("--json", "print JSON").action((objective: string, options: { session: string; tokenBudget?: number; json?: boolean }) => wrap(async () => {
    const { sessionGoalSetCommand } = await import("./commands/runtimeManagement.js");
    await sessionGoalSetCommand(workspaceRoot, objective, options);
  })());
  goal.command("clear").requiredOption("--session <id>", "session id").option("--json", "print JSON").action((options: { session: string; json?: boolean }) => wrap(async () => {
    const { sessionGoalActionCommand } = await import("./commands/runtimeManagement.js");
    await sessionGoalActionCommand(workspaceRoot, "clear", options);
  })());
  for (const action of ["pause", "resume"] as const) {
    goal.command(action).requiredOption("--session <id>", "session id").option("--json", "print JSON").action((options: { session: string; json?: boolean }) => wrap(async () => {
      const { sessionGoalActionCommand } = await import("./commands/runtimeManagement.js");
      await sessionGoalActionCommand(workspaceRoot, action, options);
    })());
  }

  const graph = program.command("graph").description("Manage durable Agent Graphs");
  graph.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { graphListCommand } = await import("./commands/runtimeManagement.js");
    await graphListCommand(workspaceRoot, options);
  })());
  for (const [name, action] of [["pause", "pause"], ["resume", "resume"], ["cancel", "cancel"], ["inspect", "inspect"]] as const) {
    graph.command(name).argument("<graphId>", "graph id").option("--json", "print JSON").action((graphId: string, options: { json?: boolean }) => wrap(async () => {
      const { graphActionCommand } = await import("./commands/runtimeManagement.js");
      await graphActionCommand(workspaceRoot, action, graphId, options);
    })());
  }
  graph.command("events").argument("<graphId>", "graph id")
    .option("--cursor <cursor>", "continue from the previous page's nextCursor", parseTaskCursor)
    .option("--limit <count>", "maximum events (1-1000, default 100)", parseGraphEventLimit).option("--json", "print JSON")
    .action((graphId: string, options: { cursor?: number; limit?: number; json?: boolean }) => wrap(async () => {
      const { graphActionCommand } = await import("./commands/runtimeManagement.js");
      await graphActionCommand(workspaceRoot, "events", graphId, options);
    })());

  program
    .command("sessions")
    .description("List recorded sessions")
    .option("--limit <count>", "maximum sessions in one page", parsePositiveInteger)
    .option("--cursor <cursor>", "continue from a previous page")
    .option("--parent <session-id>", "only list direct children of a session")
    .option("--json", "print the page as JSON")
    .action((options: SessionsCommandOptions) => wrap(async () => {
      const { sessionsCommand } = await import("./commands/sessions.js");
      await sessionsCommand(workspaceRoot, options);
    })());

  const session = program.command("session").description("Manage sessions, usage and context");
  session
    .command("list")
    .description("List recorded sessions")
    .option("--limit <count>", "maximum sessions in one page", parsePositiveInteger)
    .option("--cursor <cursor>", "continue from a previous page")
    .option("--parent <session-id>", "only list direct children of a session")
    .option("--json", "print the page as JSON")
    .action((options: SessionsCommandOptions) => wrap(async () => {
      const { sessionsCommand } = await import("./commands/sessions.js");
      await sessionsCommand(workspaceRoot, options);
    })());
  session
    .command("export")
    .description("Export a session to a Biny bundle (.json) or Claude Code (.jsonl) file")
    .argument("<session>", "session id or .jsonl path")
    .addOption(new Option("--format <format>", "biny (default) or claude").choices(["biny", "claude"]).default("biny"))
    .option("-o, --out <path>", "output file path; defaults to ./<sessionId>.<ext>")
    .option("--json", "print the result as JSON")
    .action((sessionRef: string, options: { format: "biny" | "claude"; out?: string; json?: boolean }) => {
      return wrap(async () => {
        const { sessionExportCommand } = await import("./commands/sessionTransfer.js");
        await sessionExportCommand(workspaceRoot, sessionRef, { format: options.format, out: options.out, json: options.json });
      })();
    });
  session
    .command("import")
    .description("Import a Biny, Claude Code, Codex, or ChatGPT session file as a new session")
    .argument("<file>", "path to the session file to import")
    .addOption(new Option("--format <format>", "source format (auto-detected by default)").choices(["biny", "claude", "codex", "chatgpt"]))
    .option("--conversation <id>", "conversation to select from a ChatGPT export")
    .option("--json", "print the result as JSON")
    .action((file: string, options: { format?: SessionTransferFormat; conversation?: string; json?: boolean }) => {
      return wrap(async () => {
        const { sessionImportCommand } = await import("./commands/sessionTransfer.js");
        await sessionImportCommand(workspaceRoot, file, { format: options.format, conversationId: options.conversation, json: options.json });
      })();
    });

  const activity = program.command("activity").description("Inspect local Activity Recorder data");
  activity.command("retry-failed").description("Requeue failed analyses for the Desktop background analyzer").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { activityRetryFailedCommand } = await import("./commands/activity.js");
    await activityRetryFailedCommand(workspaceRoot, options);
  })());
  activity.command("analyze").argument("<session-id>", "activity session to analyze again").option("--json", "print JSON").action((sessionId: string, options: { json?: boolean }) => wrap(async () => {
    const { activityAnalyzeCommand } = await import("./commands/activity.js");
    await activityAnalyzeCommand(workspaceRoot, sessionId, options);
  })());
  activity.command("status").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { activityStatusCommand } = await import("./commands/activity.js");
    await activityStatusCommand(workspaceRoot, options);
  })());
  for (const [name, enabled] of [["start", true], ["stop", false]] as const) {
    activity.command(name).description(enabled ? "Enable recording via the shared config" : "Pause recording via the shared config").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
      const { activityRecordingCommand } = await import("./commands/activity.js");
      await activityRecordingCommand(workspaceRoot, enabled, options);
    })());
  }
  activity.command("show").argument("<session-id>", "activity session to inspect").option("--json", "print JSON").action((sessionId: string, options: { json?: boolean }) => wrap(async () => {
    const { activityShowCommand } = await import("./commands/activity.js");
    await activityShowCommand(workspaceRoot, sessionId, options);
  })());
  const activityConfig = activity.command("config").description("Print the recorder config");
  activityConfig.option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    const { activityConfigCommand } = await import("./commands/activity.js");
    await activityConfigCommand(workspaceRoot, options);
  })());
  activityConfig
    .command("set")
    .argument("<key>", "ActivitySettings key, e.g. jpegQuality")
    .argument("<value>", "JSON value or raw string")
    .option("--json", "print JSON")
    .action((key: string, value: string, _options: { json?: boolean }, command: Command) => wrap(async () => {
      const { activityConfigSetCommand } = await import("./commands/activity.js");
      await activityConfigSetCommand(workspaceRoot, key, value, command.optsWithGlobals<{ json?: boolean }>());
    })());
  const activitySearch = activity
    .command("search")
    .argument("<query...>", "keyword query")
    .option("--limit <count>", "maximum results", parsePositiveInteger)
    .option("--json", "print JSON")
    .action((query: string[], options: { limit?: number; json?: boolean }) => wrap(async () => {
      const { activitySearchCommand } = await import("./commands/activity.js");
      await activitySearchCommand(workspaceRoot, query.join(" "), options);
    })());
  activitySearch
    .command("semantic")
    .argument("<query...>", "semantic query")
    .option("--limit <count>", "maximum results", parsePositiveInteger)
    .option("--json", "print JSON")
    .action((query: string[], options: { limit?: number; json?: boolean }) => wrap(async () => {
      const { activitySearchCommand } = await import("./commands/activity.js");
      await activitySearchCommand(workspaceRoot, query.join(" "), { ...options, semantic: true });
    })());
  activity
    .command("sessions")
    .argument("[limit]", "maximum sessions", parsePositiveInteger)
    .option("--since <timestamp>", "ISO lower bound")
    .option("--json", "print JSON")
    .action((limit: number | undefined, options: { since?: string; json?: boolean }) => wrap(async () => {
      const { activitySessionsCommand } = await import("./commands/activity.js");
      await activitySessionsCommand(workspaceRoot, { ...options, limit });
    })());
  activity
    .command("digest")
    .option("--lookback <minutes>", "minutes to include", parsePositiveInteger)
    .option("--max-analyzed <count>", "maximum analyzed sessions", parsePositiveInteger)
    .option("--json", "print JSON")
    .action((options: { lookback?: number; maxAnalyzed?: number; json?: boolean }) => wrap(async () => {
      const { activityDigestCommand } = await import("./commands/activity.js");
      await activityDigestCommand(workspaceRoot, { lookbackMin: options.lookback, maxAnalyzed: options.maxAnalyzed, json: options.json });
    })());
  activity
    .command("report")
    .argument("[date]", "today, yesterday, or YYYY-MM-DD", "today")
    .option("--force", "regenerate the report from stored analysis without using the cached report")
    .option("--skeleton", "render stored analysis without requesting the model")
    .option("--json", "print JSON")
    .action((date: string, options: { force?: boolean; skeleton?: boolean; json?: boolean }) => wrap(async () => {
      const { activityReportCommand } = await import("./commands/activity.js");
      await activityReportCommand(workspaceRoot, date, options);
    })());
  activity
    .command("summary")
    .argument("<kind>", "daily or weekly")
    .argument("[date]", "YYYY-MM-DD; weekly 使用七天范围的结束日", localDateKey())
    .option("--narrative", "generate model narrative")
    .option("--json", "print JSON")
    .action((kind: string, date: string, options: { narrative?: boolean; json?: boolean }) => wrap(async () => {
      if (kind !== "daily" && kind !== "weekly") throw new Error("summary kind 只支持 daily 或 weekly。");
      const { activitySummaryCommand } = await import("./commands/activity.js");
      await activitySummaryCommand(workspaceRoot, kind, date, options);
    })());

  const emotion = program.command("emotion").description("Read and update local emotion snapshots");
  emotion.action(wrap(async () => {
    const { emotionStatusCommand } = await import("./commands/emotion.js");
    await emotionStatusCommand();
  }));
  emotion.command("status").description("Show current emotion state").action(wrap(async () => {
    const { emotionStatusCommand } = await import("./commands/emotion.js");
    await emotionStatusCommand();
  }));
  emotion
    .command("set-base")
    .argument("<mood>", "base mood")
    .argument("<energy>", "energy from 0 to 10")
    .argument("<valence>", "valence from 0 to 10")
    .argument("[description...]", "reason")
    .action((mood: string, energy: string, valence: string, description: string[]) => wrap(async () => {
      const { emotionSetBaseCommand } = await import("./commands/emotion.js");
      await emotionSetBaseCommand(mood, energy, valence, description);
    })());
  emotion
    .command("set-context")
    .argument("<sessionId>", "session or chat id")
    .argument("<mood>", "context mood")
    .argument("<valence>", "valence from 0 to 10")
    .argument("[trigger...]", "reason")
    .action((sessionId: string, mood: string, valence: string, trigger: string[]) => wrap(async () => {
      const { emotionSetContextCommand } = await import("./commands/emotion.js");
      await emotionSetContextCommand(sessionId, mood, valence, trigger);
    })());
  emotion
    .command("get")
    .argument("[sessionId]", "session or chat id")
    .action((sessionId?: string) => wrap(async () => {
      const { emotionGetCommand } = await import("./commands/emotion.js");
      await emotionGetCommand(sessionId);
    })());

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
      const { runCommand } = await import("./commands/run.js");
      await runCommand(workspaceRoot, joined, options);
    })());

  const evals = program.command("eval").description("Run and compare agent evaluations");
  evals
    .command("run")
    .description("Run the built-in eval suite and write a report")
    .option("--label <label>", "label for this run, used in the report and comparisons")
    .option("--out <path>", "where to write the JSON report")
    .option("--task <id...>", "only run these task ids")
    .action((options: { label?: string; out?: string; task?: string[] }) => wrap(async () => {
      const { evalRunCommand } = await import("./commands/evals.js");
      await evalRunCommand(workspaceRoot, {
        ...(options.label === undefined ? {} : { label: options.label }),
        ...(options.out === undefined ? {} : { out: options.out }),
        ...(options.task === undefined ? {} : { tasks: options.task })
      });
    })());
  evals
    .command("compare")
    .description("Compare two eval reports")
    .argument("<baseline>", "baseline report path")
    .argument("<candidate>", "candidate report path")
    .action((baseline: string, candidate: string) => wrap(async () => {
      const { evalCompareCommand } = await import("./commands/evals.js");
      await evalCompareCommand(baseline, candidate);
    })());

  program
    .command("resume")
    .description("Resume an existing session in the TUI")
    .argument("[session]", "session id or .jsonl path; omit to choose from the session picker")
    .action((sessionRef: string | undefined) => wrap(async () => {
      const { resumeCommand } = await import("./commands/resume.js");
      await resumeCommand(workspaceRoot, cliVersion, sessionRef, program.opts<{ theme?: string }>().theme);
    })());

  try {
    // 仅根选项启动 TUI；存在命令名时按命中的顶层子命令加载对应注册模块，避免无关命令拖慢启动。
    const rootArguments = program.parseOptions(userArgs);
    const requestedCommand = rootArguments.operands[0];
    const wantsRootHelp = requestedCommand === undefined && rootArguments.unknown.some((arg) => arg === "-h" || arg === "--help");
    if (requestedCommand === undefined && rootArguments.unknown.length === 0) {
      program.action(wrap(async () => {
        const { tuiCommand } = await import("./commands/tui.js");
        await tuiCommand(workspaceRoot, cliVersion, undefined, "new", program.opts<{ theme?: string }>().theme);
      }));
    } else {
      await registerExternalCommands(program, goal, session, wantsRootHelp ? undefined : requestedCommand);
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
}

async function registerExternalCommands(
  program: Command,
  goal: Command,
  session: Command,
  requestedCommand: string | undefined
): Promise<void> {
  if (requestedCommand !== undefined && inlineCommandNames.has(requestedCommand)) return;
  const loaders = {
    soul: async () => (await import("./commands/soul.js")).registerSoulCommands(program),
    persona: async () => (await import("./commands/persona.js")).registerPersonaCommands(program, workspaceRoot),
    fatigue: async () => (await import("./commands/fatigue.js")).registerFatigueCommands(program),
    userInput: async () => (await import("./commands/userInput.js")).registerUserInputCommands(program, wrap),
    skills: async () => (await import("./commands/skills.js")).registerSkillCommands(program, workspaceRoot),
    computer: async () => (await import("./commands/computer.js")).registerComputerCommands(program),
    cu: async () => (await import("./commands/cu.js")).registerCuCommands(program),
    browser: async () => (await import("./commands/browser.js")).registerBrowserCommands(program),
    iab: async () => (await import("./commands/iab.js")).registerInAppBrowserCommands(program),
    remote: async () => (await import("./commands/remote.js")).registerRemoteCommands(program, workspaceRoot, wrap),
    remoteHosts: async () => (await import("./commands/remoteHosts.js")).registerRemoteHostCommands(program, wrap),
    sessionManagement: async () => (await import("./commands/sessionManagement.js")).registerSessionManagementCommands(program, goal, workspaceRoot, wrap),
    applicationImports: async () => (await import("./commands/applicationImports.js")).registerApplicationImportCommands(program, workspaceRoot),
    configuration: async () => (await import("./commands/configuration.js")).registerConfigurationCommands(program, wrap),
    documents: async () => (await import("./commands/documents.js")).registerDocumentCommands(program, workspaceRoot, wrap),
    desktop: async () => (await import("./commands/desktop.js")).registerDesktopCommands(program, session, workspaceRoot, wrap),
    sessionInspection: async () => (await import("./commands/sessionInspection.js")).registerSessionInspectionCommands(program, session, workspaceRoot, wrap),
    sessionReading: async () => (await import("./commands/sessionReading.js")).registerSessionReadingCommands(program, session, workspaceRoot, wrap)
  } as const;
  type LoaderKey = keyof typeof loaders;
  const byCommand: Record<string, readonly LoaderKey[]> = {
    soul: ["soul"],
    selfie: ["persona"],
    travel: ["persona"],
    sleep: ["fatigue"],
    wake: ["fatigue"],
    rest: ["fatigue"],
    fatigue: ["fatigue"],
    input: ["userInput"],
    skill: ["skills"],
    computer: ["computer"],
    cu: ["cu"],
    browser: ["browser"],
    iab: ["iab"],
    remote: ["remote"],
    "remote-host": ["remoteHosts"],
    plan: ["sessionManagement"],
    goal: ["sessionManagement"],
    imports: ["applicationImports"],
    config: ["configuration"],
    provider: ["configuration"],
    model: ["configuration"],
    user: ["documents"],
    agent: ["documents"],
    capture: ["desktop"],
    project: ["desktop"],
    preview: ["desktop"],
    terminal: ["desktop"],
    tool: ["sessionInspection"],
    usage: ["sessionReading"],
    session: ["desktop", "sessionInspection", "sessionReading"]
  };
  const selected = requestedCommand !== undefined ? byCommand[requestedCommand] : undefined;
  const keys: readonly LoaderKey[] = selected ?? (Object.keys(loaders) as LoaderKey[]);
  await Promise.all(keys.map((key) => loaders[key]()));
}

function wrap(fn: () => Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await fn();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      const code = error && typeof error === "object" && "exitCode" in error && typeof (error as { exitCode?: unknown }).exitCode === "number"
        ? (error as { exitCode: number }).exitCode : 1;
      process.exitCode = code;
    }
  };
}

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
