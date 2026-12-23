package panels

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"path/filepath"
	"slices"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type PageFactory func(mygo.WebViewOptions) (*mygo.WebView, error)

type managedPage struct {
	page *ui.Signal[environmentPage]
}

type browser struct {
	p            *Panels
	byProject    map[string]*browserTabs
	previews     map[checkout]*projectPreview
	environments *ui.Signal[[]browserEnvironment]
	envOpen      *ui.Signal[bool]
	envFailure   *ui.Signal[string]
	profiles     *profilePicker
	// area 是浏览器面板，address 是其中的地址栏，用于 ⌘L。
	area, address ui.Element
}

type browserTabs struct {
	tabs         *ui.Signal[[]*webTab]
	current      *ui.Signal[*webTab]
	project      string
	revision     int64
	lastActiveID string
	err          *ui.Signal[string]
}

type webTab struct {
	view                                     *mygo.WebView
	title, location, address, draft, problem *ui.Signal[string]
	private                                  bool
	edited                                   bool
	focusAddress                             bool
	managed                                  *managedPage
}

func newBrowser(p *Panels) *browser {
	b := &browser{p: p, byProject: map[string]*browserTabs{}, previews: map[checkout]*projectPreview{},
		environments: ui.NewSignalFunc[[]browserEnvironment](nil, nil), envOpen: ui.NewSignal(false), envFailure: ui.NewSignal("")}
	b.profiles = newProfilePicker(b)
	if p.shell.Client != nil {
		p.shell.Client.On("browserState", func(state browserSnapshot) { b.receive(state) })
		p.shell.Client.On("browserDownload", func(download struct{ Path, State string }) { b.downloaded(download.Path, download.State) })
	}
	return b
}

// downloaded 提示网页下载的进度，本地标签和共享标签都存进系统的“下载”文件夹。
func (b *browser) downloaded(path, state string) {
	name := filepath.Base(path)
	switch state {
	case "started":
		b.p.shell.Tell("正在下载“" + name + "”…")
	case "completed":
		b.p.shell.Saved("已下载“"+name+"”", path)
	default:
		b.p.shell.Fail(fmt.Errorf("“%s”没有下载完成，请重试。", name))
	}
}

// drop 去掉上一个后台进程里的共享标签，返回是否有。本地标签由界面进程持有，不受影响。
func (b *browser) drop() (lost bool) {
	b.environments.Set(nil)
	for _, g := range b.byProject {
		// 新进程从头编号，沿用旧序号会把它的状态全部当成过期的。
		g.revision, g.lastActiveID = 0, ""
		g.err.Set("")
		for _, t := range g.tabs.Peek() {
			if t.managed != nil {
				lost = true
				g.remove(t)
			}
		}
	}
	return lost
}

// FocusAddress 在键盘焦点位于浏览器面板时转到地址栏，返回是否已处理。
func (p *Panels) FocusAddress() bool {
	b := p.browser
	if !p.isActive(Browser) || !b.address.Valid() || !b.area.Valid() || !ui.Untrack(b.area.FocusWithin) {
		return false
	}
	b.address.Focus()
	return true
}

func (b *browser) group(id string) *browserTabs {
	if b.byProject[id] == nil {
		b.byProject[id] = &browserTabs{
			project: id, tabs: ui.NewSignalFunc[[]*webTab](nil, nil), current: ui.NewSignal[*webTab](nil),
			err: ui.NewSignal(""),
		}
	}
	return b.byProject[id]
}

func (g *browserTabs) add(private bool) *webTab {
	t := &webTab{
		title: ui.NewSignal("新标签页"), location: ui.NewSignal(""), address: ui.NewSignal(""), draft: ui.NewSignal(""),
		problem: ui.NewSignal(""), private: private, focusAddress: true,
	}
	g.tabs.Set(append(slices.Clone(g.tabs.Peek()), t))
	g.current.Set(t)
	return t
}

