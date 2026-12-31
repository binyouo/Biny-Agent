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
	// SessionRunning 表示主窗口的当前会话正在执行任务，TasksRunning 表示有任何会话在执行任务。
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
	// OpenAtLogin 和 SetOpenAtLogin 读写登录时打开，系统不支持时为空。
	OpenAtLogin    func() bool
	SetOpenAtLogin func(bool) error
	// OpenProject、OpenSession、OpenWorkspace 和 OpenBrowser 都在主窗口里进行，设置窗口保持打开。
	OpenProject   func()
	OpenSession   func(desk.SessionRef)
	OpenWorkspace func(desk.Workspace)
	// OpenSessionByID 打开只知道编号的会话，在各项目里查找。
	OpenSessionByID func(string)
	// Show 打开设置窗口或把它移到最前，Hide 关闭窗口，Edited 告诉窗口有没有未保存的更改。
	Show, Hide func()
	Edited     func(bool)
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

// Center 是设置窗口的内容。状态在关闭后保留，再次打开回到上次的页面。
type Center struct {
	desk.Shell
	hooks     Hooks
	draft     *draft
	mcpEditor *ui.Signal[*mcpEditor]

	open *ui.Signal[bool]
	tab  *ui.Signal[string]
	// current 是主窗口的当前项目。editing 是正在设置的项目，主窗口换项目时不跟着变，没保存的内容才不会丢。
	current func() (desk.Workspace, bool)
	editing *ui.Signal[desk.Workspace]
	// window 和 main 是设置窗口和其中的内容区，截图时据此定位。
	window *ui.Context
	main   ui.Element
	// query 是设置搜索，chosen 是键盘选中的结果。
	query  *ui.Signal[string]
	chosen *ui.Signal[int]
	// picked 是最近打开的搜索结果，结果列表里标成选中。
	picked *ui.Signal[string]
	toast  *ui.Signal[toast]
	asking *ui.Signal[*question]
	scroll *ui.ScrollState
	title  ui.Element
	search *ui.TextInputElement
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

// New 创建设置中心。View 是设置窗口的全部内容。
func New(shell desk.Shell, hooks Hooks) *Center {
	c := &Center{
		Shell: shell, hooks: hooks, mcpEditor: ui.NewSignal[*mcpEditor](nil), open: ui.NewSignal(false), tab: ui.NewSignal(pages[0].tab), query: ui.NewSignal(""), chosen: ui.NewSignal(0), picked: ui.NewSignal(""),
		toast: ui.NewSignal(toast{}), asking: ui.NewSignal[*question](nil), scroll: ui.NewScrollState(), kept: map[string]any{},
		importsVersion: ui.NewSignal(0), remoteVersion: ui.NewSignal(0), remoteLink: ui.NewSignal(""),
		current: hooks.workspace, editing: ui.NewSignalFunc(desk.Workspace{}, nil),
	}
	c.hooks.Workspace = func() (desk.Workspace, bool) {
		editing := c.editing.Get()
		if now, ok := c.current(); ok && now.Project.ID == editing.Project.ID {
			return now, true
		}
		return editing, editing.Project.ID != ""
	}
	c.draft = newDraft(shell.Client, &c.hooks, shell.Fail)
	shell.Client.On("applicationImportsChanged", func(change doc) {
		c.importsVersion.Set(c.importsVersion.Peek() + 1)
		if c.open.Peek() && yes(change, "settingsChanged") {
			c.draft.reload()
		}
	})
	shell.Client.On("remoteAccessChanged", func(struct{}) {
		c.remoteVersion.Set(c.remoteVersion.Peek() + 1)
	})
	return c
}

// after 在界面线程延迟执行，返回取消函数。
func after(client *desk.Client, wait time.Duration, fn func()) (cancel func()) {
	timer := time.AfterFunc(wait, func() { client.Post(fn) })
	return func() { timer.Stop() }
}

// IsOpen 表示设置窗口已经打开。
func (c *Center) IsOpen() bool { return c.open.Get() }

// Open 打开设置窗口，已经打开时移到最前。tab 为空时回到上次的页面，没有这个页面时打开「通用」。
func (c *Center) Open(tab string) {
	c.toast.Set(toast{})
	if !c.open.Peek() || !ui.Untrack(c.unsaved) {
		c.follow()
	}
	// 搜索结果在打开后保留，关窗再开时回到分类。
	if !c.open.Peek() {
		c.query.Set("")
		c.chosen.Set(0)
	}
	c.open.Set(true)
	if tab != "" {
		c.query.Set("")
		c.chosen.Set(0)
		c.choose(pageOf(tab).tab)
	}
	c.enter()
	if c.hooks.Show != nil {
		c.hooks.Show()
	}
	if ui.Untrack(func() bool { workspace, ok := c.hooks.workspace(); return ok && workspace.RequiresModel }) {
		c.Fail(errors.New("当前没有可用于运行任务的模型。连接可用模型后，聊天与模型相关功能会自动恢复。"))
	}
}

// follow 改为设置主窗口的当前项目。
func (c *Center) follow() {
	workspace, ok := desk.Workspace{}, false
	ui.Untrack(func() bool { workspace, ok = c.current(); return ok })
	if !ok {
		workspace = desk.Workspace{}
	}
	if workspace.Project.ID != c.draft.project {
		clear(c.kept)
		c.mcpEditor.Set(nil)
	}
	c.editing.Set(workspace)
	c.enter()
}

// elsewhere 是主窗口已经换到的另一个项目。
func (c *Center) elsewhere() (desk.Project, bool) {
	if now, ok := c.current(); ok && now.Project.ID != c.editing.Get().Project.ID {
		return now.Project, true
	}
	return desk.Project{}, false
}

// unsaved 表示有没保存或正在保存的内容。
func (c *Center) unsaved() bool {
	state := c.draft.state.Get()
	return c.mcpEditor.Get() != nil || c.draft.dirtyCount() > 0 || c.draft.pendingEdits.Get() || state == saving || state == recoveryRequired
}

// enter 让草稿跟上正在设置的项目和页面。
func (c *Center) enter() {
	project := ui.Untrack(c.hooks.project)
	c.draft.use(project)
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
		lit.Set("")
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

// RequestClose 在退出应用前调用。没有未保存的更改，或用户同意放弃时，关闭设置并回调 true。
func (c *Center) RequestClose(done func(closed bool)) {
	if !c.open.Peek() {
		done(true)
		return
	}
	c.closed = done
	c.requestClose()
}

// requestClose 关闭设置窗口。改动随改随存，只有没能保存的更改才需要询问。
func (c *Center) requestClose() {
	c.leave("关闭", func() {
		c.open.Set(false)
		c.enter()
		if c.hooks.Hide != nil {
			c.hooks.Hide()
		}
		c.answer(true)
	}, func() { c.answer(false) })
}

// switchProject 改为设置主窗口的当前项目，有未保存的更改时先询问。
func (c *Center) switchProject() { c.leave("切换", c.follow, func() {}) }

// leave 放弃草稿后执行 next，有未保存的更改时先询问，用户取消时执行 stay。
func (c *Center) leave(action string, next, stay func()) {
	discard := func() {
		c.mcpEditor.Set(nil)
		c.draft.discard()
		next()
	}
	// 等正在进行的保存结束后再询问，结果可能已经不需要确认。
	var guard func()
	guard = func() {
		editor := c.mcpEditor.Peek()
		switch {
		case c.draft.state.Peek() == saving || editor != nil && editor.work.name.Peek() == "save":
			after(c.Client, 50*time.Millisecond, guard)
		case !ui.Untrack(c.unsaved):
			discard()
		default:
			// 退出应用时设置窗口可能在后面或已最小化，先让用户看到问题。
			if c.hooks.Show != nil {
				c.hooks.Show()
			}
			c.ask(question{title: "有未保存的更改，确定要" + action + "吗？", text: "未保存的更改将丢失。", action: action, yes: discard, no: stay})
		}
	}
	// 还在计时的自动保存不再等待，先提交。
	c.draft.saveNow()
	c.draft.flush(func(ok bool) {
		if ok || c.draft.pendingEdits.Peek() {
			guard()
		} else {
			stay()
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

// notify 在设置窗口顶部显示一条提示，warn 表示失败。离开页面后的迟到提示不再显示。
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
	// group 是导航里的分组标题，只写在每组的第一页。
	group string
	// items 是页面上可以单独搜到的设置，fields 是页面修改的草稿字段。
	items  []setting
	fields []string
	// snapshot 表示页面读取设置快照，project 表示需要先打开项目，wide 表示页面自己滚动。
	// early 表示快照没到时也显示页面：页面上有不依赖快照的设置，读取失败的说明写在页面里。
	snapshot, project, wide, early bool
	view                           func(*Center)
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
