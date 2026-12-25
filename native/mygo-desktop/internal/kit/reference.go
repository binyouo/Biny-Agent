package kit

type ReferenceKind struct{ Kind, Label, Icon string }

var referenceKinds = []ReferenceKind{
	{"date", "日期", "calendar"}, {"project", "项目", "folder"}, {"file", "文件", "file"}, {"thread", "会话", "message"}, {"message", "消息", "message"},
	{"memory", "记忆", "brain"}, {"snippet", "片段", "quote"}, {"scratch", "临时引用", "file-text"}, {"skill", "技能", "wand"}, {"agent", "子代理", "person"},
	{"mcp", "MCP", "plug"}, {"model", "模型", "cpu"}, {"provider", "服务商", "server"}, {"tool", "工具", "wrench"}, {"tool-call", "工具调用", "wrench"},
	{"task", "任务", "check"}, {"cron", "定时任务", "timer"}, {"plan", "计划", "list-tree"},
}

// ReferenceInfo 供输入框、反向引用和检查器共用。未知类型保留原名，Kind 为空。
func ReferenceInfo(kind string) ReferenceKind {
	for _, info := range referenceKinds {
		if info.Kind == kind {
			return info
		}
	}
	return ReferenceKind{"", kind, "file"}
}