// pick 切换到用户选中的标签。共享标签同时成为 Agent 操作的当前页。
func (b *browser) pick(g *browserTabs, t *webTab) {
	g.current.Set(t)
	if t.managed != nil {
		b.action(g.project, map[string]any{"type": "select", "tabId": t.managed.page.Peek().ID})
	}
}

func (g *browserTabs) remove(t *webTab) {
	tabs := slices.Clone(g.tabs.Peek())
	i := slices.Index(tabs, t)
	if i < 0 {
		return
	}
	tabs = slices.Delete(tabs, i, i+1)
	g.tabs.Set(tabs)
	if g.current.Peek() == t {
		if len(tabs) > 0 {
			g.current.Set(tabs[min(i, len(tabs)-1)])
		} else {
			g.current.Set(nil)
		}
	}
	if t.view != nil && t.managed == nil {
		t.view.Destroy()
		t.view = nil
	}
}

func (g *browserTabs) managedTab(id string) *webTab {
	for _, tab := range g.tabs.Peek() {
		if tab.managed != nil && tab.managed.page.Peek().ID == id {
			return tab
		}
	}
	return nil
}

func (b *browser) dispose() {
	for _, g := range b.byProject {
		for _, t := range g.tabs.Peek() {
			g.remove(t)
		}
	}
}

func webURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil
}

func browserAddress(raw, engine string) (string, error) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return "", fmt.Errorf("请输入网址或搜索内容")
	}
	if webURL(text) {
		return text, nil
	}
	local := strings.SplitN(text, "/", 2)[0]
	host, _, err := net.SplitHostPort(local)
	if err != nil {
		host = local
	}
	if host == "localhost" || net.ParseIP(strings.Trim(host, "[]")) != nil {
		if webURL("http://" + text) {
			return "http://" + text, nil
		}
	}
	if !strings.ContainsAny(host, ":@") && !strings.ContainsAny(text, " \n\t") && strings.Contains(host, ".") && webURL("https://"+text) && !strings.Contains(text, "://") {
		return "https://" + text, nil
	}
	if u, err := url.Parse(text); err == nil && u.Scheme != "" || strings.Contains(text, "://") {
		return "", fmt.Errorf("仅支持 HTTP 和 HTTPS 网址")
	}
	base := "https://www.google.com/search?q="
	if engine == "bing" {
		base = "https://www.bing.com/search?q="
	}
	return base + url.QueryEscape(text), nil
}

// loadEnvironments 每次展开都重读，设置里可能刚增删过环境。读到之前先显示上次的列表。
func (b *browser) loadEnvironments() {
	b.envFailure.Set("")
	b.p.shell.Client.Invoke(func(list []browserEnvironment, err error) {
		if err != nil {
			b.envFailure.Set("读取浏览器环境失败：" + err.Error())
			return
		}
		b.environments.Set(list)
	}, "browserEnvironments")
}

func (b *browser) receive(next browserSnapshot) {
	if next.ProjectID == "" {
		return
	}
	g := b.group(next.ProjectID)
	if !acceptBrowserSnapshot(next.ProjectID, g.revision, next) {
		return
	}
	b.apply(g, next)
}

