package settings

import "github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"

// pages 是导航顺序。搜索同时匹配名称、说明和关键词，items 里的设置可以单独搜到并直接跳过去。
var pages = []page{
	{tab: "通用", icon: "settings", snapshot: true, early: true, about: "启动与通知、工具模型、视觉模型、Coding Agent 与快速对话。", keywords: "登录 开机 启动 自启 通知 提醒 提示音 声音 视觉模型 vision Coding Agent 子代理 subagent runtime Codex Claude Code ACP 工具模型 后台 标题 记忆整理 快速对话 悬浮 小窗 失焦 隐藏 点击穿透 macOS 系统权限 辅助功能 屏幕录制", group: "常规", fields: []string{"subagent"}, items: []setting{
		{label: "登录时打开", keywords: "开机 启动 自启 login"},
		{label: "系统通知", keywords: "提醒 完成 批准 notification"},
		{label: "通知提示音", keywords: "声音 静音 sound"},
		{label: "工具模型", keywords: "后台 标题 记忆整理"},
		{label: "工具模型思考强度", keywords: "推理 thinking reasoning"},
		{label: "视觉模型", keywords: "vision 图片 识图"},
		{label: "Coding Agent", keywords: "子代理 subagent Codex Claude Code ACP"},
		{label: "ACP Providers", keywords: "外部 Agent 连接 Gemini Antigravity Cursor"},
		{label: "快速对话", at: "悬浮窗口", keywords: "悬浮 小窗 失焦 隐藏 点击穿透"},
		{label: "系统权限", keywords: "辅助功能 屏幕录制"},
	}},
	{tab: "外观", icon: "palette", snapshot: true, early: true, about: "主题、字体、界面密度与聊天宽度。", keywords: "用户界面 外观 主题 浅色 深色 跟随系统 字体 字号 阅读 代码字体 等宽 密度 紧凑 宽松 聊天宽度 全宽 布局", fields: []string{"themePreference", "fontPreference"}, items: []setting{
		{label: "主题", keywords: "浅色 深色 跟随系统 dark light"},
		{label: "界面字体", keywords: "font"},
		{label: "代码字体", keywords: "等宽 mono 终端 font"},
		{label: "字体大小", keywords: "字号 缩放 font"},
		{label: "界面密度", keywords: "紧凑 宽松 行高 留白 density"},
		{label: "聊天宽度", keywords: "宽度 全宽 布局 width"},
	}},
	{tab: "快捷键", icon: "keyboard", about: "查看和修改快捷键。", keywords: "快捷键 键盘 按键 组合键 改键 冲突 全局 热键 shortcut hotkey keybinding", items: shortcutItems()},
	{tab: "模型", label: "模型供应商", icon: "bot", snapshot: true, project: true, wide: true, about: "管理模型连接、登录凭据和可用模型。", keywords: "供应商 服务商 API Key 密钥 base URL 登录 默认模型", fields: []string{"models"}},
	{tab: "聊天", label: "聊天偏好", icon: "message-text", snapshot: true, project: true, about: "设置回复的显示方式与长度，以及新对话的默认能力。", keywords: "流式 令牌 token Markdown 数学公式 思考 链接 默认工具 技能 压缩 Hashline 安全 权限 工具审批 确认 自动 批准 工具权限", fields: []string{"chatParams", "permission", "compaction"}, items: []setting{
		{label: "默认工具选择", keywords: "新对话 能力"},
		{label: "默认技能选择", keywords: "新对话 能力 skill"},
		{label: "拟人陪伴", keywords: "人格 情绪 疲劳 自拍 companion"},
		{label: "自动批准所有工具请求", keywords: "安全 权限 审批 确认"},
		{label: "执行时展开工具详情", keywords: "命令 差异"},
		{label: "显示编辑差异预览", keywords: "diff"},
		{label: "启用流式响应", keywords: "stream 逐字"},
		{label: "显示令牌使用情况", keywords: "token 用量"},
		{label: "启用 Markdown 渲染"},
		{label: "渲染单美元符号数学公式", keywords: "latex"},
		{label: "默认折叠思考过程", keywords: "thinking 推理"},
		{label: "在内置浏览器打开链接"},
		{label: "最大令牌数", keywords: "token 输出 长度 上限 maxOutputTokens"},
		{label: "启用自动压缩", at: "自动压缩", keywords: "上下文 compact"},
		{label: "触发阈值", at: "自动压缩", keywords: "压缩 百分比"},
		{label: "保留最近消息数", keywords: "压缩 上下文"},
		{label: "摘要模型", at: "自动压缩", keywords: "压缩"},
		{label: "Hashline 编辑模式（实验）", keywords: "行标签"},
	}},
	{tab: "Token 节省", icon: "gauge", about: "查看命令压缩与脚本处理减少的上下文。", keywords: "RTK PTC run_script token 统计 节省 用量 沙箱", items: []setting{
		{label: "编程式工具调用", keywords: "PTC run_script 沙箱"},
	}},
	{tab: "记忆", icon: "brain", snapshot: true, project: true, about: "管理长期记忆、检索与后台整理。", keywords: "记忆 memory 向量 embedding 模型 下载 索引 睡眠 整理 归档 自动检索 自动总结 清理", group: "助手", fields: []string{"memory"}, items: []setting{
		{label: "启用记忆", keywords: "memory 暂停"},
		{label: "自动检索记忆", keywords: "引用 召回 recall"},
		{label: "记忆来源", keywords: "MCP 服务器 外部"},
		{label: "查询重写", keywords: "搜索词 改写"},
		{label: "包含屏幕活动记忆", keywords: "召回 活动 隐私"},
		{label: "最大检索记忆数", keywords: "召回 数量"},
		{label: "相似度阈值", keywords: "召回 匹配 严格 宽松"},
		{label: "自动总结对话", keywords: "生成"},
		{label: "启用每日记忆整理", keywords: "睡眠 清理 归档 时间"},
		{label: "记忆工具模型", keywords: "整理"},
		{label: "嵌入模型", keywords: "向量 embedding 下载 索引"},
		{label: "添加记忆", keywords: "手动 新增"},
		{label: "搜索记忆", keywords: "查找"},
		{label: "记忆列表", keywords: "已保存的记忆 管理 编辑 删除 清空 屏幕活动"},
	}},
	{tab: "个人助手", icon: "smile", about: "主动问候、结果回报、你不在时能做的事和后台任务。", keywords: "个人助手 主对话 主动问候 check-in 提醒 打扰 后台 任务 回报 权限 发消息 邮件 付款 购买 预订 网页 浏览器 文件 personal assistant", items: []setting{
		{label: "主对话", keywords: "过去的主对话 切回"},
		{label: "主动问候", keywords: "check-in 提醒 打扰"},
		{label: "后台做完告诉我", keywords: "回报 结果"},
		{label: "安静时段", keywords: "勿扰 通知 静音"},
		{label: "回执表情"},
		{label: "你不在时", keywords: "权限 邮件 付款 购买 预订 审批"},
		{label: "主动偏好"},
		{label: "后台运行", keywords: "任务 停止"},
	}},
	{tab: "定时任务", icon: "calendar-clock", about: "查看、运行和管理各项目的定时任务。", keywords: "定时任务 自动化 automation cron 计划 定时 周期 提醒 运行记录"},
	{tab: "技能", icon: "wand", snapshot: true, project: true, wide: true, about: "管理可用技能、项目启用范围与自动技能提取。", keywords: "skill 导入 安装 版本 启用 自动技能提取 工具调用 阈值", group: "扩展能力", fields: []string{"skills"}, items: []setting{
		{label: "自动技能提取", keywords: "工具调用 阈值"},
	}},
	{tab: "MCP 服务器", icon: "server", project: true, wide: true, about: "连接外部工具与数据源。", keywords: "mcp 服务器 连接 授权 OAuth 工具"},
	{tab: "插件", icon: "puzzle", project: true, wide: true, about: "安装和管理扩展能力。", keywords: "plugin 市场 安装 启停 卸载"},
	{tab: "网络搜索", icon: "text-search", snapshot: true, project: true, about: "设置搜索来源与网页访问方式。", keywords: "搜索引擎 联网 Cookie 登录 结果 超时", fields: []string{"webSearch"}, items: []setting{
		{label: "选择搜索引擎", keywords: "Google Tavily"},
		{label: "可视化 Agent 浏览", keywords: "浏览器 窗口"},
		{label: "网站登录", keywords: "网页抓取 Cookie"},
	}},
	{tab: "浏览器", icon: "compass", about: "连接日常浏览器，管理扩展配对。", keywords: "Chrome 扩展 安装 配对 重新生成 撤销 连接", items: []setting{
		{label: "地址栏搜索引擎", keywords: "Google Bing"},
		{label: "默认使用无痕标签页", keywords: "隐私 incognito"},
		{label: "Agent 浏览器", keywords: "登录 导入"},
		{label: "Chrome 扩展", keywords: "安装 配对 连接"},
	}},
	{tab: "远程访问", icon: "remote", about: "开启手机连接，生成配对二维码，或连接另一台电脑上的项目。", keywords: "手机 iOS 扫码 二维码 配对 连接 中继 远程 设备名称 已配对设备 接力 主机", group: "这台电脑", items: []setting{
		{label: "允许手机连接", keywords: "iOS 接力"},
		{label: "设备名称", keywords: "电脑名称"},
		{label: "中继", keywords: "relay 服务器 地址"},
		{label: "连接其他电脑", keywords: "SSH 主机"},
		{label: "连接另一台电脑", keywords: "配对链接 远程桌面"},
	}},
	{tab: "Appshots", icon: "camera", about: "把应用截图与上下文放入聊天草稿。", keywords: "appshots 应用截图 双击 修饰键 Command Option Shift 快捷键 聊天 附件 辅助功能 权限", items: []setting{
		{label: "应用截图", keywords: "快捷键 双击 修饰键"},
	}},
	{tab: "Computer Use", icon: "pointer-click", about: "管理本机桌面控制、权限与实时预览。", keywords: "computer use 桌面 操控 截图 点击 输入 辅助功能 屏幕录制 画中画 PiP", items: []setting{
		{label: "控制状态", keywords: "桌面 画中画 PiP"},
	}},
	{tab: "Computer History", icon: "computer-history", snapshot: true, about: "查看本机屏幕与输入的本地采集历史，随时可清除。", keywords: "computer history 电脑历史 屏幕 截图 录制 OCR 采集 隐私 存储 排除 最近会话 网址 键盘 鼠标", fields: []string{"activity"}, items: []setting{
		{label: "启用 Computer History", keywords: "录制 采集 暂停"},
		{label: "macOS 权限", keywords: "屏幕录制 辅助功能"},
		{label: "不记录的应用", keywords: "排除 隐私"},
		{label: "最大存储（MB）", keywords: "配额 空间 容量"},
		{label: "输出目录", keywords: "路径 位置"},
		{label: "本地截图文字识别（OCR）", keywords: "文字"},
		{label: "全局键盘与鼠标监听", keywords: "输入 点击"},
		{label: "采集", keywords: "截图防抖 心跳 空闲 轮询 JPEG 质量 间隔"},
		{label: "OCR 语言", keywords: "识别 Vision"},
		{label: "脱敏规则", keywords: "正则 隐私 隐藏"},
		{label: "定期读取浏览器网址", keywords: "URL 隐私"},
		{label: "历史搜索与报告", keywords: "摘要 日报"},
		{label: "危险区", keywords: "清除 删除"},
	}},
	{tab: "隐私脱敏", project: true, icon: "shield-check", snapshot: true, about: "发送给模型厂商前遮掉密钥和个人信息。", keywords: "脱敏 隐私 masking 密钥 API Key 个人信息 邮箱 手机号 身份证 银行卡 占位符", group: "数据与隐私", fields: []string{"redaction"}, items: []setting{
		{label: "启用隐私脱敏", keywords: "masking 密钥 邮箱 手机号"},
		{label: "脱敏记录", keywords: "审计 请求"},
		{label: "规则试测", keywords: "测试"},
	}},
	{tab: "导入", icon: "import", about: "导入其他应用的模型设置、MCP 配置和会话。", keywords: "import 导入 同步 Claude Codex ChatGPT 会话 历史 模型 MCP", items: []setting{
		{label: "从其他 AI 应用导入", keywords: "Claude Codex ChatGPT"},
		{label: "保持导入同步", keywords: "自动同步"},
		{label: "导入历史"},
	}},
	{tab: "关于", icon: "info", about: "版本信息与项目链接。", keywords: "版本 更新 帮助", group: "其他"},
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
		"外观":               (*Center).appearancePage,
		"快捷键":              (*Center).shortcutsPage,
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
	}
}

// shortcutItems 让每个可以改键的操作都能从设置搜索里找到。
func shortcutItems() []setting {
	items := make([]setting, 0, len(kit.KeyActions))
	for _, action := range kit.KeyActions {
		items = append(items, setting{label: action.Label, keywords: "快捷键 " + action.Group})
	}
	return append(items, setting{label: "终端面板", keywords: "快捷键 固定 terminal"}, setting{label: "在设置里搜索", keywords: "快捷键 固定 斜杠"})
}
