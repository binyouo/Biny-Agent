import { SettingsVisionModel } from "./SettingsVisionModel.js";
import { SettingsToolOptimization } from "./SettingsToolOptimization.js";
import { SettingsImport } from "./SettingsImport.js";
import { SettingsAppshots } from "./SettingsAppshots.js";
import { SettingsWebSearch } from "./SettingsWebSearch.js";
import { SettingsPrivacy } from "./SettingsPrivacy.js";
import { SettingsBrowser } from "./SettingsBrowser.js";
import { SettingsRemoteAccess } from "./SettingsRemoteAccess.js";
import { SettingsPersonal } from "./SettingsPersonal.js";
import { SettingsAutomations } from "./SettingsAutomations.js";
import { SettingsComputerUse } from "./SettingsComputerUse.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Dialog } from "@astryxdesign/core/Dialog";
import { spring } from "../../motionTokens.js";
import { useFluidHoverItems } from "../../useFluidHoverItems.js";
import { FluidHoverHighlight } from "../FluidHoverHighlight.js";
import type { LocalEmbeddingModelId } from "../../../../../llm/embedding/types.js";
import type { MemorySleepRun } from "../../../../../agent/context/memoryTypes.js";
import type { DesktopCookieJarStatus, DesktopFontPreference, DesktopMemoryArchiveMutationResult, DesktopMemoryArchivePage, DesktopMemoryEmbeddingCancellationResult, DesktopMemoryEmbeddingDeleteResult, DesktopMemoryEmbeddingStatus, DesktopMemoryEntriesPage, DesktopMemoryEntryInput, DesktopMemoryEntryPatch, DesktopMemoryStats, DesktopMemorySearchMatch, DesktopModelCatalogResult, DesktopModelConfigurationInput, DesktopModelConnectionTestResult, DesktopModelLoginProvider, DesktopModelLoginStartResult, DesktopProject, DesktopSettingsCloseRequest, DesktopSettingsCloseResponse, DesktopSettingsSnapshot, DesktopThemePreference, DesktopWorkspaceSnapshot } from "../../../../protocol.js";
import { Icon } from "../Icon.js";
import { SettingsNavIcon } from "./SettingsNavIcon.js";
import { McpServersView } from "../McpServersView.js";
import { TopToast } from "../overlays/TopToast.js";
import { ProviderSettings } from "./ProviderSettings.js";
import { SettingsSubagent } from "./SettingsSubagent.js";
import { SettingsToolModel } from "./SettingsToolModel.js";
import { stagedModelChoices } from "./providerModelProjection.js";
import { SettingsAbout } from "./SettingsAbout.js";
import { SettingsAppearance } from "./SettingsAppearance.js";
import { ActivityRuntimeProvider } from "./ActivityRuntimeContext.js";
import { SettingsChatPage } from "./SettingsChatPage.js";
import { SettingsActivity } from "./SettingsActivity.js";
import { SettingsCloseGuard } from "./SettingsCloseGuard.js";
import { SettingsDetailHostContext } from "./SettingsDetailHostContext.js";
import { useSettingsDraft } from "./SettingsDraftContext.js";
import { SettingsDraftProvider } from "./SettingsDraftProvider.js";
import { settingsPageNeedsSnapshot } from "./settingsData.js";
import { SettingsMemory } from "./SettingsMemory.js";
import { SettingsSystemPermissions } from "./SettingsSystemPermissions.js";
import { SettingsQuickChat } from "./SettingsQuickChat.js";
import { SettingsPageFooter } from "./SettingsPageFooter.js";
import { SettingsExtensionsView } from "./SettingsExtensionsView.js";
import type { DesktopQuickChatSettings } from "../../../../protocol.js";