func (b *browser) apply(g *browserTabs, next browserSnapshot) {
	g.revision = next.Revision
	oldTabs := g.tabs.Peek()
	var locals, managed []*webTab
	for _, tab := range oldTabs {
		if tab.managed == nil {
			locals = append(locals, tab)
		}
	}
	var active *webTab
	activeIsNew := false
	for _, page := range next.Tabs {
		var tab *webTab
		var previous environmentPage
		found := false
		for _, old := range oldTabs {
			if old.managed != nil && old.managed.page.Peek().ID == page.ID {
				tab = old
				previous = old.managed.page.Peek()
				found = true
				break
			}
		}
		if tab == nil {
			tab = &webTab{
				title: ui.NewSignal(page.Title), location: ui.NewSignal(page.URL), address: ui.NewSignal(page.URL),
				draft: ui.NewSignal(page.URL), problem: ui.NewSignal(page.Error), private: false,
				managed: &managedPage{page: ui.NewSignal(page)},
			}
		} else {
			tab.title.Set(page.Title)
			tab.location.Set(page.URL)
			tab.address.Set(updatedAddress(previous.URL, tab.address.Peek(), page.URL))
			tab.draft.Set(page.URL)
			tab.problem.Set(page.Error)
			tab.managed.page.Set(page)
		}
		managed = append(managed, tab)
		if page.ID == next.ActiveID {
			active = tab
			activeIsNew = !found
		}
	}
	all := append(slices.Clone(locals), managed...)
	g.tabs.Set(all)
	current := g.current.Peek()
	activeChanged := next.ActiveID != "" && next.ActiveID != g.lastActiveID
	g.lastActiveID = next.ActiveID
	if active != nil {
		// 仅当尚无当前标签、当前受管标签已关闭、或后台 ActiveID 实际变化且不打断用户正在浏览的自建标签时才切换。
		currentGone := current != nil && current.managed != nil && !slices.Contains(managed, current)
		shouldSwitch := current == nil || currentGone || (activeChanged && (current.managed != nil || activeIsNew))
		if shouldSwitch && current != active {
			g.current.Set(active)
		}
	} else if current == nil || (current.managed != nil && !slices.Contains(managed, current)) {
		if len(all) > 0 {
			g.current.Set(all[0])
		} else {
			g.current.Set(nil)
		}
	}
}

func (b *browser) action(project string, action map[string]any) {
	b.p.shell.Client.Invoke(func(next browserSnapshot, err error) {
		if err != nil {
			b.group(project).err.Set(err.Error())
			return
		}
		b.group(project).err.Set("")
		b.receive(next)
	}, "browserAction", project, action)
}

func (b *browser) inspect(project, tabID string, enabled bool) {
	b.p.shell.Client.Invoke(func(next browserSnapshot, err error) {
		if err != nil {
			b.group(project).err.Set(err.Error())
			return
		}
		b.group(project).err.Set("")
		b.receive(next)
	}, "browserInspect", project, tabID, enabled)
}

func (b *browser) capture(project, tabID string, selection bool, source *scope, attach func(Reference)) {
	b.p.shell.Client.Invoke(func(ref Reference, err error) {
		if err != nil {
			b.group(project).err.Set(err.Error())
			return
		}
		if source != b.p.scope.Peek() {
			return
		}
		if attach != nil {
			attach(ref)
		}
	}, "browserCapture", project, tabID, selection)
}

func (b *browser) screenshot(project string, tab *webTab, source *scope, attach func([]byte)) {
	if tab == nil || tab.managed == nil {
		return
	}
	id := tab.managed.page.Peek().ID
	b.p.shell.Client.Invoke(func(data []byte, err error) {
		if err != nil {
			b.group(project).err.Set(err.Error())
			return
		}
		if source != b.p.scope.Peek() {
			return
		}
		if attach != nil {
			attach(data)
		}
	}, "browserScreenshot", project, id)
}

func (p *Panels) OpenBrowser(address string) {
	p.Show(Browser)
	id := p.scope.Peek().project
	if id == "" {
		return
	}
	g := p.browser.group(id)
	t := g.current.Peek()
	if t == nil || t.location.Peek() != "" {
		t = g.add(p.shell.Prefs.Bool("browser.private"))
		if address != "" {
			p.navigate(g, t, address)
		}
		return
	}
	if address != "" {
		p.navigate(g, t, address)
	}
}

func (p *Panels) closeBrowserTab(project string, g *browserTabs) {
	t := g.current.Peek()
	if t == nil {
		return
	}
	if t.managed != nil {
		page := t.managed.page.Peek()
		p.browser.action(project, map[string]any{"type": "close", "tabId": page.ID})
		return
	}
	g.remove(t)
}

