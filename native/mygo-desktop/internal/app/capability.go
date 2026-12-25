package app

import (
	"encoding/json"
	"slices"
	"strings"
)

// capability 是工具或技能的选择：自动、全部，或一份名单。
type capability struct {
	Mode  string
	Names []string
}

func (c capability) equal(other capability) bool {
	return c.Mode == other.Mode && slices.Equal(c.Names, other.Names)
}

func (c capability) MarshalJSON() ([]byte, error) {
	if c.Mode != "" {
		return json.Marshal(c.Mode)
	}
	return json.Marshal(append([]string{}, c.Names...))
}

func (c *capability) UnmarshalJSON(body []byte) error {
	*c = capability{}
	if len(body) > 0 && body[0] == '"' {
		err := json.Unmarshal(body, &c.Mode)
		if c.Mode == "none" {
			c.Mode = ""
		}
		return err
	}
	return json.Unmarshal(body, &c.Names)
}

// defaultCapability 把设置里的默认值换成选择，「不使用」就是空名单。
func defaultCapability(mode string) capability {
	if mode == "none" {
		return capability{}
	}
	return capability{Mode: firstOf(mode, "auto")}
}

func (c capability) auto() bool { return c.Mode == "auto" }

func (c capability) has(name string) bool { return c.Mode == "all" || slices.Contains(c.Names, name) }

func (c capability) count(all []string) int {
	if c.Mode == "all" {
		return len(all)
	}
	return len(c.Names)
}

// with 批量勾选或取消，结果总是按菜单顺序排列的名单；菜单里已经没有的旧名称留在末尾。
func (c capability) with(names, all []string, add bool) capability {
	current := c.Names
	if c.Mode == "all" {
		current = all
	}
	chosen := map[string]bool{}
	for _, name := range current {
		chosen[name] = true
	}
	for _, name := range names {
		chosen[name] = add
	}
	next := []string{}
	for _, name := range slices.Concat(all, current, names) {
		if chosen[name] {
			next = append(next, name)
			chosen[name] = false
		}
	}
	return capability{Names: next}
}

// toggle 勾选或取消一项。自动模式下只保留刚勾选的这一项。
func (c capability) toggle(name string, all []string) capability {
	if c.auto() {
		return capability{Names: []string{name}}
	}
	return c.with([]string{name}, all, !c.has(name))
}

// groupState 是一组的勾选状态：all、some 或 none。
func (c capability) groupState(names []string) string {
	selected := 0
	for _, name := range names {
		if c.has(name) {
			selected++
		}
	}
	switch selected {
	case 0:
		return "none"
	case len(names):
		return "all"
	}
	return "some"
}

// toolSelection 是会话保存的工具选择。
type toolSelection struct {
	Tools      capability `json:"tools"`
	MCPServers []string   `json:"mcpServers"`
	Layout     string     `json:"layout,omitempty"`
}

// saved 是写给后台的形式，服务器列表不能为空值。
func (t toolSelection) saved() toolSelection {
	if t.MCPServers == nil {
		t.MCPServers = []string{}
	}
	return t
}

func (t toolSelection) equal(other toolSelection) bool {
	return t.Tools.equal(other.Tools) && slices.Equal(t.MCPServers, other.MCPServers) && t.Layout == other.Layout
}

// count 是按钮上的数字：已选工具加已开启的 MCP 服务器，自动时为 0。
func (t toolSelection) count(all []string) int {
	if t.Tools.auto() {
		return 0
	}
	return t.Tools.count(all) + len(t.MCPServers)
}

// withServers 开关 MCP 服务器，关闭时一并取消它的工具。
func (t toolSelection) withServers(servers []string, enabled bool, catalog composerCatalog) toolSelection {
	all := catalog.toolNames(t.MCPServers)
	next := slices.Clone(t.MCPServers)
	var tools []string
	for _, server := range servers {
		next = slices.DeleteFunc(next, func(name string) bool { return name == server })
		if enabled {
			next = append(next, server)
		}
		tools = append(tools, catalog.serverTools(server)...)
	}
	if !enabled && !t.Tools.auto() && len(tools) > 0 {
		t.Tools = t.Tools.with(tools, all, false)
	}
	t.MCPServers = append([]string{}, next...)
	return t
}

// 以下对应适配器的 composer.catalog，顺序就是菜单顺序。
type catalogTool struct {
	Name   string `json:"name"`
	Label  string `json:"label"`
	Detail string `json:"detail"`
	Group  string `json:"group"`
	Server string `json:"server"`
}