interface SettingsOverlayProps {
  open: boolean;
  version: string;
  projects: DesktopProject[];
  workspace?: DesktopWorkspaceSnapshot;
  modelSetupRequired: boolean;
  targetTab?: SettingsTab;
  themePreference: DesktopThemePreference;
  onThemePreference(theme: DesktopThemePreference): void;
  fontPreference: DesktopFontPreference;
  quickChatSettings?: DesktopQuickChatSettings;
  onQuickChatSettingsChanged?(settings: DesktopQuickChatSettings): void;
  onFontPreference(font: DesktopFontPreference): void;
  onSettingsCommitted(snapshot: DesktopSettingsSnapshot, scope?: "models" | "model-config" | "preferences" | "settings", appliedFields?: string[]): void;
  onCapabilitiesChanged?(scope: "skills" | "tools" | "all", projectId?: string): void;
  onNotify(message: string): void;
  closeRequest?: DesktopSettingsCloseRequest;
  onResolveCloseRequest(requestId: string, response: DesktopSettingsCloseResponse): Promise<void>;
  onClose(): void;
  onOpenProject?(): void;
  /** 打开定时任务绑定的对话；由 App 切换会话并关闭设置。 */
  onOpenSession?(projectId: string, sessionId: string): void;
  /** 个人助手工作区对应的项目；定时任务新建时默认放进个人助手主对话。 */
  personalProjectId?: string;
  /** 设置里新建或切回主对话后，App 更新侧栏顶部入口指向的会话。 */
  onPersonalMainChanged?(main: { projectId: string; sessionId: string }): void;
  onTestModelConfiguration(configuration: DesktopModelConfigurationInput): Promise<DesktopModelConnectionTestResult>;
  onFetchModelCatalog(providerAlias: string): Promise<DesktopModelCatalogResult>;
  onReadModelApiKey(providerAlias: string): Promise<string | undefined>;
  sessionId?: string;
  sessionRunning: boolean;
  onLoadMemoryStats(): Promise<DesktopMemoryStats>;
  onLoadMemoryEntries(offset: number, limit: number): Promise<DesktopMemoryEntriesPage>;
  onSearchMemory(query: string): Promise<DesktopMemorySearchMatch[]>;
  onAddMemoryEntry(input: DesktopMemoryEntryInput): Promise<DesktopMemoryStats>;
  onUpdateMemoryEntry(entryId: string, patch: DesktopMemoryEntryPatch): Promise<DesktopMemoryStats>;
  onDeleteMemoryEntry(entryId: string): Promise<DesktopMemoryStats>;
  onArchiveMemoryEntry(entryId: string, archived: boolean): Promise<DesktopMemoryArchiveMutationResult>;
  onLoadArchivedMemory(offset: number, limit: number, includeChains?: boolean): Promise<DesktopMemoryArchivePage>;
  onRunMemorySleep(): Promise<DesktopMemoryStats>;
  onSleepStatus(): Promise<DesktopMemoryStats["maintenance"]>;
  onSleepRuns(): Promise<MemorySleepRun[]>;
  onPreviewMemorySleep(): Promise<import("../../../../protocol.js").DesktopMemorySleepPreview>;
  onCancelMemorySleep(): Promise<{ cancelled: boolean }>;
  onClearMemory(): Promise<DesktopMemoryStats>;
  onOpenChatDraft(input: string): void;
  onLoadMemoryEmbeddingStatus(): Promise<DesktopMemoryEmbeddingStatus>;
  onDownloadMemoryEmbeddingModel(model: LocalEmbeddingModelId): Promise<DesktopMemoryEmbeddingStatus>;
  onCancelMemoryEmbeddingDownload(model: LocalEmbeddingModelId): Promise<DesktopMemoryEmbeddingCancellationResult>;
  onDeleteMemoryEmbeddingModel(model: LocalEmbeddingModelId): Promise<DesktopMemoryEmbeddingDeleteResult>;
  onRebuildMemoryEmbeddingIndex(): Promise<DesktopMemoryEmbeddingStatus>;
  onCancelMemoryEmbeddingRebuild(): Promise<DesktopMemoryEmbeddingCancellationResult>;
  onOpenExternal(url: string): Promise<void>;
  onLoadCookieJarStatus(): Promise<DesktopCookieJarStatus>;
  onOpenBrowser(url?: string, purpose?: "google" | "xiaohongshu" | "webfetch"): Promise<void>;
  onExportCookies(): Promise<DesktopCookieJarStatus>;
  onImportCookies(): Promise<DesktopCookieJarStatus>;
  onClearCookies(): Promise<DesktopCookieJarStatus>;
  onStartModelLogin(provider: DesktopModelLoginProvider): Promise<DesktopModelLoginStartResult>;
  onCancelModelLogin(provider: DesktopModelLoginProvider, authRequestId: string): Promise<void>;
}

export type SettingsTab = "Token 节省" | "导入" | "通用" | "聊天" | "模型" | "MCP 服务器" | "技能" | "插件" | "Computer History" | "记忆" | "个人助手" | "定时任务" | "网络搜索" | "浏览器" | "远程访问" | "Computer Use" | "Appshots" | "隐私脱敏" | "关于";

