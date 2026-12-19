import os from "node:os";
import path from "node:path";
import { Option, type Command } from "commander";

export async function requestDesktopCommand(action: string, input: Record<string, unknown> = {}): Promise<unknown> {
  const [{ computerDesktopConnection }, { requestBrowser }] = await Promise.all([
    import("../../computer/desktopActivity.js"),
    import("../../tools/browser.js")
  ]);
  const connection = await computerDesktopConnection();
  if (!connection) throw new Error("Start Biny Desktop before using this command.");
  return await requestBrowser(connection, "desktop_command", { action, ...input });
}

export function registerDesktopCommands(program: Command, session: Command, workspaceRoot: string, wrap: (action: () => Promise<void>) => () => Promise<void>): void {
  program.command("capture").description("Capture the current Biny window to a PNG")
    .option("--scope <scope>", "window or content", "window")
    .option("--no-privacy", "include project and session titles")
    .option("--rect <x,y,width,height>", "capture a rectangle in viewport coordinates")
    .option("-o, --out <path>", "save PNG to this new file")
    .option("--json", "print capture metadata as JSON")
    .action((options: { scope: string; privacy: boolean; rect?: string; out?: string; json?: boolean }) => wrap(async () => {
      const values = options.rect?.split(",").map(Number);
      if (values && (values.length !== 4 || values.some(value => !Number.isFinite(value)))) throw new Error("rect must be x,y,width,height");
      const outputPath = path.resolve(options.out ?? path.join(os.tmpdir(), `biny-capture-${Date.now()}.png`));
      const result = await requestDesktopCommand("capture", { outputPath, options: { scope: options.scope, privacy: options.privacy, rect: values ? { x: values[0], y: values[1], width: values[2], height: values[3] } : undefined } }) as { path: string; width: number; height: number };
      console.log(options.json ? JSON.stringify(result) : result.path);
    })());
  const project = program.command("project").description("Manage projects registered in Desktop, and hand work to their sessions from the main conversation");
  project.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
    // Desktop 没开时读它上次写下的清单，项目会话不依赖 Desktop。
    const projects = await requestDesktopCommand("project.list").catch(async (error: unknown) => {
      const { readProjectRegistry } = await import("../../runtime/projectRegistry.js");
      const known = await readProjectRegistry();
      if (!known.length) throw error;
      return { projects: known };
    });
    console.log(JSON.stringify(projects, null, options.json ? undefined : 2));
  })());
  project.command("show").argument("<id>").option("--json", "print JSON").action((projectId: string, options: { json?: boolean }) => wrap(async () => {
    console.log(JSON.stringify(await requestDesktopCommand("project.show", { projectId }), null, options.json ? undefined : 2));
  })());
  for (const action of ["add", "create"] as const) {
    project.command(action).argument("<path>", action === "add" ? "existing directory" : "new directory")
      .option("--json", "print JSON").action((directory: string, options: { json?: boolean }) => wrap(async () => {
        console.log(JSON.stringify(await requestDesktopCommand(`project.${action}`, { path: path.resolve(directory) }), null, options.json ? undefined : 2));
      })());
  }
  project.command("rename").argument("<id>").argument("<name>").option("--json", "print JSON")
    .action((projectId: string, name: string, options: { json?: boolean }) => wrap(async () => {
      console.log(JSON.stringify(await requestDesktopCommand("project.rename", { projectId, name }), null, options.json ? undefined : 2));
    })());
  project.command("remove").argument("<id>", "remove the registration; keep project files")
    .option("--json", "print JSON").action((projectId: string, options: { json?: boolean }) => wrap(async () => {
      console.log(JSON.stringify(await requestDesktopCommand("project.remove", { projectId }), null, options.json ? undefined : 2));
    })());
  registerProjectTaskCommands(project, workspaceRoot, wrap);

  session.command("rename").argument("<id>").argument("<title>").option("--project <id>", "registered project; defaults to the current directory")
    .option("--revision <revision>", "observed session metadata revision").option("--json", "print JSON")
    .action((sessionId: string, title: string, options: { project?: string; revision?: string; json?: boolean }) => wrap(async () => {
      console.log(JSON.stringify(await requestDesktopCommand("session.rename", { workspaceRoot, projectId: options.project, sessionId, title, revision: options.revision }), null, options.json ? undefined : 2));
    })());
  session.command("delete").argument("<id>").option("--project <id>", "registered project; defaults to the current directory")
    .option("--json", "print JSON").action((sessionId: string, options: { project?: string; json?: boolean }) => wrap(async () => {
      const result = await requestDesktopCommand("session.delete", { workspaceRoot, projectId: options.project, sessionId });
      console.log(JSON.stringify(result, null, options.json ? undefined : 2));
    })());
  for (const action of ["pin", "unpin", "archive", "unarchive", "duplicate"] as const) {
    const command = session.command(action).argument("<id>").option("--project <id>", "registered project; defaults to the current directory");
    if (action !== "duplicate") command.option("--revision <revision>", "observed metadata revision");
    command.option("--json", "print JSON")
      .action((sessionId: string, options: { project?: string; revision?: string; json?: boolean }) => wrap(async () => {
        console.log(JSON.stringify(await requestDesktopCommand(`session.${action}`, { workspaceRoot, projectId: options.project, sessionId, revision: options.revision }), null, options.json ? undefined : 2));
      })());
  }

  const preview = program.command("preview").description("Manage the current project's Desktop preview");
  for (const action of ["detect", "status", "start", "stop"] as const) {
    const command = preview.command(action).option("--project <id>", "registered project; defaults to the current directory").option("--json", "print JSON");
    if (action === "start") command.option("--entry <file>", "HTML entry reported by preview detect");
    command.action((options: { project?: string; entry?: string; json?: boolean }) => wrap(async () => {
      console.log(JSON.stringify(await requestDesktopCommand(`preview.${action}`, { workspaceRoot, projectId: options.project, entry: options.entry }), null, options.json ? undefined : 2));
    })());
  }

  const terminal = program.command("terminal").description("Use Desktop's persistent project terminals");
  for (const action of ["list", "create"] as const) {
    const command = terminal.command(action).option("--project <id>", "registered project; defaults to the current directory").option("--json", "print JSON");
    if (action === "create") command.option("--name <name>", "terminal slot name", "default");
    command.action((options: { project?: string; name?: string; json?: boolean }) => wrap(async () => {
      console.log(JSON.stringify(await requestDesktopCommand(`terminal.${action}`, { workspaceRoot, projectId: options.project, name: options.name }), null, options.json ? undefined : 2));
    })());
  }
  for (const action of ["read", "close"] as const) {
    terminal.command(action).argument("<id>").option("--project <id>", "registered project; defaults to the current directory").option("--json", "print JSON")
      .action((terminalId: string, options: { project?: string; json?: boolean }) => wrap(async () => {
        console.log(JSON.stringify(await requestDesktopCommand(`terminal.${action}`, { workspaceRoot, projectId: options.project, terminalId }), null, options.json ? undefined : 2));
      })());
  }
  terminal.command("write").argument("<id>").argument("<text>", "exact input, including any newline")
    .option("--project <id>", "registered project; defaults to the current directory").option("--json", "print JSON")
    .action((terminalId: string, text: string, options: { project?: string; json?: boolean }) => wrap(async () => {
      console.log(JSON.stringify(await requestDesktopCommand("terminal.write", { workspaceRoot, projectId: options.project, terminalId, text }), null, options.json ? undefined : 2));
    })());
}

