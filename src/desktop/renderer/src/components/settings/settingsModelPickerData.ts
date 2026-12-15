import type { ModelChoice } from "../../../../../llm/ModelManager.js";
import { catalogForConnection } from "../../providerCatalog.js";
import { resolveProviderIconId } from "../../providerIconIds.js";
import { modelChoiceCapabilities, type ModelCapabilities } from "../modelCapabilities.js";

export interface SettingsModelPickerOption {
  value: string;
  label: string;
  secondary?: string;
  searchText?: string;
  trailing?: string;
  disabled?: boolean;
  capabilities?: ModelCapabilities;
}

export interface SettingsModelPickerConnection {
  providerAlias: string;
  icon?: string;
}

export interface SettingsModelPickerGroup {
  key: string;
  label: string;
  iconTone: string;
  iconId?: string;
  options: SettingsModelPickerOption[];
}

export function modelPickerGroups(
  models: readonly ModelChoice[],
  connections: readonly SettingsModelPickerConnection[] = []
): SettingsModelPickerGroup[] {
  const groups = new Map<string, SettingsModelPickerGroup>();
  const iconByAlias = new Map(connections.map((connection) => [connection.providerAlias, connection.icon]));
  for (const model of models) {
    if (!model.available || model.showInPicker === false) continue;
    const presentation = modelProviderPresentation(model, iconByAlias.get(model.provider));
    const key = `${model.providerType}:${model.provider}:${model.baseUrl ?? ""}`;
    const group = groups.get(key) ?? {
      key,
      label: presentation.label,
      iconTone: presentation.iconTone,
      iconId: presentation.iconId,
      options: []
    };
    group.options.push({
      value: model.alias,
      label: model.model,
      secondary: `${model.displayName} ${model.alias}`,
      capabilities: modelChoiceCapabilities(model)
    });
    groups.set(key, group);
  }
  return [...groups.values()];
}

function modelProviderPresentation(
  model: Pick<ModelChoice, "provider" | "providerType" | "baseUrl">,
  connectionIcon: string | undefined
): { label: string; iconTone: string; iconId?: string } {
  const catalog = catalogForConnection({ provider: model.provider, providerType: model.providerType }, model.baseUrl);
  return {
    label: catalog?.label ?? model.provider,
    iconTone: catalog?.iconTone ?? model.providerType,
    // 内置目录服务商一律用自带品牌图标（见 providerIconIds.ts）；自定义服务商才回落到用户挑的。
    iconId: resolveProviderIconId(connectionIcon, catalog?.id, model.provider)
  };
}