const settingsNav: Array<{ tab: SettingsTab }> = [
  { tab: "通用" },
  { tab: "模型" },
  { tab: "聊天" },
  { tab: "Token 节省" },
  { tab: "记忆" },
  { tab: "个人助手" },
  { tab: "定时任务" },
  { tab: "技能" },
  { tab: "MCP 服务器" },
  { tab: "插件" },
  { tab: "网络搜索" },
  { tab: "浏览器" },
  { tab: "远程访问" },
  { tab: "Appshots" },
  { tab: "Computer Use" },
  { tab: "隐私脱敏" },
  { tab: "Computer History" },
  { tab: "导入" },
  { tab: "关于" }
];
const settingsRouteEntries = settingsNav.map(page => ({ value: page.tab }));
const settingsTabLabels: Partial<Record<SettingsTab, string>> = { 模型: "模型供应商", 聊天: "聊天偏好" };
const settingsPages: Record<SettingsTab, { description: string; keywords: string }> = {
  "Token 节省": { description: "查看命令压缩与脚本处理减少的上下文。", keywords: "RTK PTC run_script token 统计 节省 用量 沙箱" },
  导入: { description: "导入其他应用的模型设置、MCP 配置和会话。", keywords: "import 导入 同步 Claude Codex ChatGPT 会话 历史 模型 MCP" },
  通用: { description: "外观、字体、工具模型、视觉模型、Coding Agent 与快速对话。", keywords: "用户界面 外观 主题 浅色 深色 跟随系统 字体 字号 阅读 视觉模型 vision Coding Agent 子代理 subagent runtime Codex Claude Code ACP 工具模型 后台 标题 记忆整理 快速对话 悬浮 小窗 失焦 隐藏 点击穿透 macOS 系统权限 辅助功能 屏幕录制" },
  聊天: { description: "设置回复的显示方式，以及新对话的默认能力。", keywords: "拟人陪伴 人格 情绪 疲劳 流式 令牌 token Markdown 数学公式 思考 链接 默认工具 技能 温度 采样 压缩 Hashline 安全 权限 工具审批 确认 自动 批准 工具权限" },
  模型: { description: "管理模型连接、登录凭据和可用模型。", keywords: "供应商 服务商 API Key 密钥 base URL 登录 默认模型" },
  技能: { description: "管理可用技能、项目启用范围与自动技能提取。", keywords: "skill 导入 安装 版本 启用 自动技能提取 工具调用 阈值" },
  "MCP 服务器": { description: "连接外部工具与数据源。", keywords: "mcp 服务器 连接 授权 OAuth 工具" },
  插件: { description: "安装和管理扩展能力。", keywords: "plugin 市场 安装 启停 卸载" },
  网络搜索: { description: "设置搜索来源与网页访问方式。", keywords: "搜索引擎 联网 Cookie 登录 结果 超时" },
  浏览器: { description: "连接日常浏览器，管理扩展配对。", keywords: "Chrome 扩展 安装 配对 重新生成 撤销 连接" },
  远程访问: { description: "开启手机连接，生成配对二维码，或连接另一台电脑上的项目。", keywords: "手机 iOS 扫码 二维码 配对 连接 中继 远程 设备名称 已配对设备 接力 主机" },
  隐私脱敏: { description: "发送给模型厂商前遮掉密钥和个人信息。", keywords: "脱敏 隐私 masking 密钥 API Key 个人信息 邮箱 手机号 身份证 银行卡 占位符" },
  Appshots: { description: "把应用截图与上下文放入聊天草稿。", keywords: "appshots 应用截图 双击 修饰键 Command Option Shift 快捷键 聊天 附件 辅助功能 权限" },
  "Computer Use": { description: "管理本机桌面控制、权限与实时预览。", keywords: "computer use 桌面 操控 截图 点击 输入 辅助功能 屏幕录制 画中画 PiP" },
  记忆: { description: "管理长期记忆、检索与后台整理。", keywords: "记忆 memory 向量 embedding 模型 下载 索引 睡眠 清理" },
  个人助手: { description: "主动问候、结果回报、你不在时能做的事和后台任务。", keywords: "个人助手 主对话 主动问候 check-in 提醒 打扰 后台 任务 回报 权限 发消息 邮件 付款 购买 预订 网页 浏览器 文件 personal assistant" },
  定时任务: { description: "查看、运行和管理各项目的定时任务。", keywords: "定时任务 自动化 automation cron 计划 定时 周期 提醒 运行记录" },
  ["Computer History"]: { description: "查看本机屏幕与输入的本地采集历史，随时可清除。", keywords: "computer history 电脑历史 屏幕 截图 录制 OCR 采集 隐私 存储 排除" },
  关于: { description: "版本信息与项目链接。", keywords: "版本 更新 帮助" }
};
const settingsTabValues = new Set<SettingsTab>(settingsRouteEntries.map(({ value }) => value));

function normalizeSettingsTab(value: SettingsTab | string | undefined): SettingsTab {
  return value !== undefined && settingsTabValues.has(value as SettingsTab) ? value as SettingsTab : "通用";
}

export function SettingsOverlay(props: SettingsOverlayProps): React.JSX.Element | null {
  const scope = JSON.stringify([props.workspace?.project.id, props.sessionId]);
  const [visitedScope, setVisitedScope] = useState(props.open ? scope : undefined);
  useEffect(() => { if (props.open) setVisitedScope(scope); }, [props.open, scope]);
  if (!props.open && visitedScope !== scope) return null;
  return <SettingsOverlayScope key={scope} {...props} />;
}

