package settings

import (
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// Hooks 连接设置中心与主窗口。读取函数会跟随变化更新，每一项都可以为空。
type Hooks struct {
	Shared       bool
	OpenBrowser  func()
	ClearBrowser func(string)
	// Workspace 是当前项目，没有打开项目时第二个值为 false。
	Workspace func() (desk.Workspace, bool)
	// SessionID 是当前会话，SessionRunning 表示它正在执行任务，TasksRunning 表示有任何会话在执行任务。
	SessionID      func() string
	SessionRunning func() bool
	TasksRunning   func() bool
	// Projects 是全部项目，PersonalProjectID 是个人助手工作区对应的项目。
	Projects          func() []desk.Project
	PersonalProjectID func() string
	// Appearance 是当前主题和字体，Version 是应用版本，QuickChat 是快速对话的原始设置。
	Appearance func() desk.Appearance
	Version    func() string
	QuickChat  func() json.RawMessage
	// Committed 在设置写入后收到完整快照。scope 为 models、model-config、preferences、settings 或空，applied 是写入的字段。
	Committed func(snapshot json.RawMessage, scope string, applied []string)
	// CapabilitiesChanged 在技能或工具变化后调用，scope 为 skills、tools 或 all。
	CapabilitiesChanged func(scope, projectID string)
	QuickChatChanged    func(json.RawMessage)
	PersonalMainChanged func(desk.SessionRef)
	// OpenProject、OpenSession、OpenWorkspace 在设置关闭后调用。
	OpenProject   func()
	OpenSession   func(desk.SessionRef)
	OpenWorkspace func(desk.Workspace)
}

func (h *Hooks) workspace() (desk.Workspace, bool) {
	if h.Workspace == nil {
		return desk.Workspace{}, false
	}
	return h.Workspace()
}

func (h *Hooks) project() string {
	if workspace, ok := h.workspace(); ok {
		return workspace.Project.ID
	}
	return ""
}

func (h *Hooks) appearance() desk.Appearance {
	if h.Appearance == nil {
		return desk.Appearance{Theme: "system", Font: desk.FontPreference{Family: "system", Size: 13}}
	}
	return h.Appearance()
}

func (h *Hooks) running() bool { return h.SessionRunning != nil && h.SessionRunning() }

func (h *Hooks) projects() []desk.Project {
	if h.Projects == nil {
		return nil
	}
	return h.Projects()
}

func (h *Hooks) committed(snapshot doc, scope string, applied []string) {
	if h.Committed == nil {
		return
	}
	if body, err := json.Marshal(snapshot); err == nil {
		h.Committed(body, scope, applied)
	}
}

func (h *Hooks) capabilities(scope, project string) {
	if h.CapabilitiesChanged != nil {
		h.CapabilitiesChanged(scope, project)
	}
}

func read[T any](fn func() T) T {
	if fn == nil {
		var zero T
		return zero
	}
	return fn()
}

// Center 是设置中心。状态在关闭后保留，再次打开回到上次的页面。
type Center struct {
	desk.Shell
	hooks     Hooks
	draft     *draft
	mcpEditor *ui.Signal[*mcpEditor]

	open *ui.Signal[bool]
	tab  *ui.Signal[string]
	// panel 是当前打开的设置窗口，截图时据此定位。
	panel ui.Element
	// query 是设置搜索，chosen 是键盘选中的结果。
	query  *ui.Signal[string]
	chosen *ui.Signal[int]
	toast  *ui.Signal[toast]
	asking *ui.Signal[*question]
	scroll *ui.ScrollState
	title  ui.Element
	closed func(bool)
	kept   map[string]any
	// importsVersion、remoteVersion 在适配器推送后递增，对应页面据此重新读取。
	importsVersion, remoteVersion *ui.Signal[int]
	// remoteLink 是外部链接带来的配对地址，只预填，由用户决定是否连接。
	remoteLink *ui.Signal[string]
}

// question 是一次确认。no 在取消时执行，可以为空。
type question struct {
	title, text, action string
	plain               bool
	yes, no             func()
}

// New 创建设置中心。View 需要在窗口视图里调用一次。
func New(shell desk.Shell, hooks Hooks) *Center {
	c := &Center{
		Shell: shell, hooks: hooks, mcpEditor: ui.NewSignal[*mcpEditor](nil), open: ui.NewSignal(false), tab: ui.NewSignal(pages[0].tab), query: ui.NewSignal(""), chosen: ui.NewSignal(0),
		toast: ui.NewSignal(toast{}), asking: ui.NewSignal[*question](nil), scroll: ui.NewScrollState(), kept: map[string]any{},
		importsVersion: ui.NewSignal(0), remoteVersion: ui.NewSignal(0), remoteLink: ui.NewSignal(""),
	}
	c.draft = newDraft(shell.Client, &c.hooks, shell.Fail)
	shell.Client.On("applicationImportsChanged", func(change doc) {
		c.importsVersion.Set(c.importsVersion.Peek() + 1)
		if c.open.Peek() && yes(change, "settingsChanged") {
			c.draft.reload()
		}
	})
	shell.Client.On("remoteAccessChanged", func(doc) {
		c.remoteVersion.Set(c.remoteVersion.Peek() + 1)
	})
	return c
}

// after 在界面线程延迟执行，返回取消函数。
func after(client *desk.Client, wait time.Duration, fn func()) (cancel func()) {
	timer := time.AfterFunc(wait, func() { client.Post(fn) })
	return func() { timer.Stop() }
}

// IsOpen 表示设置中心正在显示。
func (c *Center) IsOpen() bool { return c.open.Get() }

// Open 打开设置中心。tab 为空时回到上次的页面，没有这个页面时打开「通用」。
func (c *Center) Open(tab string) {
	c.toast.Set(toast{})
	if tab != "" {
		c.query.Set("")
		c.chosen.Set(0)
		c.tab.Set(pageOf(tab).tab)
	}
	c.open.Set(true)
	c.enter()
	if ui.Untrack(func() bool { workspace, ok := c.hooks.workspace(); return ok && workspace.RequiresModel }) {
		c.Fail(errors.New("当前没有可用于运行任务的模型。连接可用模型后，聊天与模型相关功能会自动恢复。"))
	}
}

// enter 让草稿跟上当前的项目、会话和页面。
func (c *Center) enter() {
	project, session := ui.Untrack(c.hooks.project), ""
	if c.hooks.SessionID != nil {
		session = ui.Untrack(c.hooks.SessionID)
	}
	if project != c.draft.project {
		clear(c.kept)
		c.mcpEditor.Set(nil)
	}
	c.draft.use(project, session)
	page := pageOf(c.tab.Peek())
	open := c.open.Peek()
	c.draft.show(open, open && page.snapshot && (project != "" || page.tab == "Computer History"))
}

// choose 切换页面。离开模型页前先写完正在编辑的内容。
func (c *Center) choose(tab string) { c.chooseThen(tab, nil) }

func (c *Center) chooseThen(tab string, done func()) {
	current := c.tab.Peek()
	if tab == current {
		return
	}
	move := func() {
		c.tab.Set(tab)
		c.toast.Set(toast{})
		c.scroll.ScrollTo(0, 0)
		c.enter()
		if done != nil {
			done()
		}
	}
	if current == "模型" && (c.draft.pendingEdits.Peek() || c.draft.state.Peek() == saving && !c.draft.selecting.Peek()) {
		c.settle(move)
		return
	}
	move()
}

// settle 先写完正在编辑的密钥和地址再继续。写不进去时由用户决定放弃还是留下，不能把人困在这一页。
func (c *Center) settle(next func()) {
	c.draft.flush(func(ok bool) {
		if ok {
			next()
		} else if c.draft.pendingEdits.Peek() {
			c.ask(question{title: "密钥或地址没有保存，确定要离开吗？", text: "离开后，没有保存的内容将丢失。", action: "离开", yes: next})
		}
	})
}

// RequestClose 在窗口关闭前调用。没有未保存的更改，或用户同意放弃时，关闭设置并回调 true。
func (c *Center) RequestClose(done func(closed bool)) {
	if !c.open.Peek() {
		done(true)
		return
	}
	c.closed = done
	c.requestClose()
}

// requestClose 关闭设置中心，有未保存的更改时先询问。
func (c *Center) requestClose() {
	c.draft.flush(func(ok bool) {
		if ok || c.draft.pendingEdits.Peek() {
			c.guard()
		} else {
			c.answer(false)
		}
	})
}

// guard 等正在进行的保存结束后再询问，结果可能已经不需要确认。
func (c *Center) guard() {
	state := c.draft.state.Peek()
	editor := c.mcpEditor.Peek()
	switch {
	case state == saving || editor != nil && editor.work.name.Peek() == "save":
		after(c.Client, 50*time.Millisecond, c.guard)
	case editor == nil && ui.Untrack(c.draft.dirtyCount) == 0 && !c.draft.pendingEdits.Peek() && state != recoveryRequired:
		c.discardAndClose()
	default:
		c.ask(question{title: "有未保存的更改，确定要关闭吗？", text: "未保存的更改将丢失。", action: "关闭", yes: c.discardAndClose, no: func() { c.answer(false) }})
	}
}

func (c *Center) discardAndClose() {
	c.mcpEditor.Set(nil)
	c.draft.discard()
	c.open.Set(false)
	c.enter()
	c.answer(true)
}

// closeThen 关闭设置后再去别处，有未保存的更改时先询问。
func (c *Center) closeThen(next func()) {
	c.RequestClose(func(closed bool) {
		if closed {
			next()
		}
	})
}

func (c *Center) answer(closed bool) {
	if done := c.closed; done != nil {
		c.closed = nil
		done(closed)
	}
}

func (c *Center) ask(q question) { c.asking.Set(&q) }

// notify 在设置中心顶部显示一条提示，warn 表示失败。离开页面后的迟到提示不再显示。
func (c *Center) notify(tab, message string, warn bool) {
	if c.tab.Peek() == tab && c.open.Peek() {
		c.toast.Set(toast{text: message, warn: warn, seq: c.toast.Peek().seq + 1})
	}
}

// keep 返回页面在切换后仍保留的状态，换项目时清空。
func keep[T any](c *Center, name string, create func() T) T {
	if value, ok := c.kept[name].(T); ok {
		return value
	}
	value := create()
	c.kept[name] = value
	return value
}

// page 是导航里的一页。
type page struct {
	tab, label, icon, about, keywords string
	// snapshot 表示页面读取设置快照，project 表示需要先打开项目，wide 表示页面自己滚动，instant 表示此页更改立即生效。
	snapshot, project, wide, instant bool
	view                             func(*Center)
}

func (p page) name() string {
	if p.label != "" {
		return p.label
	}
	return p.tab
}

func pageOf(tab string) page {
	if i := slices.IndexFunc(pages, func(p page) bool { return p.tab == tab }); i >= 0 {
		return pages[i]
	}
	return pages[0]
}
