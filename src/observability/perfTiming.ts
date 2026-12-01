import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { workspaceAgentDir } from "../config/paths.js";

let ensuredDir: string | undefined;

export function perfTimingEnabled(): boolean {
  const value = process.env.BINY_PERF_TIMING;
  return value !== undefined && value !== "" && value !== "0";
}

export function perfNow(): number {
  return performance.now();
}

export function recordPerfPhase(
  phase: string,
  startedAtMs: number,
  detail?: Record<string, string | number | boolean | undefined>,
  workspaceRoot?: string
): void {
  if (!perfTimingEnabled()) return;
  if (!workspaceRoot) return;
  try {
    const dir = workspaceAgentDir(workspaceRoot);
    if (ensuredDir !== dir) {
      mkdirSync(dir, { recursive: true });
      ensuredDir = dir;
    }
    const line = JSON.stringify({
      t: new Date().toISOString(),
      phase,
      ms: Math.round((performance.now() - startedAtMs) * 10) / 10,
      ...detail
    });
    appendFileSync(path.join(dir, "perf.jsonl"), `${line}\n`);
  } catch {}
}
