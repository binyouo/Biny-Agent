import { Cron, CronDate, CronPattern } from "croner";

const maximumCronAdvancements = 100_000;

export function nextCron(expression: string, after: Date, timezone?: string): Date {
  const next = nextCronOccurrence(expression, after, timezone);
  if (next === undefined) throw new Error("Cron expression has no upcoming occurrence.");
  return next;
}

export function nextCronOccurrence(expression: string, after: Date, timezone?: string): Date | undefined {
  const cron = new Cron(expression, { timezone, paused: true });
  if (cron.getOnce() !== null) throw new Error("Cron expression must not be a one-shot timestamp.");
  const reference = new Date(after);
  let cursor = reference;
  for (let attempt = 0; attempt < maximumCronAdvancements; attempt += 1) {
    const next = cron.nextRun(cursor);
    if (next === null) {
      const pattern = new CronPattern(expression, timezone);
      const firstYear = pattern.year.findIndex((enabled, year) => year >= 1 && enabled === 1);
      if (pattern.starYear || firstYear < 1) throw new Error("Cron expression has no upcoming occurrence.");
      const start = new CronDate(`${String(firstYear).padStart(4, "0")}-01-01T00:00:00`, timezone).getDate();
      if (!cron.match(start) && cron.nextRun(new Date(start.getTime() - 1_000)) === null) {
        throw new Error("Cron expression has no valid occurrence.");
      }
      return undefined;
    }
    if (next.getTime() > reference.getTime()) return next;
    cursor = next;
  }
  throw new Error("Cron expression did not advance to a future occurrence.");
}
