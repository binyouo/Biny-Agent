export interface EvalFixtureFile {
  path: string;
  content: string;
  protected?: boolean;
}

export interface EvalTask {
  id: string;
  prompt: string;
  fixture: EvalFixtureFile[];
  verify: string;
  maxSteps?: number;
}

export interface EvalAttemptMetrics {
  steps: number;
  totalTokens?: number;
  costUsd?: number;
  pricingKnown: boolean;
}

export interface EvalTaskResult {
  taskId: string;
  passed: boolean;
  failure?: string;
  durationMs: number;
  metrics: EvalAttemptMetrics;
}

export interface EvalReport {
  suite: string;
  label: string;
  startedAt: string;
  model: string;
  results: EvalTaskResult[];
  summary: EvalSummary;
}

export interface EvalSummary {
  tasks: number;
  passed: number;
  passRate: number;
  totalSteps: number;
  totalTokens?: number;
  totalCostUsd?: number;
  pricingKnown: boolean;
  totalDurationMs: number;
}

export interface EvalComparison {
  baseline: string;
  candidate: string;
  passRateDelta: number;
  stepsDelta: number;
  tokensDelta?: number;
  costUsdDelta?: number;
  newlyPassing: string[];
  newlyFailing: string[];
}