/** 主对话把项目里的事交给那个项目的会话；由主对话所在的 Runtime Host 处理，不需要 Desktop。 */
function registerProjectTaskCommands(project: Command, workspaceRoot: string, wrap: (action: () => Promise<void>) => () => Promise<void>): void {
  const run = (action: "sessions" | "start" | "send" | "stop" | "status", input: Record<string, unknown>, options: { json?: boolean }): Promise<void> => wrap(async () => {
    const { projectTaskCommand } = await import("./runtimeManagement.js");
    await projectTaskCommand(workspaceRoot, action, input, options);
  })();
  project.command("sessions").description("Recent sessions of a project: what each was about and whether it is running").argument("<project>", "project name, id or path")
    .option("--query <words>", "put sessions mentioning these words first").option("--limit <count>", "how many sessions", Number).option("--json", "print JSON")
    .action(async (name: string, options: { query?: string; limit?: number; json?: boolean }) => await run("sessions", { project: name, query: options.query, limit: options.limit }, options));
  project.command("start").description("From the personal assistant's main conversation: open a session in a project and start a task there").argument("<project>", "project name, id or path").argument("<title>", "short title in the user's language")
    .requiredOption("--task <text>", "what to do, the specifics and what done looks like")
    .addOption(new Option("--worktree", "work in an isolated checkout").conflicts("shared")).option("--shared", "start even though other work is using the project's folder").option("--json", "print JSON")
    .action(async (name: string, title: string, options: { task: string; worktree?: boolean; shared?: boolean; json?: boolean }) =>
      await run("start", { project: name, title, task: options.task, workspace: options.worktree ? "worktree" : options.shared ? "shared" : undefined }, options));
  project.command("send").description("From the main conversation: continue a project session, finished or running, with its context").argument("<sessionId>", "session id").argument("<message...>", "what to pass on")
    .option("--queue", "wait for the current turn instead of joining it").option("--shared", "go ahead even though other work is using the project's folder").option("--json", "print JSON")
    .action(async (sessionId: string, message: string[], options: { queue?: boolean; shared?: boolean; json?: boolean }) =>
      await run("send", { sessionId, message: message.join(" "), queue: options.queue, workspace: options.shared ? "shared" : undefined }, options));
  project.command("status").description("How handed-over tasks are going; with a session id, its full result").argument("[sessionId]", "session id").option("--json", "print JSON")
    .action(async (sessionId: string | undefined, options: { json?: boolean }) => await run("status", { sessionId }, options));
  project.command("stop").description("From the main conversation: stop what a project session is doing").argument("<sessionId>", "session id").option("--json", "print JSON")
    .action(async (sessionId: string, options: { json?: boolean }) => await run("stop", { sessionId }, options));
}
