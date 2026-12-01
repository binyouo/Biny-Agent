import type { AgentConfig } from "../config/schema.js";

export interface RunBudget {
  softStepLimit: number;
  hardStepLimit: number;
}

export function resolveRunBudget(agent: AgentConfig["agent"]): RunBudget {
  return {
    softStepLimit: Math.min(agent.softStepLimit, agent.hardStepLimit),
    hardStepLimit: agent.hardStepLimit
  };
}