func (p *Panels) navigate(g *browserTabs, t *webTab, address string) {
	target, err := browserAddress(address, p.shell.Prefs.Get("browser.search"))
	if err != nil {
		t.problem.Set(err.Error())
		return
	}
	t.problem.Set("")
	if t.managed != nil {
		page := t.managed.page.Peek()
		p.browser.action(g.project, map[string]any{"type": "navigate", "tabId": page.ID, "url": target})
		return
	}
	if t.view == nil || t.view.IsDestroyed() {
		if p.NewPage == nil {
			t.problem.Set("浏览器需要原生窗口")
			return
		}
		session := mygo.NewSession("biny-" + g.project)
		if t.private {
			session = mygo.NewEphemeralSession()
		}
		view, err := p.NewPage(mygo.WebViewOptions{URL: target, Page: mygo.PageOptions{Session: session, Untrusted: true, SwipeNavigation: true, DevTools: mygo.DevToolsEnabled}})
		if err != nil {
			t.problem.Set(err.Error())
			return
		}
		t.view = view
		page := view.Page()
		page.OnWillNavigate(func(e *mygo.NavigateEvent) {
			if !webURL(e.URL) {
				e.PreventDefault()
			}
		})
		page.OnDidNavigate(func(address string) {
			if t.view == view && webURL(address) {
				previous := t.location.Peek()
				t.location.Set(address)
				t.address.Set(updatedAddress(previous, t.address.Peek(), address))
				if !t.edited {
					t.draft.Set(address)
				}
				t.problem.Set("")
			}
		})
		page.OnPageTitleUpdated(func(e *mygo.TitleEvent) {
			if t.view == view && e.Title != "" {
				t.title.Set(e.Title)
				t.here()
			}
		})
		page.OnWillDownload(func(e *mygo.DownloadEvent) { p.browser.downloaded(e.Path, "started") })
		page.OnDownloadDone(func(d *mygo.Download) {
			switch {
			case d.Err == nil:
				p.browser.downloaded(d.Path, "completed")
			case !errors.Is(d.Err, mygo.ErrDownloadCanceled):
				p.browser.downloaded(d.Path, "failed")
			}
		})
		page.OnDidFailLoad(func(e *mygo.LoadError) {
			if t.view == view && e.Code != -999 {
				t.problem.Set(e.Description)
			}
		})
		page.SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
			if req.UserInitiated && webURL(req.URL) && t.view == view {
				p.shell.Client.Post(func() {
					if t.view == view {
						p.navigate(g, g.add(t.private), req.URL)
					}
				})
			}
			return nil
		})
	} else if err := t.view.Page().LoadURL(target); err != nil {
		t.problem.Set(err.Error())
		return
	}
	t.location.Set(target)
	t.address.Set(target)
	t.draft.Set(target)
	t.edited = false
}

// here 返回标签当前的网址。网页用脚本换地址时没有导航通知，要向网页取。
func (t *webTab) here() string {
	if t.view != nil && !t.view.IsDestroyed() {
		if address, previous := t.view.Page().URL(), t.location.Peek(); address != previous && webURL(address) {
			t.location.Set(address)
			t.address.Set(updatedAddress(previous, t.address.Peek(), address))
			if !t.edited {
				t.draft.Set(address)
			}
		}
	}
	return t.location.Peek()
}

