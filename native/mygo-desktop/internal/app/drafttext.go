package app

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
)

// refToken 是草稿里的一处引用，位置按字符计。画面上只显示 @名称，发送时还原成带地址的写法。
type refToken struct {
	Start, End                  int
	Label, URI, Kind, ProjectID string
}

// draftText 是输入框文字和其中的引用。
type draftText struct {
	Value  string
	Tokens []refToken
}

func (d draftText) equal(other draftText) bool {
	return d.Value == other.Value && slices.Equal(d.Tokens, other.Tokens)
}

type draftStep struct{ before, after draftText }

// reference 是引用搜索返回的一项。
type reference struct {
	Kind      string `json:"kind"`
	Label     string `json:"label"`
	URI       string `json:"uri"`
	Content   string `json:"content"`
	ProjectID string `json:"projectId"`
}

type referenceKind struct{ kind, label, icon string }

var referenceKinds = []referenceKind{
	{"date", "日期", "calendar"}, {"project", "项目", "folder"}, {"file", "文件", "file"}, {"thread", "会话", "message"}, {"message", "消息", "message"},
	{"memory", "记忆", "brain"}, {"snippet", "片段", "quote"}, {"scratch", "临时引用", "file-text"}, {"skill", "技能", "wand"}, {"agent", "子代理", "person"},
	{"mcp", "MCP", "plug"}, {"model", "模型", "cpu"}, {"provider", "服务商", "server"}, {"tool", "工具", "wrench"}, {"tool-call", "工具调用", "wrench"},
	{"task", "任务", "check"}, {"cron", "定时任务", "timer"}, {"plan", "计划", "list-tree"},
}

// referenceAliases 是 @ 后面可以写的种类名称，顺序决定建议的先后。
var referenceAliases = []struct{ alias, kind string }{
	{"日期", "date"}, {"date", "date"}, {"项目", "project"}, {"project", "project"}, {"文件", "file"}, {"file", "file"},
	{"会话", "thread"}, {"thread", "thread"}, {"消息", "message"}, {"message", "message"}, {"记忆", "memory"}, {"memory", "memory"},
	{"片段", "snippet"}, {"snippet", "snippet"}, {"临时引用", "scratch"}, {"scratch", "scratch"},
	{"技能", "skill"}, {"skill", "skill"}, {"子代理", "agent"}, {"智能体", "agent"}, {"agent", "agent"}, {"mcp", "mcp"}, {"模型", "model"}, {"model", "model"}, {"服务商", "provider"}, {"provider", "provider"},
	{"工具", "tool"}, {"tool", "tool"}, {"工具调用", "tool-call"}, {"tool-call", "tool-call"}, {"call", "tool-call"}, {"任务", "task"}, {"task", "task"}, {"定时任务", "cron"}, {"cron", "cron"},
	{"计划", "plan"}, {"plan", "plan"},
}

func kindInfo(kind string) referenceKind {
	for _, info := range referenceKinds {
		if info.kind == kind {
			return info
		}
	}
	return referenceKind{kind, kind, "file"}
}

func kindOfAlias(alias string) string {
	for _, entry := range referenceAliases {
		if entry.alias == alias {
			return entry.kind
		}
	}
	return ""
}

// suggestKinds 列出以 text 开头的种类。
func suggestKinds(text string) []string {
	prefix := strings.ToLower(strings.TrimSpace(text))
	if prefix == "" {
		return nil
	}
	var found []string
	for _, entry := range referenceAliases {
		if strings.HasPrefix(entry.alias, prefix) && !slices.Contains(found, entry.kind) {
			found = append(found, entry.kind)
		}
	}
	return found
}

// name 是文件引用的文件名，其他种类原样显示。
func (r reference) name() string {
	if r.Kind == "file" {
		return r.Label[strings.LastIndex(r.Label, "/")+1:]
	}
	return r.Label
}

func isBlank(r rune) bool { return unicode.IsSpace(r) || r == '\ufeff' }

func trimmed(text string) string { return strings.TrimFunc(text, isBlank) }