function SettingsOverlayScope(props: SettingsOverlayProps): React.JSX.Element {
  const [navigation, setNavigation] = useState(() => ({
    open: props.open, target: props.targetTab, tab: normalizeSettingsTab(props.targetTab)
  }));
  if (navigation.open !== props.open || navigation.target !== props.targetTab) {
    setNavigation({ open: props.open, target: props.targetTab,
      tab: props.open && props.targetTab ? normalizeSettingsTab(props.targetTab) : navigation.tab });
  }
  const setTab = useCallback((tab: SettingsTab): void => {
    setNavigation(current => ({ ...current, tab }));
  }, []);
  return (
    <SettingsDraftProvider
      active={props.open}
      loadSnapshot={settingsPageNeedsSnapshot(navigation.tab) && (props.workspace !== undefined || navigation.tab === "Computer History")}
      onCommitted={props.onSettingsCommitted}
      onFontPreview={props.onFontPreference}
      onNotify={props.onNotify}
      onThemePreview={props.onThemePreference}
      projectId={props.workspace?.project.id}
      sessionId={props.sessionId}
      sessionRunning={props.sessionRunning}
      appearance={{ themePreference: props.themePreference, fontPreference: props.fontPreference }}
    >
      <SettingsOverlayContent {...props} tab={navigation.tab} setTab={setTab} />
    </SettingsDraftProvider>
  );
}

