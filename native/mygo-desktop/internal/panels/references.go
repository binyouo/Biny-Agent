package panels

import (
	"strings"
	"unicode/utf16"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type references struct {
	p           *Panels
	project     string
	query, kind *ui.Signal[string]
	kinds       *ui.Signal[[]kit.SelectOption]
	loading     *ui.Signal[bool]
	failure     *ui.Signal[string]
	found       *ui.Signal[[]Reference]
	selected    *ui.Signal[*Reference]
	request     int
	retry       func()
}

func newReferences(p *Panels, project string) *references {
	return &references{p: p, project: project, query: ui.NewSignal(""), kind: ui.NewSignal(""), kinds: ui.NewSignalFunc[[]kit.SelectOption]([]kit.SelectOption{{Label: "全部类型"}}, nil), loading: ui.NewSignal(false), failure: ui.NewSignal(""), found: ui.NewSignalFunc[[]Reference](nil, nil), selected: ui.NewSignal[*Reference](nil)}
}

// at 是文件引用所在的目录。同一个会话可能稍后才换到自己的工作树，用的时候再取。
func (r *references) at() checkout { return r.p.scope.Peek().checkout }

func (r *references) begin(retry func()) int {
	r.request++
	r.retry = retry
	r.failure.Set("")
	r.loading.Set(true)
	r.selected.Set(nil)
	return r.request
}
func (r *references) finish(id int, err error) bool {
	if id != r.request || r.p.scope.Peek().references != r {
		return false
	}
	r.loading.Set(false)
	if err != nil {
		r.failure.Set(err.Error())
		return false
	}
	return true
}
func (r *references) search() {
	query := strings.TrimSpace(r.query.Peek())
	var kind any
	if r.kind.Peek() != "" {
		kind = r.kind.Peek()
	}
	var zone any
	if r.p.SearchZone != nil {
		zone = r.p.SearchZone()
	}
	id := r.begin(r.search)
	r.found.Set(nil)
	r.p.shell.Client.Invoke(func(found []Reference, err error) {
		if r.finish(id, err) {
			r.found.Set(found)
		}
	}, "referenceSearch", r.at().args(query, kind, zone, nil)...)
}
func (r *references) choose(ref Reference) {
	id := r.begin(func() { r.choose(ref) })
	project := ref.ProjectID
	if project == "" {
		project = r.project
	}
	at := checkout{project: project}
	if project == r.project {
		at = r.at()
	}
	r.p.shell.Client.Invoke(func(value Reference, err error) {
		if r.finish(id, err) {
			if value.ProjectID == "" {
				value.ProjectID = project
			}
			r.selected.Set(&value)
		}
	}, "referenceResolve", at.args(ref.URI)...)
}
func (r *references) view() {
	if len(r.kinds.Peek()) == 1 {
		r.p.shell.Client.Invoke(func(kinds []struct{ Kind, Label string }, err error) {
			if err != nil || r.p.scope.Peek().references != r {
				return
			}
			items := []kit.SelectOption{{Label: "全部类型"}}
			for _, entry := range kinds {
				items = append(items, kit.SelectOption{Value: entry.Kind, Label: entry.Label})
			}
			r.kinds.Set(items)
		}, "referenceKinds")
	}
	toolbar(func() {
		kit.Select("引用类型", r.kinds.Get, r.kind.Get, func(kind string) { r.kind.Set(kind); r.search() }).Style(st.Width(106), st.Height(26), text12)
		ui.TextInput(r.query).OnSubmit(r.search).Label("查找引用").Placeholder("查找文件、记忆、技能等引用…").Style(kit.Grow, text12)
		textButton("", "查找", 26, r.search)
	})
	ui.Dynamic(func() {
		if r.loading.Get() {
			progress("正在读取引用…")
			return
		}
		if r.failure.Get() != "" {
			errorBox(r.failure.Get, "重试", r.retry)
			return
		}
		if item := r.selected.Get(); item != nil {
			selection := ui.NewSignal(snippetRange{})
			busy := ui.NewSignal(false)
			message := ui.NewSignal("")
			toolbar(func() {
				if r.found.Peek() != nil {
					toolButton("arrow-left", 24, 14, "返回引用列表", func() { r.selected.Set(nil) })
				}
				ui.Text(item.Label).Style(kit.Grow, st.SingleLine(true), st.TextColor(kit.Text))
				ui.Text(kit.ReferenceInfo(item.Kind).Label).Style(text11)
				copyButton(24, 14, "复制引用链接", func() string { return item.URI })
				if r.p.AttachReference != nil {
					textButton("add", "加入对话", 26, func() { r.p.AttachReference(*item) })
				}
			})
			toolbar(func() {
				if r.p.OpenSource != nil && (item.Kind == "date" || item.ThreadID != "" || item.Kind == "file" || item.Kind == "project") {
					label := "打开原文"
					if item.Kind == "date" {
						label = "日期详情"
					}
					textButton("arrow-right", label, 26, func() { r.p.OpenSource(*item) })
				}
				if r.p.Backlinks != nil {
					textButton("network", "查看引用来源", 26, func() { r.p.Backlinks(*item) })
				}
			})
			ui.Show(func() bool { return selection.Get().end > 0 }, func() {
				toolbar(func() {
					textButton("add", "引用所选文字", 26, func() {
						span := selection.Peek()
						if span.end-span.start > 4000 {
							message.Set("摘录不能超过 4000 个字符")
							return
						}
						busy.Set(true)
						message.Set("")
						r.p.shell.Client.Invoke(func(ref Reference, err error) {
							if r.p.scope.Peek().references != r || r.selected.Peek() != item {
								return
							}
							busy.Set(false)
							if err != nil {
								message.Set(err.Error())
								return
							}
							if ref.Content != span.quote {
								message.Set("消息已更改，请重新打开后选取。")
								return
							}
							r.p.AttachReference(ref)
						}, "referenceCaptureSnippet", item.ProjectID, item.URI, span.start, span.end)
					}).Disabled(busy)
				})
			})
			kit.ErrorText(message)
			scroll(func() {
				content := item.Content
				if content == "" {
					content = "此引用没有可显示的内容。"
				}
				box := ui.Column().Selectable().Style(st.Width(st.Fill)).Children(func() {
					ui.Text(content).PreserveSpaces().Style(text12, st.Width(st.Fill), st.LineHeight(1.6))
				})
				if item.Truncated {
					ui.Text("文件较长，仅显示开头部分。").Style(text11, st.TextColor(kit.Tertiary))
				}
				if item.Kind == "message" && item.Content != "" && r.p.AttachReference != nil {
					ui.Watch(func() snippetRange {
						parts := box.SelectedTexts()
						if box.Selecting() || len(parts) != 1 || parts[0].Text != content {
							return snippetRange{}
						}
						return selectedRange(parts[0])
					}, func(span, _ snippetRange) { selection.Set(span) })
				}
			}).Style(st.Padding(14))
			return
		}
		found := r.found.Get()
		if found == nil {
			emptyState("search", "选择要查看的引用", "查找本地对象，查看其内容或功能用法。", nil)
			return
		}
		if len(found) == 0 {
			emptyState("search", "没有匹配的引用", "试试其他名称。", nil)
			return
		}
		scroll(func() {
			for _, item := range found {
				ui.ButtonBase().Label(item.Label).OnClick(func() { r.choose(item) }).Style(st.Width(st.Fill), st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(8), st.Radius(8), st.Padding(10), hoverFill).Children(func() {
					ui.Text(item.Label).Style(kit.Grow, st.SingleLine(true))
					ui.Text(kit.ReferenceInfo(item.Kind).Label).Style(st.TextColor(kit.Tertiary), text11)
				})
			}
		}).Style(st.Padding(6))
	})
}

// MyGo 的选区按 rune 编号，引用服务按 JavaScript UTF-16 码元截取。
// 保留位置而非按文字反查，这样原文出现两次时也能摘录第二处。
type snippetRange struct {
	start, end int
	quote      string
}

func selectedRange(part ui.SelectedText) snippetRange {
	text := []rune(part.Text)
	if part.Start < 0 || part.End > len(text) || part.End <= part.Start {
		return snippetRange{}
	}
	start := len(utf16.Encode(text[:part.Start]))
	quote := text[part.Start:part.End]
	return snippetRange{start, start + len(utf16.Encode(quote)), string(quote)}
}
