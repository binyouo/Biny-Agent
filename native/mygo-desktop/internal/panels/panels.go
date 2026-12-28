// Package panels 是主窗口右侧的工作区工具：浮动工具条，以及文件、变更、提交、终端、浏览器、工具、引用和预览面板。
package panels

import (
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// View 是检查器里的一个面板。
type View string

const (
	Files      View = "files"
	Changes    View = "changes"
	Commit     View = "commit"
	Terminal   View = "terminal"
	Browser    View = "browser"
	Tools      View = "tools"
	References View = "references"
	// Rendering 只在有图表等交互内容时出现。
	Rendering View = "rendering"
)

type viewInfo struct {
	id          View
	icon, label string
}

var viewInfos = []viewInfo{
	{Files, "list-tree", "文件"}, {Changes, "file-diff", "变更"}, {Commit, "commit", "提交"}, {Tools, "wrench", "工具"}, {Terminal, "terminal", "终端"}, {Browser, "globe", "浏览器"}, {References, "search", "引用"}, {Rendering, "chart", "预览"},
}

// Reference 是一条本地引用，字段对应 LocalReferenceResult。
type Reference struct {
	ProjectID string `json:"projectId"`
	URI       string `json:"uri"`
	Kind      string `json:"kind,omitempty"`
	Label     string `json:"label,omitempty"`
	Detail    string `json:"detail,omitempty"`
	Content   string `json:"content,omitempty"`
	ThreadID  string `json:"threadId,omitempty"`
	MessageID string `json:"messageId,omitempty"`
	// Truncated 表示 Content 只有文件的开头部分。
	Truncated bool `json:"truncated,omitempty"`
}

// Host 是主窗口提供的能力，未设置的动作不显示或直接忽略。
type Host struct {
	Document               func(path, content string, markdown bool)
	ChangeCount            func() int
	ChangesView, ToolsView func()

	// SidebarWidth 是侧栏占用的宽度，收起时为 0；SidebarResizing 期间检查器不做宽度过渡。
	SidebarWidth    func() float32
	SidebarResizing func() bool
	// SwitchBranch 切换分支（create 为真时先新建）并刷新项目信息，done 在结束时调用。
	SwitchBranch     func(projectID, branch string, create bool, done func(error))
	GitStatusChanged func(projectID, branch string, dirty bool)
	// Draft 把文字放进输入框并聚焦，AttachReference 在草稿末尾加一条引用。
	Draft                 func(text string)
	AttachReference       func(Reference)
	OpenSource, Backlinks func(Reference)
	SearchZone            func() string
	// NewPage 在当前窗口建立网页视图，没有窗口时返回错误。
	NewPage PageFactory
	// EmbedPage 在当前位置放入后台打开的网页，网页已关闭时返回 false。
	EmbedPage func(id string, style ...st.Attr) (ui.Element, *mygo.WebView, bool)
	// Isolated 表示当前会话在独立的 Git 工作树里执行，文件、终端和提交都针对那份目录。
	Isolated func() bool
	// MarkWeb 登记正在显示的网页视图，窗口截图时单独拍下。
	MarkWeb     func(ui.Element, *mygo.WebView)
	AttachImage func([]byte)
}

// Panels 保存工作区工具的全部状态，窗口关闭后仍保留。
type Panels struct {
	Host
	shell   desk.Shell
	project ui.Reader[desk.Project]
	session ui.Reader[desk.SessionRef]

	open, pinned *ui.Signal[bool]
	view         *ui.Signal[View]
	visited      map[View]*ui.Signal[bool]
	ready        *ui.Signal[bool]
	width        *ui.Signal[float32]
	resizing     *ui.Signal[bool]
	// snapping 期间宽度用短动画补齐到最大值，而不是直接跟随指针。
	snapping *ui.Signal[bool]
	expanded *ui.Signal[bool]
	window   *ui.Signal[float32]
	scope    *ui.Signal[*scope]
	gitCount *ui.Signal[int]
	reserved *Reservation
	rail     railState

	renderWidth    *ui.Signal[float32]
	renderResizing *ui.Signal[bool]
	renderFull     *ui.Signal[bool]

	terminals map[checkout]*terminals
	// commits 让写了一半的提交说明和勾选在切换会话后仍然保留。
	commits map[checkout]*commit
	browser *browser
}

// checkout 是面板操作的代码目录。独立工作树会话有自己的一份，其余会话共用项目目录。
type checkout struct{ project, session string }

// args 把会话附在参数末尾，后端据此找到工作树。
func (c checkout) args(args ...any) []any {
	args = append([]any{c.project}, args...)
	if c.session != "" {
		args = append(args, c.session)
	}
	return args
}

// scope 是一个会话范围内的面板状态。切换会话或项目时整体换新，迟到的结果只会写进旧范围。
type scope struct {
	project, source string
	checkout        checkout
	files           *files
	commit          *commit
	references      *references
	renderings      *ui.Signal[renderings]
}

// New 建立工作区工具。project 没有选中项目时 ID 为空，session 的 SessionID 为空表示新对话。
func New(shell desk.Shell, project ui.Reader[desk.Project], session ui.Reader[desk.SessionRef]) *Panels {
	p := &Panels{
		shell: shell, project: project, session: session,
		open: ui.NewSignal(false), pinned: ui.NewSignal(false), view: ui.NewSignal(Files), visited: map[View]*ui.Signal[bool]{}, ready: ui.NewSignal(false),
		width: ui.NewSignal[float32](defaultWidth), resizing: ui.NewSignal(false), snapping: ui.NewSignal(false), expanded: ui.NewSignal(false), window: ui.NewSignal[float32](1240),
		gitCount: ui.NewSignal(0), rail: newRailState(), renderWidth: ui.NewSignal[float32](renderDefaultWidth), renderResizing: ui.NewSignal(false), renderFull: ui.NewSignal(false),
		terminals: map[checkout]*terminals{}, commits: map[checkout]*commit{},
	}
	for _, info := range viewInfos {
		p.visited[info.id] = ui.NewSignal(false)
	}
	p.browser = newBrowser(p)
	p.scope = ui.NewSignal(p.newScope())

	return p
}

func (p *Panels) newScope() *scope {
	project, source := p.source(ui.Untrack(p.project.Get), ui.Untrack(p.session.Get))
	s := &scope{project: project, source: source, checkout: p.checkout(), renderings: ui.NewSignalFunc(renderings{}, func(a, b renderings) bool { return false })}
	if p.commits[s.checkout] == nil {
		p.commits[s.checkout] = newCommit(p, s.checkout)
	}
	s.files, s.commit, s.references = newFiles(p, s), p.commits[s.checkout], newReferences(p, project)
	return s
}

// adopt 换上新范围，工具条上的变更数先沿用这份目录上次读到的状态。
func (p *Panels) adopt(s *scope) {
	p.scope.Set(s)
	count := 0
	if status := s.commit.status.Peek(); status != nil {
		count = len(status.Files)
	}
	p.gitCount.Set(count)
}

func (p *Panels) checkout() checkout {
	at := checkout{project: ui.Untrack(p.project.Get).ID}
	if at.project != "" && p.Isolated != nil && ui.Untrack(p.Isolated) {
		at.session = ui.Untrack(p.session.Get).SessionID
	}
	return at
}

func (p *Panels) source(project desk.Project, session desk.SessionRef) (id, source string) {
	if project.ID == "" {
		return "", "none:draft"
	}
	current := "draft"
	if session.SessionID != "" && (session.ProjectID == "" || session.ProjectID == project.ID) {
		current = session.SessionID
	}
	return project.ID, project.ID + ":" + current
}

// sync 在会话或项目变化后换新范围。固定展开只在同一个项目内有效。
func (p *Panels) sync() {
	project, source := p.source(ui.Untrack(p.project.Get), ui.Untrack(p.session.Get))
	before := p.scope.Peek()
	if before.project == project && before.source == source {
		// 会话目录稍后才读到时，同一个会话也可能从项目目录换到工作树，已打开的面板原地重读。
		if before.checkout != p.checkout() {
			next := p.newScope()
			next.renderings, next.references = before.renderings, before.references
			p.adopt(next)
			if p.open.Peek() {
				p.entered(p.view.Peek())
			}
		}
		return
	}
	changed := before.project != project
	if changed {
		p.pinned.Set(false)
	}
	if changed || !p.pinned.Peek() || p.view.Peek() == Rendering {
		p.setOpen(false)
	}
	p.renderFull.Set(false)
	p.renderResizing.Set(false)
	p.rail.reset()
	p.adopt(p.newScope())
	if p.view.Peek() == Rendering {
		p.view.Set(Files)
	}
	if p.open.Peek() {
		p.entered(p.view.Peek())
	}
	if r := p.reserved; r != nil {
		switch {
		case !r.Current() || r.moved || r.source != source || r.project != project:
			p.reserved = nil
		default:
			r.moved = true
			if r.path != "" {
				r.Open(r.path)
			}
		}
	}
}

// Open 表示检查器已展开，主窗口据此给对话区让位。
func (p *Panels) Open() bool { return p.open.Get() && p.project.Get().ID != "" }

// Showing 表示检查器正显示某个面板。
func (p *Panels) Showing(view View) bool { return p.Open() && p.view.Get() == view }

// Focused 表示浏览器或预览占满了对话区，主窗口应隐藏对话区。
func (p *Panels) Focused() bool {
	if !p.Open() {
		return false
	}
	switch p.view.Get() {
	case Rendering:
		return p.renderFull.Get()
	case Browser:
		return p.expanded.Get()
	}
	return false
}

// RailInset 是对话滚动区右侧需要让出的宽度。
func (p *Panels) RailInset() float32 {
	if p.project.Get().ID == "" || p.Open() {
		return 0
	}
	return 48
}

// SetWidth 恢复保存的检查器宽度。
func (p *Panels) SetWidth(width float32) {
	if width > 0 {
		p.width.Set(min(max(round(width), minWidth), maxStoredWidth))
	}
}

// Show 展开检查器并切到一个面板。
func (p *Panels) changeCount() int {
	if p.ChangeCount != nil {
		return p.ChangeCount()
	}
	return 0
}

func (p *Panels) Show(view View) {
	if !slices.ContainsFunc(ui.Untrack(p.views), func(info viewInfo) bool { return info.id == view }) {
		return
	}
	p.sync()
	if p.scope.Peek().project == "" {
		return
	}
	p.cancelReservation()
	p.enter(view)
}

func (p *Panels) enter(view View) {
	p.view.Set(view)
	p.visited[view].Set(true)
	p.setOpen(true)
	p.entered(view)
}

// entered 读取面板第一次显示所需的数据。
func (p *Panels) entered(view View) {
	if view == Terminal {
		p.ensureTerminal()
	}
	if view == Browser {
		g := p.browser.group(p.scope.Peek().project)
		if g.current.Peek() == nil {
			g.add(p.shell.Prefs.Bool("browser.private"))
		}
		p.browser.preview(p.scope.Peek().checkout).enter()
	}
	if view == Files {
		p.scope.Peek().files.load()
	}
	if view == Commit {
		p.scope.Peek().commit.refresh()
	}
}

func (p *Panels) setOpen(open bool) {
	if p.open.Peek() != open {
		p.rail.reset()
		p.open.Set(open)
	}
}

// Close 收起检查器，面板状态保留。
func (p *Panels) Close() {
	p.cancelReservation()
	p.setOpen(false)
}

// Toggle 打开一个面板；它已经显示时收起。
func (p *Panels) Toggle(view View) {
	if ui.Untrack(func() bool { return p.Showing(view) }) {
		p.Close()
		return
	}
	p.Show(view)
}

// ToggleInspector 展开或收起检查器，展开时回到上次的面板。
func (p *Panels) ToggleInspector() {
	if ui.Untrack(p.Open) {
		p.Close()
		return
	}
	p.Show(p.view.Peek())
}

func (p *Panels) OpenFiles()      { p.Show(Files) }
func (p *Panels) OpenChanges()    { p.Show(Changes) }
func (p *Panels) ToggleTerminal() { p.Toggle(Terminal) }

// PreviewReference 在引用面板显示一条引用。
func (p *Panels) PreviewReference(reference Reference) {
	p.sync()
	r := p.scope.Peek().references
	// 已解析的消息链接和反向引用可以直接显示，同时使上一次搜索的异步回调失效。
	if reference.Kind != "" || reference.Label != "" {
		r.request++
		r.failure.Set("")
		r.loading.Set(false)
		r.selected.Set(&reference)
	} else {
		r.choose(reference)
	}
	p.Show(References)
}

// PreviewFile 在文件面板预览项目内的文件。已经显示同一文件时也重读一次，任务可能刚改过它。
func (p *Panels) PreviewFile(path string) {
	p.sync()
	p.cancelReservation()
	p.previewFile(path)
}

func (p *Panels) previewFile(path string) {
	s := p.scope.Peek()
	if s.project == "" {
		return
	}
	p.enter(Files)
	s.files.preview(path)
}

// Reservation 为异步解析的文件引用占位：期间用户打开了别的内容，结果就不再抢占面板。
type Reservation struct {
	panels          *Panels
	project, source string
	current         func() bool
	path            string
	moved           bool
}

// Reserve 为某个会话里即将打开的文件占位，sessionID 为空表示新对话。
func (p *Panels) Reserve(projectID, sessionID string, current func() bool) *Reservation {
	if sessionID == "" {
		sessionID = "draft"
	}
	r := &Reservation{panels: p, project: projectID, source: projectID + ":" + sessionID, current: current}
	p.reserved = r
	p.scope.Peek().files.abandonLoading()
	return r
}

func (r *Reservation) Current() bool {
	return r.panels.reserved == r && (r.current == nil || r.current())
}

// Cancel 放弃占位。
func (r *Reservation) Cancel() {
	if r.panels.reserved == r {
		r.panels.reserved = nil
	}
}

// Open 打开解析得到的文件；目标会话还没显示时等它显示后再打开。
func (r *Reservation) Open(path string) {
	p := r.panels
	p.sync()
	if !r.Current() {
		return
	}
	r.path = path
	if s := p.scope.Peek(); s.project != r.project || s.source != r.source {
		return
	}
	p.reserved = nil
	p.previewFile(path)
}

func (p *Panels) cancelReservation() { p.reserved = nil }

// Restarted 在后台进程就绪时调用。终端、预览服务和共享网页都随上一个进程结束，不能再连着旧编号。
func (p *Panels) Restarted() {
	var lost []string
	add := func(name string, gone bool) {
		if gone && !slices.Contains(lost, name) {
			lost = append(lost, name)
		}
	}
	for _, g := range p.terminals {
		add("终端", g.drop())
	}
	for _, v := range p.browser.previews {
		add("预览服务", v.drop())
	}
	add("共享网页", p.browser.drop())
	if len(lost) == 0 {
		return
	}
	p.shell.Tell("后台重新启动过，之前的" + strings.Join(lost, "、") + "已经结束。")
	if p.open.Peek() {
		p.entered(p.view.Peek())
	}
}

// views 是当前可用的面板，预览只在有内容时出现。
func (p *Panels) views() []viewInfo {
	if len(p.scope.Get().renderings.Get().items) > 0 {
		return viewInfos
	}
	return viewInfos[:len(viewInfos)-1]
}

// active 表示面板可见且展开动画已经起步，终端、Git 和浏览器据此开始或停止读取。
func (p *Panels) active(view View) bool { return p.ready.Get() && p.Showing(view) }

// isActive 是回调里用的无跟踪版本。
func (p *Panels) isActive(view View) bool {
	return p.ready.Peek() && p.open.Peek() && p.view.Peek() == view
}

// mount 把只在窗口存在时有效的观察接上，窗口重开时重新执行。
func (p *Panels) mount() {
	c := ui.Current()
	source := func() string {
		_, source := p.source(p.project.Get(), p.session.Get())
		if p.Isolated != nil && p.Isolated() {
			source += ":isolated"
		}
		return source
	}
	ui.Watch(source, func(_, _ string) { p.sync() })
	c.After(0, p.sync)
	size := c.Size()
	p.window = ui.NewSignal(ui.Untrack(size.Get).Width)
	ui.Watch(func() float32 { return size.Get().Width }, func(w, _ float32) { p.window.Set(w) })
	ui.Watch(c.WindowActive().Get, func(active, _ bool) {
		if active && p.isActive(Commit) {
			p.scope.Peek().commit.refresh()
		}
	})
	// 展开时先让宽度过渡起步，再激活面板，避免首次读取挤进动画首帧；收起时立即停用。
	var waiting func()
	follow := func(open bool) {
		stop(&waiting)
		if !open {
			p.ready.Set(false)
			return
		}
		waiting = c.After(50*time.Millisecond, func() { waiting = nil; p.ready.Set(true) })
	}
	ui.Watch(p.Open, func(open, _ bool) { follow(open) })
	c.After(0, func() {
		if ui.Untrack(p.Open) && !p.ready.Peek() {
			follow(true)
		}
	})
	p.shortcuts()
}

func stop(cancel *func()) {
	if *cancel != nil {
		(*cancel)()
		*cancel = nil
	}
}

func (p *Panels) shortcuts() {
	bind := func(id string, run func()) {
		kit.BindAction(id, func() {
			if !ui.Current().ShortcutRepeated() && p.scope.Peek().project != "" {
				run()
			}
		})
	}
	// 终端的组合键固定，终端获得焦点时也靠它收起面板。
	kit.Bind(ui.Ctrl, ui.KeyBackquote, func() {
		if !ui.Current().ShortcutRepeated() && p.scope.Peek().project != "" {
			p.ToggleTerminal()
		}
	})
	bind("browser", func() { p.Toggle(Browser) })
	bind("changes", func() { p.Toggle(Changes) })
	bind("commit", func() { p.Toggle(Commit) })
	bind("files", func() { p.Toggle(Files) })
	bind("tools", func() { p.Toggle(Tools) })
}

// normalizePath 统一目录写法，根目录写作“.”。
func normalizePath(path string) string {
	path = strings.TrimPrefix(strings.ReplaceAll(path, "\\", "/"), "./")
	if path == "" {
		return "."
	}
	return path
}

func baseName(path string) string { return path[strings.LastIndex(path, "/")+1:] }

func parentPath(path string) string {
	if at := strings.LastIndex(path, "/"); at >= 0 {
		return path[:at]
	}
	return ""
}

func without[T comparable](items []T, gone T) []T {
	return slices.DeleteFunc(slices.Clone(items), func(item T) bool { return item == gone })
}