func (p *Panels) browserView(project string) {
	if project == "" {
		return
	}
	b := p.browser
	g := b.group(project)
	toolbar(func() {
		toolButton("layers", 26, 15, "选择浏览器环境", func() {
			b.loadEnvironments()
			b.envOpen.Set(!b.envOpen.Peek())
		})
		if kit.Mac {
			// 读取本机浏览器的 Cookie 目前只支持 macOS。
			toolButton("key", 26, 15, "复用浏览器登录态", b.profiles.toggle)
		}
		toolButton("add", 26, 15, "新建标签页", func() { g.add(p.shell.Prefs.Bool("browser.private")) })
		toolButton("globe", 26, 15, "新建无痕标签页", func() { g.add(true) })
		ui.Box().Style(kit.Grow, st.MinWidth(0)).Children(func() {
			ui.Dynamic(func() {
				tabs, t := g.tabs.Get(), g.current.Get()
				if t == nil {
					ui.Text("浏览器").Style(st.SingleLine(true))
					return
				}
				title := t.title.Get()
				if t.managed != nil {
					page := t.managed.page.Get()
					title = page.Title
					if page.EnvironmentID != "default" && page.EnvironmentName != "" {
						title += " · " + page.EnvironmentName
					}
				}
				ui.Text(fmt.Sprintf("%d/%d  %s", slices.Index(tabs, t)+1, len(tabs), title)).Style(st.SingleLine(true), st.Width(st.Fill), st.TextColor(kit.Secondary))
			})
		})
		switchButton := toolButton("swap", 26, 15, "切换标签页", func() {
			tabs := g.tabs.Peek()
			if len(tabs) > 1 {
				if at := slices.Index(tabs, g.current.Peek()); at >= 0 {
					b.pick(g, tabs[(at+1)%len(tabs)])
				}
			}
		})
		switchButton.OnKey(func(e ui.KeyEvent) bool {
			tabs := g.tabs.Peek()
			next, ok := browserTabIndex(slices.Index(tabs, g.current.Peek()), len(tabs), e.Key)
			if !ok {
				return false
			}
			b.pick(g, tabs[next])
			return true
		})
		toolButton("expand", 26, 15, "切换浏览器宽度", func() { p.expanded.Set(!p.expanded.Peek()) })
		toolButton("close", 26, 15, "关闭标签页", func() { p.closeBrowserTab(project, g) })
	})
	ui.Dynamic(func() {
		if !b.envOpen.Get() {
			return
		}
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Padding(6, 8), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft), st.Wrap(true)).Children(func() {
			ui.Dynamic(func() {
				if failure := b.envFailure.Get(); failure != "" {
					ui.Text(failure).Role(ui.RoleAlert).Style(kit.Grow, text12, st.TextColor(kit.Red))
					textButton("refresh", "重试", 24, b.loadEnvironments)
					return
				}
				envs := b.environments.Get()
				if len(envs) == 0 {
					ui.Text("正在读取浏览器环境…").Style(text12, st.TextColor(kit.Tertiary))
					return
				}
				for _, env := range envs {
					env := env
					ui.ButtonBase().Label("使用环境 "+env.Name).FocusRing(false).OnClick(func() {
						b.envOpen.Set(false)
						b.action(project, map[string]any{"type": "new", "environmentId": env.ID})
					}).Style(st.Padding(4, 8), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), text12, st.TextColor(kit.Text), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() {
						ui.Text("使用环境 " + env.Name).Style(st.SingleLine(true))
					})
				}
			})
		})
	})
	b.profiles.view(g)
	ui.Show(func() bool { return g.err.Get() != "" }, func() {
		ui.Text(g.err).Role(ui.RoleAlert).Style(text12, st.TextColor(kit.Red), st.Padding(6, 10))
	})
	ui.Dynamic(func() { p.browser.preview(p.scope.Get().checkout).toolbar() })
	ui.DynamicOn(g.current.Get, func(t *webTab) {
		if t == nil {
			emptyState("globe", "新建标签页", "打开项目预览、本地服务或网站。", func() {
				textButton("add", "打开新标签页", 30, func() { g.add(p.shell.Prefs.Bool("browser.private")) })
			})
			return
		}
		if t.managed != nil {
			p.managedBrowserView(g, t)
			return
		}
		p.localBrowserView(g, t)
	})
}

