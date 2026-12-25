import type { Command } from "commander";
import { FatigueService } from "../../agent/context/fatigue.js";

const actionMessages = {
  sleep: "💤 Biny is now sleeping and will be grumpy if disturbed.",
  wake: "☀️ Biny is awake now!",
  rest: "✨ Biny is fully rested!"
} as const;

export function registerFatigueCommands(program: Command): void {
  for (const action of ["sleep", "wake", "rest", "fatigue"] as const) {
    program.command(action).description(`Manage ${action} state`).option("--json", "print JSON")
      .action(async (options: { json?: boolean }) => {
        const service = new FatigueService();
        const status = action === "fatigue" ? await service.currentStatus() : await service.change(action);
        if (options.json) console.log(JSON.stringify(status));
        else if (action !== "fatigue") console.log(actionMessages[action]);
        else {
          const forced = status.manualSleep ? " (manual)" : status.manualWake && status.level === "awake" ? " (forced)" : "";
          console.log(`Fatigue: ${String(status.fatigue)}/100 (${status.level}${forced})`);
          console.log(`Messages processed: ${String(status.messageCount)}`);
        }
      });
  }
}