function SettingsOverlayContent({
  tab,
  setTab,
  open,
  version,
  projects,
  workspace,
  modelSetupRequired,
  targetTab,
  themePreference,
  fontPreference,
  quickChatSettings,
  onQuickChatSettingsChanged,
  onNotify: _onNotify,
  onClose,
  onOpenProject,
  onOpenSession,
  personalProjectId,
  onPersonalMainChanged,
  onCapabilitiesChanged,
  onTestModelConfiguration,
  onFetchModelCatalog,
  onReadModelApiKey,
  sessionRunning,
  onLoadMemoryStats,
  onLoadMemoryEntries,
  onSearchMemory,
  onAddMemoryEntry,
  onUpdateMemoryEntry,
  onDeleteMemoryEntry,
  onArchiveMemoryEntry,
  onLoadArchivedMemory,
  onRunMemorySleep,
  onSleepStatus,
  onSleepRuns,
  onPreviewMemorySleep,
  onCancelMemorySleep,
  onClearMemory,
  onOpenChatDraft: _onOpenChatDraft,
  onLoadMemoryEmbeddingStatus,
  onDownloadMemoryEmbeddingModel,
  onCancelMemoryEmbeddingDownload,
  onDeleteMemoryEmbeddingModel: _onDeleteMemoryEmbeddingModel,
  onRebuildMemoryEmbeddingIndex,
  onCancelMemoryEmbeddingRebuild,
  onOpenExternal,
  onOpenBrowser,
  onExportCookies,
  onImportCookies,
  onClearCookies,
  onStartModelLogin,
  onCancelModelLogin,
  closeRequest,
  onResolveCloseRequest
}: SettingsOverlayProps & { tab: SettingsTab; setTab(tab: SettingsTab): void }): React.JSX.Element | null {
  const settingsDraft = useSettingsDraft();
  const settingsDraftRef = useRef(settingsDraft);
  useLayoutEffect(() => { settingsDraftRef.current = settingsDraft; });
  const runtimeBusy = sessionRunning || settingsDraft.snapshot?.hasRunningTasks === true;
  const [memoryVisited, setMemoryVisited] = useState(false);
  const [importVisited, setImportVisited] = useState(false);
  const [extensionsVisited, setExtensionsVisited] = useState<{ skills: boolean; plugins: boolean }>({ skills: false, plugins: false });
  const [toast, setToast] = useState<{ message: string; icon?: "warning" }>();
  const [closeGuardOpen, setCloseGuardOpen] = useState(false);
  const [detailHost, setDetailHost] = useState<HTMLElement | null>(null);
  const activeTab = normalizeSettingsTab(tab);
  const activeTabRef = useRef<SettingsTab>(activeTab);
  const scrollRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const notifyForTab = useCallback((sourceTab: SettingsTab, nextMessage: string | undefined, icon?: "warning"): void => {
    if (activeTabRef.current === sourceTab) setToast(nextMessage ? { message: nextMessage, icon } : undefined);
  }, []);
  const notifyMcpError = useCallback((nextMessage: string): void => notifyForTab("MCP 服务器", nextMessage, "warning"), [notifyForTab]);
  const notifyMcpSuccess = useCallback((nextMessage: string): void => notifyForTab("MCP 服务器", nextMessage), [notifyForTab]);
  useEffect(() => {
    if (open && modelSetupRequired) {
      _onNotify("当前没有可用于运行任务的模型。连接可用模型后，聊天与模型相关功能会自动恢复。");
    }
  }, [_onNotify, modelSetupRequired, open]);
  useEffect(() => {
    if (!open) return;
    const handleSelectKeys = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      if (!(event.target instanceof Element) || !event.target.closest(".desktop-settings-dialog select:open")) return;
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", handleSelectKeys, true);
    return () => window.removeEventListener("keydown", handleSelectKeys, true);
  }, [open]);
  const markVisited = useCallback((nextTab: SettingsTab): void => {
    if (nextTab === "导入") setImportVisited(true);
    if (nextTab === "技能") setExtensionsVisited((current) => current.skills ? current : { ...current, skills: true });
    if (nextTab === "插件") setExtensionsVisited((current) => current.plugins ? current : { ...current, plugins: true });
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    setToast(undefined);
    if (targetTab) {
      const nextTab = normalizeSettingsTab(targetTab);
      activeTabRef.current = nextTab;
      setTab(nextTab);
      if (nextTab === "记忆") setMemoryVisited(true);
      markVisited(nextTab);
    }
  }, [markVisited, open, targetTab, setTab]);
  const savedModels = settingsDraft.snapshot?.models.configured ?? workspace?.models;
  const modelUpserts = settingsDraft.draft?.models.upserts;
  const removedModelAliases = settingsDraft.draft?.models.removeAliases;
  const modelProfiles = settingsDraft.draft?.models.modelProfiles ?? settingsDraft.snapshot?.models.modelProfiles;
  const settingsModels = useMemo(() => stagedModelChoices(
    savedModels ?? [], modelUpserts ?? [], removedModelAliases ?? [], modelProfiles ?? {}
  ), [savedModels, modelUpserts, removedModelAliases, modelProfiles]);
  const defaultModelAlias = settingsDraft.draft?.models.defaultModel?.alias
    ?? settingsDraft.snapshot?.models.defaultModel;
  const selectTab = async (nextTab: SettingsTab): Promise<void> => {
    if (nextTab === activeTab) return;
    if (activeTab === "模型" && (settingsDraft.pendingModelEdits
      || settingsDraft.saveState === "saving" && !settingsDraft.modelSelectionSaving)
      && settingsDraft.flushModelEdits && !await settingsDraft.flushModelEdits()) return;
    activeTabRef.current = nextTab;
    setTab(nextTab);
    setToast(undefined);
    scrollRef.current?.scrollTo({ top: 0 });
    if (nextTab === "记忆") setMemoryVisited(true);
    markVisited(nextTab);
  };
  const discardAndClose = async (): Promise<void> => {
    await settingsDraft.discard();
    setCloseGuardOpen(false);
    if (closeRequest) await onResolveCloseRequest(closeRequest.requestId, "discarded");
    else onClose();
  };
  const requestCancel = async (): Promise<void> => {
    const flushed = !settingsDraft.flushModelEdits || await settingsDraft.flushModelEdits();
    const current = settingsDraftRef.current;
    // 密钥或地址写不进去时也要能放弃并关闭。
    const stuck = !flushed && current.pendingModelEdits;
    if (!flushed && !stuck) {
      if (closeRequest) await onResolveCloseRequest(closeRequest.requestId, "cancelled");
      return;
    }
    if (stuck || current.dirtyCount > 0 || current.saveState === "saving" || current.saveState === "rolling_back" || current.saveState === "recovery_required") setCloseGuardOpen(true);
    else void discardAndClose();
  };
  const requestCancelRef = useRef(requestCancel);
  useLayoutEffect(() => { requestCancelRef.current = requestCancel; });
  useEffect(() => {
    if (closeRequest) void requestCancelRef.current();
  }, [closeRequest]);
  const cancelClose = async (): Promise<void> => {
    setCloseGuardOpen(false);
    if (closeRequest) await onResolveCloseRequest(closeRequest.requestId, "cancelled");
  };
  const extensionSettings = activeTab === "MCP 服务器" || activeTab === "技能" || activeTab === "插件";
  const needsProject = !workspace && ["聊天", "网络搜索", "模型", "技能", "MCP 服务器", "插件", "记忆"].includes(activeTab);
  const snapshotUnavailable = Boolean((workspace && settingsPageNeedsSnapshot(activeTab) || activeTab === "Computer History") && !settingsDraft.snapshot);
  const loadBlocked = activeTab !== "通用" && snapshotUnavailable && (settingsDraft.loading || Boolean(settingsDraft.loadError));
  const openSearchResult = async (nextTab: SettingsTab): Promise<void> => {
    await selectTab(nextTab);
    titleRef.current?.focus();
  };
  return (
    <ActivityRuntimeProvider active={open && (activeTab === "Computer History")}>
      <Dialog
        aria-label="Biny 设置"
        className="desktop-settings-dialog"
        isOpen={open}
        onOpenChange={(isOpen) => { if (!isOpen) requestCancel(); }}
        padding={0}
        purpose="info"
        width={980}
        maxHeight="calc(100dvh - 48px)"
      >
      <SettingsDetailHostContext.Provider value={open ? detailHost : null}>
      <section className={`settings-modal${extensionSettings ? " is-extension-settings" : ""}`} ref={setDetailHost}>
        <aside className="settings-tabs">
          <div className="settings-sidebar-strip">
            <strong>设置</strong>
          </div>
          <SettingsNavigation activeTab={activeTab} open={open} targetTab={targetTab}
            onSelectTab={selectTab} onSearchResult={openSearchResult} />
        </aside>
        <main className={`settings-content${extensionSettings ? " is-extension-settings" : ""}`}>
          <header className="settings-titlebar">
            <div>
              <h2 ref={titleRef} data-autofocus tabIndex={-1}>
                <span aria-hidden="true" className="settings-title-icon"><SettingsNavIcon page={activeTab} size={20} /></span>
                {settingsTabLabels[activeTab] ?? activeTab}
              </h2>
            </div>
            <button aria-label="关闭设置" className="icon-button settings-close-button" onClick={requestCancel} title="关闭设置 · Esc" type="button">
              <Icon name="close" size={16} />
            </button>
          </header>
          <div className={`settings-scroll${extensionSettings ? " is-extension" : activeTab === "模型" ? " is-providers" : ""}`} ref={scrollRef}>
          {loadBlocked ? <div className="settings-load-state" aria-busy={settingsDraft.loading}>
            {settingsDraft.loadError ? <><div role="alert"><h3>无法加载设置</h3><p>{settingsDraft.loadError}</p></div>
              <button aria-label="重新加载设置" className="settings-action settings-secondary-button" onClick={settingsDraft.retryLoad} type="button">重新加载</button></> : <p role="status">正在加载设置…</p>}
          </div> : needsProject ? <div className="settings-load-state">
            <h3>先打开一个项目</h3>
            <p>此设置页需要关联本地项目文件夹。</p>
            {onOpenProject ? <button className="settings-action settings-primary-button" onClick={onOpenProject} type="button">打开项目…</button> : null}
          </div> : <>
          {activeTab === "模型" ? <ProviderSettings
            active={open}
            loading={settingsDraft.loading}
            models={settingsModels}
            connections={settingsDraft.snapshot?.models.connections ?? workspace?.connections ?? []}
            catalogs={settingsDraft.snapshot?.models.catalogs ?? {}}
            defaultModelAlias={defaultModelAlias}
            projectId={workspace?.project.id}
            onFetchCatalog={onFetchModelCatalog}
            onReadModelApiKey={onReadModelApiKey}
            onOpenExternal={onOpenExternal}
            onStartLogin={onStartModelLogin}
            onCompleteLogin={(provider, authRequestId, pastedAuthorization) =>
              window.biny.completeModelLoginForSettings(workspace?.project.id ?? "", provider, authRequestId, pastedAuthorization)}
            onCancelLogin={onCancelModelLogin}
            onNotify={(nextMessage) => notifyForTab("模型", nextMessage)}
            onTest={async (configuration) => {
              try {
                return await onTestModelConfiguration(configuration);
              } catch (error) {
                const text = error instanceof Error ? error.message : String(error);
                return { ok: false, message: text };
              }
            }}
          /> : null}
          {activeTab === "通用" ? <div className="settings-preferences settings-general">
            {snapshotUnavailable && settingsDraft.loadError ? <div className="settings-inline-error">
              <p role="alert">{settingsDraft.loadError}</p>
              <button aria-label="重新加载设置" className="settings-action settings-secondary-button" onClick={settingsDraft.retryLoad} type="button">重新加载</button>
            </div> : null}
            <SettingsAppearance
              disabled={(settingsDraft.saveState === "saving" && !settingsDraft.modelSelectionSaving) || settingsDraft.saveState === "rolling_back" || settingsDraft.saveState === "recovery_required"}
              theme={settingsDraft.draft?.themePreference ?? settingsDraft.appearanceDraft?.themePreference ?? themePreference}
              onThemeChange={settingsDraft.setThemePreference}
              font={settingsDraft.draft?.fontPreference ?? settingsDraft.appearanceDraft?.fontPreference ?? fontPreference}
              onFontChange={settingsDraft.setFontPreference}
            />
            <SettingsToolModel onTest={onTestModelConfiguration} onNotify={_onNotify} />
            <SettingsVisionModel onNotify={_onNotify} />
            <SettingsSubagent busy={runtimeBusy} onOpenProviders={() => { void selectTab("模型"); }} />
            {open && document.documentElement.dataset.platform === "darwin" ? <SettingsSystemPermissions /> : null}
            <SettingsQuickChat initialSettings={quickChatSettings} onSettingsChanged={onQuickChatSettingsChanged} />
          </div> : null}
          {activeTab === "Computer History" ? <SettingsActivity /> : null}
          {activeTab === "Token 节省" ? <SettingsToolOptimization /> : null}
          {activeTab === "聊天" ? <SettingsChatPage /> : null}
          {memoryVisited ? <SettingsMemory key={workspace?.project.id}
            models={settingsModels}
            embeddingModels={settingsDraft.snapshot?.models.embeddingModels ?? []}
            onFetchModelCatalog={onFetchModelCatalog}
            hidden={!open || activeTab !== "记忆"}
            workspaceAvailable={workspace !== undefined}
            onLoadStats={onLoadMemoryStats}
            onLoadEntries={onLoadMemoryEntries}
            onSearch={onSearchMemory}
            onAdd={onAddMemoryEntry}
            onUpdate={onUpdateMemoryEntry}
            onDeleteEntry={onDeleteMemoryEntry}
            onArchiveEntry={onArchiveMemoryEntry}
            onLoadArchived={onLoadArchivedMemory}
            onRunSleep={onRunMemorySleep}
            onSleepStatus={onSleepStatus}
            onSleepRuns={onSleepRuns}
            onPreviewSleep={onPreviewMemorySleep}
            onCancelSleep={onCancelMemorySleep}
            onClearMemory={onClearMemory}
            onTestModelConfiguration={onTestModelConfiguration}
            onLoadEmbeddingStatus={onLoadMemoryEmbeddingStatus}
            onDownloadEmbeddingModel={onDownloadMemoryEmbeddingModel}
            onCancelEmbeddingDownload={onCancelMemoryEmbeddingDownload}
            onRebuildEmbeddingIndex={onRebuildMemoryEmbeddingIndex}
            onCancelEmbeddingRebuild={onCancelMemoryEmbeddingRebuild}
            onNotify={(nextMessage) => notifyForTab("记忆", nextMessage)}
            sessionRunning={runtimeBusy}
          /> : null}
          {activeTab === "MCP 服务器" ? <McpServersView onCapabilitiesChanged={projectId => onCapabilitiesChanged?.("tools", projectId)} onError={notifyMcpError} onSuccess={notifyMcpSuccess} projectId={workspace?.project.id} /> : null}
          {extensionsVisited.skills ? <div className="settings-extension-page" hidden={activeTab !== "技能"}><SettingsExtensionsView active={open && activeTab === "技能"} kind="skills" onCapabilitiesChanged={onCapabilitiesChanged} onError={_onNotify} projectId={workspace?.project.id} /></div> : null}
          {extensionsVisited.plugins ? <div className="settings-extension-page" hidden={activeTab !== "插件"}><SettingsExtensionsView active={open && activeTab === "插件"} kind="plugins" onCapabilitiesChanged={onCapabilitiesChanged} onError={_onNotify} projectId={workspace?.project.id} /></div> : null}
          {activeTab === "关于" ? <SettingsAbout version={version} onOpenExternal={onOpenExternal} /> : null}
          {activeTab === "浏览器" ? <SettingsBrowser active={open} /> : null}
          {activeTab === "远程访问" ? <SettingsRemoteAccess active={open} /> : null}
          {activeTab === "Computer Use" ? <SettingsComputerUse active={open} /> : null}
          {activeTab === "Appshots" ? <SettingsAppshots /> : null}
          {activeTab === "隐私脱敏" ? <SettingsPrivacy /> : null}
          {activeTab === "个人助手" ? <SettingsPersonal personalProjectId={personalProjectId} onOpenSession={onOpenSession} onMainChanged={onPersonalMainChanged} /> : null}
          {activeTab === "定时任务" ? <SettingsAutomations active={open} projects={projects} personalProjectId={personalProjectId} onOpenSession={onOpenSession} onNotify={(nextMessage) => notifyForTab("定时任务", nextMessage)} /> : null}
          {activeTab === "网络搜索" ? <SettingsWebSearch
            onOpenBrowser={onOpenBrowser}
            onExportCookies={onExportCookies}
            onImportCookies={onImportCookies}
            onClearCookies={onClearCookies}
            sessionRunning={runtimeBusy}
          /> : null}
          </>}
          {importVisited ? <SettingsImport projectId={workspace?.project.id} projects={projects} hidden={!open || activeTab !== "导入"}
            disabled={runtimeBusy || settingsDraft.dirtyCount > 0 || settingsDraft.saveState === "saving" || settingsDraft.saveState === "rolling_back" || settingsDraft.saveState === "recovery_required"}
            /> : null}
          </div>
          <SettingsPageFooter
            unavailable={loadBlocked ? settingsDraft.loading ? "正在加载设置…" : "设置尚未加载"
              : snapshotUnavailable && settingsDraft.loadError ? "部分设置读取失败"
              : !settingsDraft.draft && !settingsDraft.appearanceDraft ? "" : undefined}
            blockedReason={settingsDraft.dirtyCount > 0 && settingsDraft.runtimeBlocked ? "任务运行中，共享设置暂不能保存。更改已保留。" : undefined}
            error={settingsDraft.saveError ?? settingsDraft.snapshot?.pendingRecovery?.message}
            dirtyCount={settingsDraft.dirtyCount}
            disabled={settingsDraft.invalid || settingsDraft.draft === undefined || settingsDraft.runtimeBlocked || settingsDraft.saveState === "saving" || settingsDraft.saveState === "rolling_back"}
            onCancel={requestCancel}
            onSave={() => { void settingsDraft.saveAll(); }}
            state={settingsDraft.saveState === "recovery_required" ? "recovery_required"
              : settingsDraft.manualSaving ? "saving" : settingsDraft.invalid ? "invalid" : settingsDraft.dirtyCount > 0 ? "dirty" : "clean"}
          />
        </main>
      </section>
      {toast ? (
        <TopToast
          icon={toast.icon}
          key={`${toast.icon ?? "info"}:${toast.message}`}
          message={toast.message}
          onDismiss={() => setToast(undefined)}
        />
      ) : null}
      {closeGuardOpen ? (
        <SettingsCloseGuard
          busy={settingsDraft.saveState === "saving" || settingsDraft.saveState === "rolling_back"}
          hasUnsavedChanges={settingsDraft.dirtyCount > 0 || settingsDraft.saveState === "recovery_required"}
          onCancel={() => { void cancelClose(); }}
          onDiscard={() => { void discardAndClose(); }}
        />
      ) : null}
      </SettingsDetailHostContext.Provider>
      </Dialog>
    </ActivityRuntimeProvider>
  );
}

