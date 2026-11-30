import { createContext, useContext } from "react";
import type { ThinkingSelection } from "../../../../../llm/ModelManager.js";
import type { ModelProfile } from "../../../../../config/schema.js";
import type {
  DesktopChatParamsSettings,
  DesktopChatPersonalizationOverride,
  DesktopCompactionSettings,
  DesktopActivitySettingsInput,
  DesktopActivitySettingsPatch,
  DesktopFontPreference,
  DesktopIdentitySettings,
  DesktopMemorySettings,
  DesktopModelConfigurationInput,
  DesktopSettingsModelsInput,
  DesktopPermissionSettings,
  DesktopSettingsSaveResult,
  DesktopSettingsSnapshot,
  DesktopSettingsCredentialScope,
  DesktopSkillSettingsInput,
  DesktopStagedSettingsCredential,
  DesktopThemePreference,
  DesktopWebSearchSettingsInput,
  DesktopRedactionSettingsInput
} from "../../../../protocol.js";

export type SettingsSaveState = "clean" | "dirty" | "invalid" | "saving" | "rolling_back" | "recovery_required";

export interface SettingsModelDraft {
  upserts: DesktopModelConfigurationInput[];
  removeAliases: string[];
  defaultModel?: { alias: string; thinking: ThinkingSelection };
  oauthCredentialHandles: string[];
  modelProfiles: Record<string, Record<string, ModelProfile>>;
}

export interface DesktopSettingsDraft {
  themePreference: DesktopThemePreference;
  fontPreference: DesktopFontPreference;
  activity: DesktopActivitySettingsInput;
  identity: DesktopIdentitySettings;
  memory: DesktopMemorySettings;
  compaction: DesktopCompactionSettings;
  chatParams: DesktopChatParamsSettings;
  subagent: DesktopSettingsSnapshot["subagent"];
  permission: DesktopPermissionSettings;
  webSearch: DesktopWebSearchSettingsInput;
  redaction: DesktopRedactionSettingsInput;
  chat?: DesktopChatPersonalizationOverride;
  models: SettingsModelDraft;
  skills: DesktopSkillSettingsInput;
}

export interface SettingsDraftContextValue {
  snapshot?: DesktopSettingsSnapshot;
  draft?: DesktopSettingsDraft;
  appearanceDraft?: Pick<DesktopSettingsDraft, "themePreference" | "fontPreference">;
  activity?: DesktopActivitySettingsInput;
  loadError?: string;
  loading: boolean;
  revalidating: boolean;
  retryLoad(): void;
  saveError?: string;
  dirtyCount: number;
  preferencesOnly: boolean;
  runtimeBlocked: boolean;
  invalid: boolean;
  saveState: SettingsSaveState;
  manualSaving: boolean;
  modelSelectionSaving?: boolean;
  pendingModelEdits?: boolean;
  reportModelEditState?(pending: boolean): void;
  setThemePreference(value: DesktopThemePreference): void;
  setFontPreference(value: DesktopFontPreference): void;
  updateActivityImmediately(patch: DesktopActivitySettingsPatch): Promise<void>;
  setIdentity(value: DesktopIdentitySettings): void;
  setMemory(value: DesktopMemorySettings): void;
  setCompaction(value: DesktopCompactionSettings): void;
  setChatParams(value: DesktopChatParamsSettings): void;
  setSubagent(value: DesktopSettingsSnapshot["subagent"]): void;
  setPermission(value: DesktopPermissionSettings): void;
  setWebSearch(value: DesktopWebSearchSettingsInput): void;
  setRedaction(value: DesktopRedactionSettingsInput): void;
  setChat(value: DesktopChatPersonalizationOverride): void;
  setSkills(value: DesktopSkillSettingsInput): void;
  upsertModel(value: DesktopModelConfigurationInput): void;
  removeModel(alias: string): void;
  saveModels(models: DesktopSettingsModelsInput | ((snapshot: DesktopSettingsSnapshot) => DesktopSettingsModelsInput)): Promise<DesktopSettingsSaveResult | undefined>;
  registerModelEditor?(flush: () => Promise<boolean>): () => void;
  flushModelEdits?(): Promise<boolean>;
  setModelProfile(providerAlias: string, modelId: string, profile: ModelProfile | undefined): void;
  stageCredential(secret: string, scope: DesktopSettingsCredentialScope): Promise<DesktopStagedSettingsCredential>;
  addOauthCredentialHandle(handle: string): void;
  releaseCredential(handle: string): Promise<void>;
  discard(): Promise<void>;
  saveAll(): Promise<DesktopSettingsSaveResult | undefined>;
}

export const SettingsDraftContext = createContext<SettingsDraftContextValue | undefined>(undefined);

export function canReuseSettingsSnapshot(input: {
  cachedKey: string | undefined;
  currentKey: string;
  loadAttempt: number;
  lastLoadAttempt: number;
  hasSnapshot: boolean;
}): boolean {
  return input.cachedKey !== undefined
    && input.cachedKey === input.currentKey
    && input.loadAttempt === input.lastLoadAttempt
    && input.hasSnapshot;
}

export function useSettingsDraft(): SettingsDraftContextValue {
  const value = useContext(SettingsDraftContext);
  if (!value) throw new Error("useSettingsDraft must be used inside SettingsDraftProvider.");
  return value;
}