// wordAt 找出光标所在、以 mark 开头的一段。mark 必须在行首或空白之后，stop 里的字符让它失效。
func wordAt(value []rune, at int, mark rune, stop string) (start, end int, ok bool) {
	if at < 0 || at > len(value) {
		return 0, 0, false
	}
	start = at
	for start > 0 && !isBlank(value[start-1]) && value[start-1] != mark {
		start--
	}
	if start == 0 || value[start-1] != mark || start > 1 && !isBlank(value[start-2]) {
		return 0, 0, false
	}
	start--
	end = at
	for end < len(value) && !isBlank(value[end]) {
		if value[end] == mark || strings.ContainsRune(stop, value[end]) {
			return 0, 0, false
		}
		end++
	}
	return start, end, true
}

// mention 是光标处正在输入的引用。
type mention struct {
	Start, End           int
	Query, Kind, Unknown string
}

func (m mention) key() string { return fmt.Sprintf("%d:%d:%s", m.Start, m.End, m.Query) }

func findMention(d draftText, start, end int) (mention, bool) {
	value := []rune(d.Value)
	if start != end {
		return mention{}, false
	}
	from, to, ok := wordAt(value, start, '@', "(")
	if !ok || start > from+1 && value[from+1] == '[' {
		return mention{}, false
	}
	for _, token := range d.Tokens {
		if token.Start == from && token.End >= start && token.in(value) {
			return mention{}, false
		}
	}
	text := string(value[from+1 : to])
	found := mention{Start: from, End: to, Query: text}
	if colon := strings.IndexAny(text, ":："); colon >= 0 {
		prefix := text[:colon]
		_, rest, _ := strings.Cut(strings.Replace(text[colon:], "：", ":", 1), ":")
		found.Query, found.Kind = rest, kindOfAlias(strings.ToLower(prefix))
		if found.Kind == "" {
			found.Unknown = prefix
		}
	}
	return found, true
}

func (t refToken) in(value []rune) bool {
	return t.Start >= 0 && t.End <= len(value) && t.Start < t.End && string(value[t.Start:t.End]) == "@"+t.Label
}

// live 只保留仍与文字一致的引用。
func (d draftText) live() []refToken {
	value := []rune(d.Value)
	return slices.DeleteFunc(slices.Clone(d.Tokens), func(t refToken) bool { return !t.in(value) })
}

