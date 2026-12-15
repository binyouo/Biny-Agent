import React from "react";
import { Icon, type IconName } from "../Icon.js";
import type { SettingsTab } from "./SettingsOverlay.js";

const NAV_ICONS: Record<SettingsTab, IconName> = {
  "通用": "settings",
  "模型": "bot",
  "聊天": "message-text",
  "Token 节省": "gauge",
  "记忆": "brain",
  "个人助手": "smile",
  "定时任务": "calendar-clock",
  "技能": "wand",
  "MCP 服务器": "server",
  "插件": "puzzle",
  "网络搜索": "text-search",
  "浏览器": "compass",
  "远程访问": "remote",
  "Appshots": "camera",
  "Computer Use": "pointer-click",
  "隐私脱敏": "shield-check",
  "Computer History": "computer-history",
  "导入": "import",
  "关于": "info"
};

export function SettingsNavIcon({ page, size = 18 }: { page: SettingsTab; size?: number }): React.JSX.Element {
  return <Icon name={NAV_ICONS[page]} size={size} />;
}
