import { updateConfig, type AgentConfigStore } from "../config/store.js";
import { activitySettingsSchema, type ActivitySettings } from "./settings.js";

export async function updateActivitySettings(
  store: AgentConfigStore,
  workspaceRoot: string | undefined,
  update: (current: ActivitySettings) => ActivitySettings
): Promise<ActivitySettings> {
  const saved = await updateConfig(store, workspaceRoot, (current) => ({
    ...current,
    activity: activitySettingsSchema.parse(update(structuredClone(current.activity)))
  }));
  return saved.activity;
}
