import type { DesktopSubagentSettings } from "../../../../protocol.js";
import { catalogForConnection } from "../../providerCatalog.js";
import { NativeSelect } from "../NativeSelect.js";
import { useSettingsDraft } from "./SettingsDraftContext.js";

const defaultChoices: Array<{ value: string; label: string; settings: DesktopSubagentSettings }> = [
  { value: "auto", label: "自动", settings: { enabled: true, runtime: "auto" } },
  { value: "claude-code", label: "Claude Code", settings: { enabled: true, runtime: "claude-code" } },
  { value: "builtin", label: "内置 Agent", settings: { enabled: true, runtime: "builtin" } }
];

export function SettingsSubagent({ onOpenProviders, busy = false }: { onOpenProviders(): void; busy?: boolean }): React.JSX.Element | null {
  const { draft, snapshot, setSubagent, saveState, modelSelectionSaving } = useSettingsDraft();
  const settings = draft?.subagent;
  const disabled = !draft || !snapshot || busy || snapshot.hasRunningTasks || (saveState === "saving" && !modelSelectionSaving) || saveState === "rolling_back" || saveState === "recovery_required";
  const connections = snapshot?.models.connections.filter(connection => connection.providerType === "acp") ?? [];
  const choices = new Map(defaultChoices.map(choice => [choice.value, choice.settings]));
  const selectedProviderAlias = settings?.providerAlias
    ?? (settings?.model ? snapshot?.models.configured.find(model => model.alias === settings.model)?.provider : undefined);
  const options = connections.map(connection => {
    const value = `acp:${connection.providerAlias}`;
    const label = connection.displayName ?? catalogForConnection({ provider: connection.providerAlias, providerType: connection.providerType })?.label ?? connection.providerAlias;
    choices.set(value, { enabled: true, runtime: "acp", providerAlias: connection.providerAlias });
    return { value, label, disabled: connection.enabled === false };
  });
  const availableValues = new Set([...choices.keys()]);
  const selected = !settings ? "" : settings.runtime === "acp" && selectedProviderAlias && availableValues.has(`acp:${selectedProviderAlias}`)
    ? `acp:${selectedProviderAlias}`
    : settings.runtime === "auto" || settings.runtime === "claude-code" || settings.runtime === "builtin" ? settings.runtime : "auto";
  const external = settings?.enabled && settings.runtime !== "builtin" && settings.runtime !== "auto";
  const restrictions = external && draft && snapshot ? [
    ...(draft.permission.mode !== "full-access" ? ["外部子代理需要自动批准工具请求。"] : []),
    ...(draft.permission.denyPaths.length ? [settings.runtime === "claude-code"
      ? "使用 Claude Code 时不受拒绝路径限制。"
      : "外部子代理无法执行拒绝路径限制。"] : []),
    ...snapshot.externalSubagentBlockers
  ] : [];
  return <section className="settings-preference-section" id="subagent" tabIndex={-1}>
    <h3>Coding Agent</h3>
    <div className="settings-form-group">
      <div className="settings-subagent-select-field">
        <label htmlFor="settings-subagent-default">默认 Coding Agent</label>
        <NativeSelect id="settings-subagent-default" aria-label="默认 Coding Agent" aria-describedby="settings-subagent-help" className="settings-field settings-subagent-select" disabled={disabled} value={selected}
          onChange={event => {
            const next = choices.get(event.currentTarget.value);
            if (!disabled && next) setSubagent(next);
          }}>
          {!settings ? <option value="">—</option> : null}
          {defaultChoices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          {options.map(option => <option key={option.value} disabled={option.disabled} value={option.value}>{option.label}</option>)}
        </NativeSelect>
      </div>
      {settings ? <div className="settings-subagent-help" id="settings-subagent-help" aria-live="polite">
        <p>{selected === "auto" ? "使用内置 Agent，跑在当前对话的模型上。要交给 Claude Code 或 ACP Agent，请直接选择它。"
          : selected === "claude-code" ? "使用本机 Claude Code 及其 CLI 默认模型。"
          : selected === "builtin" ? "使用 Biny 内置子代理，沿用当前聊天模型。"
          : "通过所选 ACP 连接执行代码任务，模型由该连接配置。"}</p>
      </div> : null}
      <div className="settings-subagent-providers">
        {snapshot ? <p>{connections.length ? `已配置 ${connections.length} 个 ACP 连接` : "尚未配置 ACP 连接"}</p> : null}
        <button className="settings-action settings-secondary-button settings-subagent-manage" onClick={onOpenProviders} type="button">管理连接</button>
      </div>
      {restrictions.length ? <p role="status">{restrictions.join(" ")}</p> : null}
    </div>
  </section>;
}
