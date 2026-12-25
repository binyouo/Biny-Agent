package app

import (
	"slices"
	"strings"
)

// slashItem 是「/」补全里的一条命令或技能。
type slashItem struct {
	Text, Description, Hint, Icon string
	Skill                         bool
	keywords                      string
}

var slashCommands = []slashItem{
	{Text: "/compact", Description: "压缩较早的对话历史，为当前任务释放上下文空间", Hint: "提示", Icon: "archive"},
	{Text: "/subagent", Description: "启动、查看、取消或列出子代理任务", Hint: "start | status | cancel | agents", Icon: "person"},
	{Text: "/goal", Description: "设置当前会话目标，持续执行直到完成或暂停", Hint: "目标 | show | set 目标 | pause | resume | clear", Icon: "pin"},
	{Text: "/review", Description: "让子代理审查当前工作区的变更和风险", Hint: "重点", Icon: "search"},
	{Text: "/undo", Description: "从 Biny 检查点恢复工作区文件", Hint: "checkpoint", Icon: "arrow-left"},
}

// commandNames 是 Host 接受的全部桌面命令，补全只列出常用的几条。
var commandNames = []string{
	"/compact", "/subagent", "/tasks", "/automation", "/goal", "/graph", "/capabilities", "/review", "/memories", "/memory", "/soul", "/undo",
}

// commandOf 返回文字开头的命令名，不是命令时为空。
func commandOf(text string) string {
	name, _, _ := strings.Cut(text, " ")
	if fields := strings.FieldsFunc(text, isBlank); len(fields) > 0 {
		name = fields[0]
	}
	if slices.Contains(commandNames, name) && strings.HasPrefix(text, name) {
		return name
	}
	return ""
}

// commandNeedsNoModel 表示没有配置模型时也能执行。
func commandNeedsNoModel(text string) bool {
	fields := strings.FieldsFunc(text, isBlank)
	switch {
	case len(fields) == 0:
		return false
	case fields[0] == "/memories":
		return true
	case fields[0] != "/goal" || len(fields) > 2:
		return false
	}
	return len(fields) == 1 || slices.Contains([]string{"show", "pause", "clear"}, strings.ToLower(fields[1]))
}

func slashItems(skills []catalogSkill) []slashItem {
	items := slices.Clone(slashCommands)
	for i := range items {
		items[i].keywords = strings.ToLower(items[i].Text + " " + items[i].Description)
	}
	seen := map[string]bool{}
	for _, skill := range skills {
		key := strings.ToLower(skill.Name)
		if seen[key] {
			continue
		}
		seen[key] = true
		text := "/skills:" + skill.Name
		items = append(items, slashItem{Text: text, Description: firstOf(skill.Description, "调用此技能处理当前任务"), Icon: "wand", Skill: true, keywords: strings.ToLower(text + " " + skill.Description)})
	}
	return items
}

// findSlash 找出光标处正在输入的命令，查询只取光标之前的部分。
func findSlash(text string, start, end int) (from, to int, query string, ok bool) {
	if start != end {
		return 0, 0, "", false
	}
	value := []rune(text)
	from, to, ok = wordAt(value, start, '/', "")
	if !ok {
		return 0, 0, "", false
	}
	return from, to, string(value[from+1 : start]), true
}

func filterSlash(items []slashItem, query string) []slashItem {
	query = strings.ToLower(query)
	var found []slashItem
	for _, item := range items {
		if strings.Contains(item.keywords, query) {
			found = append(found, item)
		}
	}
	return found
}
