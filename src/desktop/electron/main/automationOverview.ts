/**
 * 把 Host 或本地库返回的定时任务与触发记录整理成设置页的展示行。
 * 输入来自 Host 协议或只读数据库，在这里按字段校验；无法识别的记录整条跳过，不让一条坏数据挡住整页。
 */
import { z } from "zod";
import type { DesktopAutomationItem } from "../../protocol.js";

const automationSchema = z.object({
  automationId: z.string(),
  name: z.string(),
  triggerType: z.enum(["heartbeat", "cron", "interval", "once"]),
  schedule: z.object({ cron: z.string().optional(), timezone: z.string().optional(), intervalMs: z.number().optional(), at: z.string().optional(), jitterMs: z.number().optional() }),
  executionTemplate: z.object({ prompt: z.string(), sessionId: z.string().optional() }).passthrough(),
  status: z.enum(["active", "paused", "completed", "failed", "expired"]),
  nextFireAt: z.string().optional(),
  lastFireAt: z.string().optional(),
  fireCount: z.number().optional(),
  maxFires: z.number().optional(),
  expiresAt: z.string().optional()
}).passthrough();

const fireSchema = z.object({
  fireId: z.string(),
  automationId: z.string(),
  scheduledAt: z.string(),
  status: z.string(),
  runId: z.string().optional(),
  error: z.string().optional()
}).passthrough();

/** 每个任务在设置页最多带回的触发记录条数。 */
const runsPerAutomation = 20;

export function desktopAutomationItems(project: { id: string; name: string }, automations: unknown, fires: unknown): DesktopAutomationItem[] {
  const parsedFires = (Array.isArray(fires) ? fires : []).flatMap((value) => {
    const parsed = fireSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  return (Array.isArray(automations) ? automations : []).flatMap((value): DesktopAutomationItem[] => {
    const parsed = automationSchema.safeParse(value);
    if (!parsed.success) return [];
    const automation = parsed.data;
    const runs = parsedFires
      .filter((fire) => fire.automationId === automation.automationId)
      .sort((a, b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt))
      .slice(0, runsPerAutomation)
      .map((fire) => ({ fireId: fire.fireId, status: fire.status, scheduledAt: fire.scheduledAt, runId: fire.runId, error: fire.error }));
    return [{
      projectId: project.id,
      projectName: project.name,
      automationId: automation.automationId,
      name: automation.name,
      triggerType: automation.triggerType,
      schedule: automation.schedule,
      prompt: automation.executionTemplate.prompt,
      sessionId: automation.executionTemplate.sessionId,
      status: automation.status,
      nextFireAt: automation.nextFireAt,
      lastFireAt: automation.lastFireAt,
      fireCount: automation.fireCount,
      maxFires: automation.maxFires,
      expiresAt: automation.expiresAt,
      runs
    }];
  });
}
