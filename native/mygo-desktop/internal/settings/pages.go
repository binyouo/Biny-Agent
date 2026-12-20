package settings

import "github.com/egoist/mygo/ui"

// pages 是导航顺序。搜索同时匹配名称、说明和关键词。
var pages = []page{
	{tab: "通用", icon: "settings", snapshot: true, about: "外观、字体、工具模型、视觉模型、Coding Agent 与快速对话。", keywords: "用户界面 外观 主题 浅色 深色 跟随系统 字体 字号 阅读 视觉模型 vision Coding Agent 子代理 subagent runtime Codex Claude Code ACP 工具模型 后台 标题 记忆整理 快速对话 悬浮 小窗 失焦 隐藏 点击穿透 macOS 系统权限 辅助功能 屏幕录制"},
	{tab: "模型", label: "模型供应商", icon: "bot", snapshot: true, project: true, wide: true, about: "管理模型连接、登录凭据和可用模型。", keywords: "供应商 服务商 API Key 密钥 base URL 登录 默认模型"},
	{tab: "聊天", label: "聊天偏好", icon: "message-text", snapshot: true, project: true, about: "设置回复的显示方式，以及新对话的默认能力。", keywords: "流式 令牌 token Markdown 数学公式 思考 链接 默认工具 技能 压缩 Hashline 安全 权限 工具审批 确认 自动 批准 工具权限 温度 输出上限"},
	{tab: "Token 节省", icon: "gauge", instant: true, about: "查看命令压缩与脚本处理减少的上下文。", keywords: "RTK PTC run_script token 统计 节省 用量 沙箱"},
	{tab: "记忆", icon: "brain", snapshot: true, project: true, about: "管理长期记忆、检索与后台整理。", keywords: "记忆 memory 向量 embedding 模型 下载 索引 睡眠 整理 归档 自动总结 清理"},
	{tab: "个人助手", icon: "smile", instant: true, about: "主动问候、结果回报、你不在时能做的事和后台任务。", keywords: "个人助手 主对话 主动问候 check-in 提醒 打扰 后台 任务 回报 权限 发消息 邮件 付款 购买 预订 网页 浏览器 文件 personal assistant"},
	{tab: "定时任务", icon: "calendar-clock", instant: true, about: "查看、运行和管理各项目的定时任务。", keywords: "定时任务 自动化 automation cron 计划 定时 周期 提醒 运行记录"},
	{tab: "技能", icon: "wand", snapshot: true, project: true, wide: true, about: "管理可用技能、项目启用范围与自动技能提取。", keywords: "skill 导入 安装 版本 启用 自动技能提取 工具调用 阈值"},
	{tab: "MCP 服务器", icon: "server", project: true, wide: true, instant: true, about: "连接外部工具与数据源。", keywords: "mcp 服务器 连接 授权 OAuth 工具"},
	{tab: "插件", icon: "puzzle", project: true, wide: true, instant: true, about: "安装和管理扩展能力。", keywords: "plugin 市场 安装 启停 卸载"},
	{tab: "网络搜索", icon: "text-search", snapshot: true, project: true, about: "设置搜索来源与网页访问方式。", keywords: "搜索引擎 联网 Cookie 登录 结果 超时"},
	{tab: "浏览器", icon: "compass", instant: true, about: "连接日常浏览器，管理扩展配对。", keywords: "Chrome 扩展 安装 配对 重新生成 撤销 连接"},
	{tab: "远程访问", icon: "remote", instant: true, about: "开启手机连接，生成配对二维码，或连接另一台电脑上的项目。", keywords: "手机 iOS 扫码 二维码 配对 连接 中继 远程 设备名称 已配对设备 接力 主机"},
	{tab: "Appshots", icon: "camera", instant: true, about: "把应用截图与上下文放入聊天草稿。", keywords: "appshots 应用截图 双击 修饰键 Command Option Shift 快捷键 聊天 附件 辅助功能 权限"},
	{tab: "Computer Use", icon: "pointer-click", instant: true, about: "管理本机桌面控制、权限与实时预览。", keywords: "computer use 桌面 操控 截图 点击 输入 辅助功能 屏幕录制 画中画 PiP"},
	{tab: "隐私脱敏", project: true, icon: "shield-check", snapshot: true, about: "发送给模型厂商前遮掉密钥和个人信息。", keywords: "脱敏 隐私 masking 密钥 API Key 个人信息 邮箱 手机号 身份证 银行卡 占位符"},
	{tab: "Computer History", icon: "computer-history", snapshot: true, about: "查看本机屏幕与输入的本地采集历史，随时可清除。", keywords: "computer history 电脑历史 屏幕 截图 录制 OCR 采集 隐私 存储 排除 最近会话 网址 键盘 鼠标"},
	{tab: "导入", icon: "import", instant: true, about: "导入其他应用的模型设置、MCP 配置和会话。", keywords: "import 导入 同步 Claude Codex ChatGPT 会话 历史 模型 MCP"},
	{tab: "关于", icon: "info", instant: true, about: "版本信息与项目链接。", keywords: "版本 更新 帮助"},
}

// 页面内容引用导航表里的其他页面，放在表里会形成初始化循环。
func init() {
	views := map[string]func(*Center){
		"技能": (*Center).skillsPage, "插件": (*Center).pluginsPage,
		"MCP 服务器":          (*Center).mcpPage,
		"浏览器":              (*Center).browserPage,
		"关于":               (*Center).aboutPage,
		"隐私脱敏":             (*Center).privacyPage,
		"网络搜索":             (*Center).webSearchPage,
		"通用":               (*Center).general,
		"模型":               (*Center).modelsPage,
		"聊天":               (*Center).chatPage,
		"Token 节省":         (*Center).tokensPage,
		"记忆":               (*Center).memoryPage,
		"个人助手":             (*Center).personalPage,
		"定时任务":             (*Center).automationsPage,
		"导入":               (*Center).importsPage,
		"远程访问":             (*Center).remotePage,
		"Computer History": (*Center).activityPage,
		"Appshots":         (*Center).appshotsPage,
		"Computer Use":     (*Center).computerPage,
	}
	for i := range pages {
		pages[i].view = views[pages[i].tab]
		if pages[i].view == nil {
			pages[i].view = func(*Center) {
				stateBox(func() {
					ui.Text(pages[i].name() + "尚未接入 MyGo 测试版").Style(stateTitle)
					note(pages[i].about)
				})
			}
		}
	}
}