function SettingsNavigation({ activeTab, open, targetTab, onSelectTab, onSearchResult }: {
  activeTab: SettingsTab;
  open: boolean;
  targetTab?: SettingsTab;
  onSelectTab(tab: SettingsTab): Promise<void>;
  onSearchResult(tab: SettingsTab): Promise<void>;
}): React.JSX.Element {
  const [search, setSearch] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchQuery = search.trim().toLocaleLowerCase();
  const searchResults = settingsRouteEntries
    .filter(({ value }) => `${value} ${settingsTabLabels[value] ?? ""} ${settingsPages[value].description} ${settingsPages[value].keywords}`.toLocaleLowerCase().includes(searchQuery));
  const activeIndex = searchResults.length ? Math.min(selectedIndex, searchResults.length - 1) : 0;
  useLayoutEffect(() => {
    if (open && targetTab) { setSearch(""); setSelectedIndex(0); }
  }, [open, targetTab]);
  const selectSearchResult = async (nextTab: SettingsTab): Promise<void> => {
    setSearch("");
    setSelectedIndex(0);
    await onSearchResult(nextTab);
  };
  return <>
    <div className="settings-search">
      <Icon name="search" size={16} />
      <input className="settings-field" aria-label="搜索设置" placeholder="搜索设置" ref={searchRef} type="search" value={search}
        onChange={(event) => { setSearch(event.target.value); setSelectedIndex(0); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && search) { event.preventDefault(); event.stopPropagation(); setSearch(""); setSelectedIndex(0); return; }
          if (!searchQuery || !searchResults.length) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSelectedIndex((current) => (Math.min(current, searchResults.length - 1) + 1) % searchResults.length);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setSelectedIndex((current) => (Math.min(current, searchResults.length - 1) - 1 + searchResults.length) % searchResults.length);
          } else if (event.key === "Enter") {
            const picked = searchResults[activeIndex] ?? searchResults[0];
            if (picked) { event.preventDefault(); void selectSearchResult(picked.value); }
          }
        }} />
      {search ? <button aria-label="清除设置搜索" onClick={() => { setSearch(""); setSelectedIndex(0); searchRef.current?.focus(); }} type="button"><Icon name="close" size={14} /></button> : null}
    </div>
    {searchQuery ? <nav aria-label="设置搜索结果" className="settings-search-results">
      <p className="settings-search-count" role="status">{searchResults.length ? `${searchResults.length} 个相关页面` : "没有找到相关设置"}</p>
      {searchResults.map(({ value }, index) => <button key={value} className={index === activeIndex ? "is-active" : undefined} aria-current={index === activeIndex ? "true" : undefined} onMouseEnter={() => setSelectedIndex(index)} onClick={() => void selectSearchResult(value)} type="button">
        <strong>{settingsTabLabels[value] ?? value}</strong>
      </button>)}
      {!searchResults.length ? <p className="settings-search-empty">试试“字体”“模型”或“流式”。</p> : null}
    </nav> :
    <SettingsNavList activeTab={activeTab} onSelectTab={onSelectTab} />}
  </>;
}

