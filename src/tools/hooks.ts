import type { HookConfig, HooksConfig } from "../config/schema.js";
import { runShellCommand, type ShellCompletionEvidence } from "./shell/runCommand.js";

export interface HookContext {
  tool: string;
  path: string;
}

export interface HookOutcome {
  command: string;
  exitCode: number;
  output: string;
}

const completionEvidence = new WeakMap<HookOutcome, ShellCompletionEvidence>();

export function readHookCompletionEvidence(outcome: HookOutcome): ShellCompletionEvidence {
  return completionEvidence.get(outcome) ?? "unconfirmed";
}

export class HookRunner {
  constructor(private readonly workspaceRoot: string, private readonly config: HooksConfig) {}

  hasHooks(event: "beforeTool" | "afterTool"): boolean {
    return this.config[event].length > 0;
  }

  async run(event: "beforeTool" | "afterTool", context: HookContext, signal?: AbortSignal): Promise<HookOutcome[]> {
    const matched = this.config[event].filter((hook) => matches(hook, context));
    const outcomes: HookOutcome[] = [];
    for (const hook of matched) {
      outcomes.push(await this.execute(hook, context, signal));
    }
    return outcomes;
  }

  private async execute(hook: HookConfig, context: HookContext, signal?: AbortSignal): Promise<HookOutcome> {
    try {
      let evidence: ShellCompletionEvidence = "unconfirmed";
      const result = await runShellCommand(this.workspaceRoot, hook.command, {
        timeoutMs: hook.timeoutMs,
        signal,
        onCompletionEvidence: (value) => { evidence = value; },
        env: { BINY_HOOK_TOOL: context.tool, BINY_HOOK_PATH: context.path }
      });
      const output = [result.stdout, result.stderr].filter((part) => part.trim()).join("\n").trim();
      const outcome: HookOutcome = {
        command: hook.command,
        exitCode: result.status === "timed_out" ? 124 : result.exitCode,
        output: output.slice(0, maxHookOutputCharacters)
      };
      completionEvidence.set(outcome, evidence);
      return outcome;
    } catch (error) {
      signal?.throwIfAborted();
      return { command: hook.command, exitCode: 1, output: error instanceof Error ? error.message : String(error) };
    }
  }
}

const maxHookOutputCharacters = 4_000;

function matches(hook: HookConfig, context: HookContext): boolean {
  if (hook.tools.length && !hook.tools.includes(context.tool)) return false;
  if (!hook.extensions.length) return true;
  const lowered = context.path.toLowerCase();
  return hook.extensions.some((extension) => lowered.endsWith(extension.toLowerCase()));
}