func (p *Panels) managedBrowserView(g *browserTabs, t *webTab) {
	project := g.project
	b := p.browser
	current := t.managed.page
	act := func(kind string) func() {
		return func() { b.action(project, map[string]any{"type": kind, "tabId": current.Peek().ID}) }
	}
	// 地址栏不跟着网页状态重建，加载途中输入的内容和焦点才不会丢。
	toolbar(func() {
		toolButton("arrow-left", 24, 14, "后退", act("back")).Disabled(func() bool { return !current.Get().CanGoBack })
		toolButton("arrow-right", 24, 14, "前进", act("forward")).Disabled(func() bool { return !current.Get().CanGoForward })
		ui.DynamicOn(func() bool { return current.Get().Loading }, func(loading bool) {
			if loading {
				toolButton("close", 24, 14, "停止加载", act("stop"))
				return
			}
			toolButton("refresh", 24, 14, "重新加载网页", act("reload")).Disabled(func() bool { return current.Get().URL == "" })
		})
		p.addressInput(g, t)
		ui.Show(func() bool { return current.Get().Loading }, func() {
			miniSpinner().Role(ui.RoleStatus).Label("网页加载中")
		})
		toolButton("arrow-up-right", 24, 14, "访问", func() { p.navigate(g, t, t.address.Peek()) })
	})
	ui.Dynamic(func() {
		page := current.Get()
		toolbar(func() {
			toolButton("inspect", 24, 14, "检查元素", func() { b.inspect(project, page.ID, !page.Inspecting) }).
				Style(st.When(page.Inspecting, st.Background(kit.Fade(kit.Accent, 0.16)), st.TextColor(kit.Accent)))
			toolButton("camera", 24, 14, "截图添加到草稿", func() {
				b.screenshot(project, t, p.scope.Peek(), p.AttachImage)
			})
			toolButton("paperclip", 24, 14, "附加页面", func() {
				b.capture(project, page.ID, false, p.scope.Peek(), p.AttachReference)
			})
			if page.Selection != nil {
				textButton("", "附加所选元素", 24, func() {
					b.capture(project, page.ID, true, p.scope.Peek(), p.AttachReference)
				})
			}
			floatLabel := "在浮动窗口浏览"
			if page.Floating {
				floatLabel = "收回浮动窗口"
			}
			toolButton("pip", 24, 14, floatLabel, act("float"))
			if page.URL != "" {
				toolButton("external", 24, 14, "在系统浏览器中打开", func() { p.shell.OpenURL(page.URL) })
				toolButton("copy", 24, 14, "复制网址", func() { ui.Current().WriteClipboard(page.URL) })
			}
		})
		if page.Error != "" {
			ui.Row().Role(ui.RoleAlert).Style(st.Gap(8), st.Padding(8, 10), st.TextColor(kit.Red), text12).Children(func() {
				kit.Icon("warning", 14)
				ui.Text("网页加载失败：" + page.Error).Selectable().Style(kit.Grow)
				textButton("refresh", "重新加载", 24, act("reload"))
			})
		}
		if page.Inspecting {
			ui.Row().Role(ui.RoleStatus).Style(st.Gap(8), st.Padding(6, 10), text12, st.TextColor(kit.Secondary)).Children(func() {
				ui.Text("点击网页中的元素以选取")
			})
		}
		if page.InspectionError != "" {
			ui.Text("元素选取失败："+page.InspectionError).Role(ui.RoleAlert).Style(text12, st.TextColor(kit.Red), st.Padding(6, 10))
		}
		if page.Selection != nil {
			ui.Row().Role(ui.RoleStatus).Style(st.Gap(8), st.Padding(6, 10), text12, st.TextColor(kit.Secondary)).Children(func() {
				ui.Text("已选取 "+page.Selection.Tag+"："+firstNonEmpty(page.Selection.Text, page.Selection.Selector)).Style(kit.Grow, st.SingleLine(true))
			})
		}
	})
	// 标题和加载状态变化很频繁，网页区只在显示方式改变时重建，输入焦点才不会丢。
	c := ui.Current()
	ui.DynamicOn(func() string {
		switch page := t.managed.page.Get(); {
		case page.URL == "":
			return "输入网址或搜索"
		case page.Floating:
			return "正在浮动窗口中浏览"
		}
		return ""
	}, func(hint string) {
		if hint != "" {
			ui.Column().Style(rest, st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.Padding(18), st.TextColor(kit.Tertiary)).Children(func() {
				kit.Icon("globe", 28)
				ui.Text(hint).Style(text12, st.TextAlign(st.Center))
			})
			return
		}
		ui.Show(func() bool { return p.active(Browser) && !c.WindowHidden().Get() }, func() {
			page := t.managed.page.Peek()
			p.liveView(project, page.ID, page.Title)
		})
	})
}

