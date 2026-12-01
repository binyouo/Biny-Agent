import { decisionSchema, type BrowserDecision } from "../agent/browserDecision.js";
import { ToolAccesses } from "./access.js";
import { zodToolInput } from "./zodToolInput.js";
import type { Tool } from "./types.js";

export function createPresentChoicesTool(offer: (decision: BrowserDecision) => void): Tool<BrowserDecision, { presented: true }> {
  return {
    name: "PresentChoices", exposure: "model-only", capability: "interaction.choices", risk: "read",
    description: "Offer concrete alternatives for a user decision in the browser. Use stable option IDs, describe tradeoffs in detail, and optionally provide a static SVG preview. Finish the turn after presenting.",
    ...zodToolInput(decisionSchema),
    resolveExecution(decision) {
      return { accesses: ToolAccesses.none(), approvalRule: "PresentChoices", retrySafety: "safe",
        display: { kind: "generic", summary: decision.title },
        async execute() { offer(decision); return { presented: true }; }
      };
    }
  };
}