function SettingsNavList({ activeTab, onSelectTab }: { activeTab: SettingsTab; onSelectTab(tab: SettingsTab): Promise<void> }): React.JSX.Element {
  const navRef = useRef<HTMLElement>(null);
  const hover = useFluidHoverItems(navRef, "[data-settings-tab]");
  const reduceMotion = useReducedMotion() ?? false;
  return <nav aria-label="设置分类" className="settings-nav-list" ref={navRef} {...hover.handlers}>
    <FluidHoverHighlight hover={hover} className="settings-nav-hover" />
    {settingsNav.map(page => <button key={page.tab} aria-current={activeTab === page.tab ? "page" : undefined} data-settings-tab={page.tab}
      className={activeTab === page.tab ? "is-selected" : ""} onClick={() => onSelectTab(page.tab)} title={page.tab} type="button">
      {activeTab === page.tab ? <motion.span aria-hidden="true" className="settings-nav-selection" layoutId="settings-nav-selection"
        transition={reduceMotion ? { duration: 0 } : spring.moderate} /> : null}
      <span aria-hidden="true" className="settings-nav-icon"><SettingsNavIcon page={page.tab} /></span>
      <span className="settings-nav-label">{settingsTabLabels[page.tab] ?? page.tab}</span>
    </button>)}
  </nav>;
}