type catalogSkill struct {
	Ref         string `json:"ref"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Group       string `json:"group"`
	Badge       string `json:"badge"`
}

type composerCatalog struct {
	Tools  []catalogTool  `json:"tools"`
	Skills []catalogSkill `json:"skills"`
}

func (c composerCatalog) serverTools(server string) []string {
	var names []string
	for _, tool := range c.Tools {
		if tool.Server == server && server != "" {
			names = append(names, tool.Name)
		}
	}
	return names
}

// toolNames 是菜单中可选的全部工具，已开启的 MCP 服务器跟在内置工具后面。
func (c composerCatalog) toolNames(servers []string) []string {
	var names []string
	for _, tool := range c.Tools {
		if tool.Server == "" {
			names = append(names, tool.Name)
		}
	}
	for _, server := range servers {
		names = append(names, c.serverTools(server)...)
	}
	return names
}

func (c composerCatalog) skillRefs() []string {
	var refs []string
	for _, skill := range c.Skills {
		refs = append(refs, skill.Ref)
	}
	return refs
}

type menuEntry struct{ Name, Label, Detail, Badge string }

type menuGroup struct {
	Key, Label, Icon string
	MCP              bool
	Entries          []menuEntry
}

func (g menuGroup) names() []string {
	names := make([]string, len(g.Entries))
	for i, entry := range g.Entries {
		names[i] = entry.Name
	}
	return names
}

var toolGroups = []menuGroup{
	{Key: "web", Label: "网络与搜索", Icon: "globe"}, {Key: "workspace", Label: "项目与文件", Icon: "folder-open"},
	{Key: "shell", Label: "Shell 与进程", Icon: "terminal"}, {Key: "planning", Label: "规划与指令", Icon: "list-todo"},
}

var skillGroups = []menuGroup{
	{Key: "bundled", Label: "内置技能", Icon: "package"}, {Key: "personal", Label: "个人技能", Icon: "person"}, {Key: "claudeCode", Label: "Claude Code 技能", Icon: "terminal"},
	{Key: "codex", Label: "Codex CLI 技能", Icon: "terminal"}, {Key: "marketplace", Label: "应用商店技能", Icon: "store"}, {Key: "project", Label: "项目技能", Icon: "folder-git"},
	{Key: "external", Label: "外部 Agent 技能", Icon: "wand"},
}

func matches(query string, parts ...string) bool {
	return query == "" || strings.Contains(strings.ToLower(strings.Join(parts, " ")), query)
}

// toolMenu 是工具页签的分组，没有匹配项的分组不显示。
func (c composerCatalog) toolMenu(servers []string, query string) []menuGroup {
	groups := slices.Clone(toolGroups)
	for _, server := range servers {
		groups = append(groups, menuGroup{Key: "mcp:" + server, Label: server, Icon: "server", MCP: true})
	}
	for i := range groups {
		group := &groups[i]
		for _, tool := range c.Tools {
			mine := tool.Group == group.Key
			if group.MCP {
				mine = "mcp:"+tool.Server == group.Key
			}
			extra := tool.Name
			if group.MCP {
				extra = tool.Server
			}
			if mine && matches(query, tool.Label, tool.Detail, extra) {
				group.Entries = append(group.Entries, menuEntry{Name: tool.Name, Label: tool.Label, Detail: tool.Detail})
			}
		}
	}
	return slices.DeleteFunc(groups, func(g menuGroup) bool { return len(g.Entries) == 0 })
}

func (c composerCatalog) skillMenu(query string) []menuGroup {
	groups := slices.Clone(skillGroups)
	for i := range groups {
		for _, skill := range c.Skills {
			detail := firstOf(skill.Description, "暂无描述")
			if skill.Group == groups[i].Key && matches(query, skill.Name, detail) {
				groups[i].Entries = append(groups[i].Entries, menuEntry{Name: skill.Ref, Label: skill.Name, Detail: detail, Badge: skill.Badge})
			}
		}
	}
	return slices.DeleteFunc(groups, func(g menuGroup) bool { return len(g.Entries) == 0 })
}

// toolIcon 是紧凑布局里每个工具的图标。
func toolIcon(name, fallback string) string {
	switch name {
	case "WebSearch":
		return "search"
	case "WebFetch":
		return "globe"
	case "Glob":
		return "folder-open"
	case "Grep":
		return "text-search"
	case "Read":
		return "file-text"
	case "Edit", "apply_patch":
		return "file-pen"
	case "Write":
		return "file"
	case "Bash":
		return "terminal"
	case "ProcessStatus":
		return "activity"
	case "KillShell":
		return "stop"
	case "Task":
		return "bot"
	case "Skill":
		return "wand"
	case "WidgetRenderer":
		return "chart"
	}
	return fallback
}
