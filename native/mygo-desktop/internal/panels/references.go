package panels

import (
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type references struct {
	p        *Panels
	project  string
	query    *ui.Signal[string]
	loading  *ui.Signal[bool]
	failure  *ui.Signal[string]
	found    *ui.Signal[[]Reference]
	selected *ui.Signal[*Reference]
	request  int
	retry    func()
}

func newReferences(p *Panels, project string) *references {
	return &references{p: p, project: project, query: ui.NewSignal(""), loading: ui.NewSignal(false), failure: ui.NewSignal(""), found: ui.NewSignalFunc[[]Reference](nil, nil), selected: ui.NewSignal[*Reference](nil)}
}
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
	if query == "" {
		return
	}
	id := r.begin(r.search)
	r.found.Set(nil)
	r.p.shell.Client.Invoke(func(found []Reference, err error) {
		if r.finish(id, err) {
			r.found.Set(found)
		}
	}, "referenceSearch", r.project, query)
}
func (r *references) choose(ref Reference) {
	id := r.begin(func() { r.choose(ref) })
	project := ref.ProjectID
	if project == "" {
		project = r.project
	}
	r.p.shell.Client.Invoke(func(value Reference, err error) {
		if r.finish(id, err) {
			if value.ProjectID == "" {
				value.ProjectID = project
			}
			r.selected.Set(&value)
		}
	}, "referenceResolve", project, ref.URI)
}
func (r *references) view() {
	toolbar(func() {
		kit.Icon("search", 14)
		ui.TextInput(r.query).OnSubmit(r.search).Label("查找引用").Placeholder("查找文件、记忆、技能等引用…").Style(kit.Grow, text12)
		textButton("", "查找", 26, r.search).Disabled(func() bool { return strings.TrimSpace(r.query.Get()) == "" })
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
			scroll(func() {
				content := item.Content
				if content == "" {
					content = "此引用没有可显示的内容。"
				}
				ui.Text(content).Selectable().PreserveSpaces().Style(text12, st.Width(st.Fill), st.LineHeight(1.6))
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
