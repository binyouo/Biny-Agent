import type { Command } from "commander";
import type { SoulStorage } from "../../agent/context/soulStorage.js";
import { spawnProgramSync } from "../../utils/programs.js";

export function registerSoulCommands(program: Command): void {
  const command = program.command("soul").description("Show and evolve the persistent Soul");
  const execute = async (action: () => Promise<void>): Promise<void> => {
    try {
      await action();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  };
  const show = async (args: string[] = []): Promise<void> => {
    const [{ runSoulCommand }, { SoulStorage }] = await Promise.all([
      import("../../agent/context/soulCommands.js"),
      import("../../agent/context/soulStorage.js")
    ]);
    console.log(await runSoulCommand(new SoulStorage(), args));
  };

  command.action(() => execute(async () => await show()));
  command.command("show").description("Show the effective Soul").action(() => execute(async () => await show(["show"])));
  command.command("set").description("Replace the user Soul content")
    .argument("<content...>", "new Soul Markdown content")
    .action((content: string[]) => execute(async () => await show(["set", ...content])));
  command.command("append-trait").description("Append one evolved trait")
    .argument("<description...>", "trait description")
    .action((description: string[]) => execute(async () => await show(["append-trait", ...description])));
  command.command("reset").alias("delete").description("Remove the user override and use the fixed default persona")
    .action(() => execute(async () => await show(["reset"])));
  command.command("edit").description("Open SOUL.md in the configured editor")
    .action(() => execute(async () => {
      const { SoulStorage } = await import("../../agent/context/soulStorage.js");
      await editSoulCommand(new SoulStorage());
    }));
}

async function editSoulCommand(storage: Pick<SoulStorage, "ensureEditable">): Promise<void> {
  const snapshot = await storage.ensureEditable();
  const configuredEditor = process.env.VISUAL?.trim() || process.env.EDITOR?.trim();
  if (!configuredEditor && process.platform !== "darwin") {
    console.log("Soul file: " + snapshot.path);
    console.log("Set EDITOR or VISUAL to open it automatically.");
    return;
  }

  const editor = configuredEditor ? parseEditorCommand(configuredEditor) : ["open", "-e"];
  const command = editor[0]!;
  const args = [...editor.slice(1), snapshot.path];
  const result = spawnProgramSync(command, args, { stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== null && result.status !== 0) {
    throw new Error("Soul editor exited with status " + String(result.status) + ".");
  }
  console.log("Soul file: " + snapshot.path);
}

function parseEditorCommand(value: string): string[] {
  const args: string[] = [];
  let token = "";
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!;
    if (char === "\\" && quote !== "'") {
      const start = index;
      while (value[index + 1] === "\\") index++;
      const count = index - start + 1;
      started = true;
      if (value[index + 1] === '"') {
        token += "\\".repeat(Math.floor(count / 2));
        index++;
        if (count % 2 === 1) token += '"';
        else quote = quote === '"' ? undefined : '"';
      } else {
        token += "\\".repeat(count);
      }
    } else if (quote) {
      if (char === quote) quote = undefined;
      else token += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/u.test(char)) {
      if (started) args.push(token);
      token = "";
      started = false;
    } else {
      token += char;
      started = true;
    }
  }
  if (quote) throw new Error("EDITOR or VISUAL contains an unmatched quote.");
  if (started) args.push(token);
  if (!args[0]) throw new Error("EDITOR or VISUAL must specify a nonempty executable.");
  return args;
}
