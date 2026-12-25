import type { ChatResponseSettings } from "../../../../../config/schema.js";
import { DEFAULT_CHAT_RESPONSE } from "../../chatResponseSettings.js";
import { SettingsPermissions } from "./SettingsPermissions.js";
import { SettingsChatParams } from "./SettingsChatParams.js";
import { SettingsCapabilityDefaults } from "./SettingsCapabilityDefaults.js";
import { SettingsCompaction } from "./SettingsCompaction.js";
import { SettingsSwitch } from "./SettingsSwitch.js";
import { useSettingsDraft } from "./SettingsDraftContext.js";

const responseOptions: Array<{ key: Exclude<keyof ChatResponseSettings, "toolDetailExpansion">; label: string; detail?: string }> = [
  { key: "streaming", label: "启用流式响应" },
  { key: "showTokenUsage", label: "显示令牌使用情况", detail: "在回复菜单中查看。" },
  { key: "markdown", label: "启用 Markdown 渲染" },
  { key: "singleDollarMath", label: "渲染单美元符号数学公式", detail: "识别 $…$ 公式，可能将金额误判为公式。" },
  { key: "showEditDiffPreview", label: "显示编辑差异预览" },
  { key: "collapseThinking", label: "默认折叠思考过程" },
  { key: "openLinksInBrowser", label: "在内置浏览器打开链接", detail: "Cmd/Ctrl + 点击可用系统浏览器打开。" }
];

export function SettingsChatPage(): React.JSX.Element {
  const { draft, setChatParams } = useSettingsDraft();
  if (!draft) return <div className="settings-sections"><section><p>正在加载聊天设置…</p></section></div>;
  const response = { ...DEFAULT_CHAT_RESPONSE, ...draft.chatParams.response };
  return (
    <div className="settings-preferences settings-chat-page">
      <SettingsCapabilityDefaults />
      <section className="settings-preference-section">
        <h3>陪伴人格</h3>
        <div className="settings-row-group">
          <SettingsSwitch checked={draft.chatParams.companionEnabled} label="拟人陪伴"
            detail="在对话中使用情绪、疲劳、自拍与人格成长；关闭后只作为普通助手回复。"
            onChange={(companionEnabled) => setChatParams({ ...draft.chatParams, companionEnabled })} />
        </div>
      </section>
      <SettingsPermissions />
      <SettingsChatParams />
      <section className="settings-preference-section">
        <h3>回复显示</h3>
        <div className="settings-row-group">
          <label className="settings-row">
            <span>执行时展开工具详情</span>
            <select value={response.toolDetailExpansion} onChange={event => {
              const value = event.target.value;
              if (value === "auto" || value === "always" || value === "never") setChatParams({ ...draft.chatParams, response: { ...draft.chatParams.response, toolDetailExpansion: value } });
            }}>
              <option value="auto">自动（命令、编辑和写入）</option>
              <option value="always">全部展开</option>
              <option value="never">全部收起</option>
            </select>
          </label>
          {responseOptions.map(({ key, label, detail }) => <SettingsSwitch key={key} label={label} detail={detail}
            checked={response[key]} disabled={key === "singleDollarMath" && !response.markdown}
            onChange={(value) => setChatParams({ ...draft.chatParams, response: { ...draft.chatParams.response, [key]: value } })} />)}
        </div>
      </section>
      <SettingsCompaction />
      <section className="settings-preference-section">
        <h3>编辑工具</h3>
        <div className="settings-row-group">
          <SettingsSwitch checked={draft.chatParams.hashlineEdit === true} label="Hashline 编辑模式（实验）"
            detail="通过行标签定位修改，下一回合生效。"
            onChange={(hashlineEdit) => setChatParams({ ...draft.chatParams, hashlineEdit })} />
        </div>
      </section>
    </div>
  );
}