// carry 把引用位置带到修改后的文字上，被改动碰到的引用变回普通文字。
func carry(before draftText, after string) []refToken {
	old, now := []rune(before.Value), []rune(after)
	prefix := 0
	for prefix < len(old) && prefix < len(now) && old[prefix] == now[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(old)-prefix && suffix < len(now)-prefix && old[len(old)-1-suffix] == now[len(now)-1-suffix] {
		suffix++
	}
	changed, delta := len(old)-suffix, len(now)-len(old)
	var kept []refToken
	for _, token := range before.live() {
		switch {
		case token.End <= prefix:
		case token.Start >= changed:
			token.Start, token.End = token.Start+delta, token.End+delta
		default:
			continue
		}
		if token.in(now) {
			kept = append(kept, token)
		}
	}
	return kept
}

// uniqueLabel 让指向不同内容的同名引用可以区分。
func uniqueLabel(label, uri string, tokens []refToken) string {
	if !slices.ContainsFunc(tokens, func(t refToken) bool { return t.Label == label && t.URI != uri }) {
		return label
	}
	runes := []rune(label)
	for suffix := 2; ; suffix++ {
		ending := fmt.Sprintf(" %d", suffix)
		candidate := string(runes[:min(len(runes), 80-len(ending))]) + ending
		if !slices.ContainsFunc(tokens, func(t refToken) bool { return t.Label == candidate }) {
			return candidate
		}
	}
}

var referenceURI = regexp.MustCompile(`^biny://[^\s()]+$`)

// insertReference 用引用替换 start 到 end 的文字，返回新草稿和光标位置。
func insertReference(d draftText, start, end int, r reference) (draftText, int, bool) {
	if !referenceURI.MatchString(r.URI) {
		return d, end, false
	}
	value := []rune(d.Value)
	label := []rune(strings.Join(strings.FieldsFunc(strings.ReplaceAll(r.Label, "]", " "), isBlank), " "))
	tokens := d.live()
	name := uniqueLabel(firstOf(strings.TrimSpace(string(label[:min(len(label), 80)])), "引用"), r.URI, tokens)
	text := []rune("@" + name)
	suffix := value[end:]
	spacer := " "
	if len(suffix) > 0 && isBlank(suffix[0]) {
		spacer = ""
	}
	next := string(value[:start]) + string(text) + spacer + string(suffix)
	tokens = append(carry(draftText{d.Value, tokens}, next), refToken{Start: start, End: start + len(text), Label: name, URI: r.URI, Kind: r.Kind, ProjectID: r.ProjectID})
	sortTokens(tokens)
	return draftText{next, tokens}, start + len(text) + len(spacer), true
}

func sortTokens(tokens []refToken) {
	slices.SortFunc(tokens, func(a, b refToken) int { return a.Start - b.Start })
}

// materialize 把引用写成 @[名称](地址)，用于发送和保存。
func (d draftText) materialize() string {
	value := []rune(d.Value)
	var b strings.Builder
	at := 0
	for _, token := range d.live() {
		if token.Start < at {
			continue
		}
		b.WriteString(string(value[at:token.Start]))
		fmt.Fprintf(&b, "@[%s](%s)", token.Label, token.URI)
		at = token.End
	}
	b.WriteString(string(value[at:]))
	return b.String()
}

var (
	writtenReference = regexp.MustCompile(`@\[([^\]\n]{1,80})\]\((biny://[^\s)]+)\)`)
	uriKind          = regexp.MustCompile(`^biny://([^/]+)/`)
	uriMessage       = regexp.MustCompile(`/message/[^/]+$`)
	uriTool          = regexp.MustCompile(`/tool/[^/]+$`)
)

func kindOfURI(uri string) string {
	match := uriKind.FindStringSubmatch(uri)
	if match == nil {
		return ""
	}
	if match[1] == "thread" {
		switch {
		case uriMessage.MatchString(uri):
			return "message"
		case uriTool.MatchString(uri):
			return "tool-call"
		}
	}
	if slices.ContainsFunc(referenceKinds, func(k referenceKind) bool { return k.kind == match[1] }) {
		return match[1]
	}
	return ""
}

// normalize 把 @[名称](地址) 换成 @名称，并登记为引用。
func normalize(value string, tokens []refToken) draftText {
	current := draftText{value, tokens}
	matches := writtenReference.FindAllStringSubmatchIndex(value, -1)
	for _, m := range slices.Backward(matches) {
		label, uri := value[m[2]:m[3]], value[m[4]:m[5]]
		kind := kindOfURI(uri)
		if kind == "" {
			continue
		}
		// 从后往前替换，前面的字节位置始终有效。
		active := current.live()
		name := uniqueLabel(label, uri, active)
		next := current.Value[:m[0]] + "@" + name + current.Value[m[1]:]
		start := len([]rune(current.Value[:m[0]]))
		tokens := append(carry(draftText{current.Value, active}, next), refToken{Start: start, End: start + 1 + len([]rune(name)), Label: name, URI: uri, Kind: kind})
		sortTokens(tokens)
		current = draftText{next, tokens}
	}
	return current
}

// skillToken 是文字里的一处 /skills:名称。
type skillToken struct {
	Start, End int
	Name       string
}

func skillTokens(text string, known func(string) bool) []skillToken {
	const mark = "/skills:"
	value := []rune(text)
	var found []skillToken
	for start := 0; start < len(value); {
		end := start
		for end < len(value) && !isBlank(value[end]) {
			end++
		}
		if word := string(value[start:end]); strings.HasPrefix(word, mark) && known(word[len(mark):]) {
			found = append(found, skillToken{start, end, word[len(mark):]})
		}
		start = end + 1
	}
	return found
}

// tokenDeletion 让退格和删除键一次移除整个引用或技能，连同后面的一个空格。
func tokenDeletion(value []rune, at int, backward bool, start, end int) (int, int, bool) {
	after := end
	if end < len(value) && value[end] == ' ' {
		after++
	}
	switch {
	case backward && (at == end || at == after):
		return start, at, true
	case !backward && at == start:
		return start, after, true
	}
	return 0, 0, false
}
