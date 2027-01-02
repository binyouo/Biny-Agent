import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopAutomationItems } from "../src/desktop/electron/main/automationOverview.js";

test("overview rows skip unreadable records and carry the newest runs first", () => {
  const fires = Array.from({ length: 22 }, (_, index) => ({ fireId: `f${index}`, automationId: "daily", scheduledAt: new Date(Date.UTC(2026, 11, 1, index)).toISOString(), status: "completed" }));
  const rows = desktopAutomationItems({ id: "p1", name: "Biny" }, [
    { automationId: "daily", name: "日报", triggerType: "cron", schedule: { cron: "0 9 * * *", timezone: "UTC" }, executionTemplate: { prompt: "写日报", sessionId: "s1" }, status: "active", nextFireAt: "2026-12-05T09:00:00.000Z", revision: 3 },
    { automationId: "broken", name: 42 }
  ], [...fires, { fireId: "other", automationId: "elsewhere", scheduledAt: "2026-12-04T00:00:00.000Z", status: "failed" }, { bad: true }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.sessionId, "s1");
  assert.equal(rows[0]!.runs.length, 20);
  assert.equal(rows[0]!.runs[0]!.fireId, "f21");
  assert.equal(rows[0]!.runs.at(-1)!.fireId, "f2");
});