// addressInput 是地址栏，Esc 还原成当前网址。
func (p *Panels) addressInput(g *browserTabs, t *webTab) ui.Element {
	input := ui.TextInput(t.address).Placeholder("输入网址或搜索").OnSubmit(func() { p.navigate(g, t, t.address.Peek()) }).Label("浏览器地址").Style(kit.Grow, text12)
	input.OnChange(func() { t.edited = true }).OnKey(func(e ui.KeyEvent) bool {
		if e.Key != ui.KeyEscape {
			return false
		}
		t.address.Set(firstNonEmpty(t.location.Peek(), t.address.Peek()))
		t.edited = false
		return true
	})
	p.browser.address = input
	return input
}

func (p *Panels) localBrowserView(g *browserTabs, t *webTab) {
	ui.Current().After(0, func() {
		if t.view != nil && t.view.IsDestroyed() {
			t.view = nil
			if t.location.Peek() != "" {
				address := t.location.Peek()
				t.location.Set("")
				p.navigate(g, t, address)
			}
		}
	})
	withPage := func(f func(*mygo.Page)) func() {
		return func() {
			if t.view != nil && !t.view.IsDestroyed() {
				f(t.view.Page())
			}
		}
	}
	toolbar(func() {
		toolButton("arrow-left", 24, 14, "后退", withPage((*mygo.Page).GoBack))
		toolButton("arrow-right", 24, 14, "前进", withPage((*mygo.Page).GoForward))
		toolButton("refresh", 24, 14, "重新加载网页", withPage((*mygo.Page).Reload))
		address := p.addressInput(g, t)
		if t.focusAddress {
			address.AutoFocus()
			t.focusAddress = false
			ui.Current().After(0, func() { address.Focus() })
		}
		toolButton("arrow-up-right", 24, 14, "访问", func() { p.navigate(g, t, t.address.Peek()) })
	})
	ui.Show(func() bool { return t.problem.Get() != "" }, func() {
		ui.Text(t.problem).Role(ui.RoleAlert).Style(text12, st.TextColor(kit.Red), st.Padding(8))
	})
	ui.Show(func() bool { return t.location.Get() != "" }, func() {
		toolbar(func() {
			toolButton("external", 24, 14, "在系统浏览器中打开", func() { p.shell.OpenURL(t.here()) })
			toolButton("copy", 24, 14, "复制网址", func() { ui.Current().WriteClipboard(t.here()) })
			toolButton("camera", 24, 14, "截图添加到草稿", func() {
				if t.view == nil || p.AttachImage == nil {
					return
				}
				view := t.view
				source := p.scope.Peek()
				go func() {
					data, err := view.CapturePage()
					p.shell.Client.Post(func() {
						if err != nil {
							p.shell.Fail(err)
							return
						}
						if p.scope.Peek() == source && t.view == view {
							p.AttachImage(data)
						}
					})
				}()
			})
			toolButton("wrench", 24, 14, "开发者工具", withPage((*mygo.Page).OpenDevTools))
			textButton("", "引用网址", 24, func() {
				if p.Draft != nil {
					p.Draft(t.here())
				}
			})
		})
		ui.Show(func() bool { return p.active(Browser) }, func() {
			if t.view != nil && !t.view.IsDestroyed() {
				page := ui.WebView(t.view).Style(rest)
				if p.MarkWeb != nil {
					p.MarkWeb(page, t.view)
				}
			}
		})
	}, func() {
		ui.Show(func() bool { return !t.focusAddress }, func() {
			emptyState("globe", "输入网址或搜索", "本地服务可以直接输入 localhost:端口。", nil)
		})
	})
}

func (p *Panels) ClearBrowser(project string) {
	g := p.browser.group(project)
	for _, t := range g.tabs.Peek() {
		if !t.private && t.managed == nil {
			g.remove(t)
		}
	}
	go func() {
		err := mygo.NewSession("biny-" + project).ClearData(mygo.SiteDataAll)
		p.shell.Client.Post(func() {
			if err != nil {
				p.shell.Fail(err)
			} else {
				p.shell.Tell("已清除当前项目的浏览器数据")
			}
		})
	}()
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}
