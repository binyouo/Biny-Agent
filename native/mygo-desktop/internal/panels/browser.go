package panels

import (
	"fmt"
	"net"
	"net/url"
	"slices"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type PageFactory func(mygo.WebViewOptions) (*mygo.WebView, error)
type browser struct {
	p         *Panels
	byProject map[string]*browserTabs
	previews  map[string]*projectPreview
}
type browserTabs struct {
	tabs    *ui.Signal[[]*webTab]
	current *ui.Signal[*webTab]
	project string
}
type webTab struct {
	view                                     *mygo.WebView
	title, location, address, draft, problem *ui.Signal[string]
	private                                  bool
	edited                                   bool
}

func newBrowser(p *Panels) *browser {
	return &browser{p: p, byProject: map[string]*browserTabs{}, previews: map[string]*projectPreview{}}
}
func (b *browser) group(id string) *browserTabs {
	if b.byProject[id] == nil {
		b.byProject[id] = &browserTabs{project: id, tabs: ui.NewSignalFunc[[]*webTab](nil, nil), current: ui.NewSignal[*webTab](nil)}
	}
	return b.byProject[id]
}
func (g *browserTabs) add(private bool) *webTab {
	t := &webTab{title: ui.NewSignal("新标签页"), location: ui.NewSignal(""), address: ui.NewSignal(""), draft: ui.NewSignal(""), problem: ui.NewSignal(""), private: private}
	g.tabs.Set(append(slices.Clone(g.tabs.Peek()), t))
	g.current.Set(t)
	return t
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
	if t.view != nil {
		t.view.Destroy()
		t.view = nil
	}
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
	}
	if address != "" {
		p.navigate(g, t, address)
	}
}
func (p *Panels) navigate(g *browserTabs, t *webTab, address string) {
	target, err := browserAddress(address, p.shell.Prefs.Get("browser.search"))
	if err != nil {
		t.problem.Set(err.Error())
		return
	}
	t.problem.Set("")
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
				t.location.Set(address)
				t.address.Set(address)
				if !t.edited {
					t.draft.Set(address)
				}
				t.problem.Set("")
			}
		})
		page.OnPageTitleUpdated(func(e *mygo.TitleEvent) {
			if t.view == view && e.Title != "" {
				t.title.Set(e.Title)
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
func (p *Panels) browserView(project string) {
	if project == "" {
		return
	}
	g := p.browser.group(project)
	toolbar(func() {
		toolButton("add", 26, 15, "新建标签页", func() { g.add(p.shell.Prefs.Bool("browser.private")) })
		toolButton("globe", 26, 15, "新建无痕标签页", func() { g.add(true) })
		ui.Box().Style(kit.Grow).Children(func() {
			ui.Dynamic(func() {
				tabs, t := g.tabs.Get(), g.current.Get()
				if t == nil {
					ui.Text("浏览器")
					return
				}
				ui.ButtonBase().Label("切换标签页").Style(st.Width(st.Fill)).OnClick(func() {
					if len(tabs) > 1 {
						g.current.Set(tabs[(slices.Index(tabs, t)+1)%len(tabs)])
					}
				}).Children(func() {
					ui.Text(func() string {
						prefix := ""
						if t.private {
							prefix = "无痕 · "
						}
						return fmt.Sprintf("%d/%d  %s%s", slices.Index(tabs, t)+1, len(tabs), prefix, t.title.Get())
					}).Style(st.SingleLine(true), st.Width(st.Fill))
				}).ContextMenu(func(menu *ui.Menu) {
					for _, item := range tabs {
						menu.Item(item.title.Peek()).OnClick(func() { g.current.Set(item) })
					}
				})
			})
		})
		toolButton("expand", 26, 15, "切换浏览器宽度", func() { p.expanded.Set(!p.expanded.Peek()) })
		toolButton("close", 26, 15, "关闭标签页", func() {
			if t := g.current.Peek(); t != nil {
				g.remove(t)
			}
		})
	})
	ui.Dynamic(func() { p.browser.preview(project).toolbar() })
	ui.DynamicOn(g.current.Get, func(t *webTab) {
		if t == nil {
			emptyState("globe", "新建标签页", "打开项目预览、本地服务或网站。", func() {
				textButton("add", "打开新标签页", 30, func() { g.add(p.shell.Prefs.Bool("browser.private")) })
			})
			return
		}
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
		visit := func() { p.navigate(g, t, t.draft.Peek()) }
		toolbar(func() {
			toolButton("arrow-left", 24, 14, "后退", withPage((*mygo.Page).GoBack))
			toolButton("arrow-right", 24, 14, "前进", withPage((*mygo.Page).GoForward))
			toolButton("refresh", 24, 14, "重新加载网页", withPage((*mygo.Page).Reload))
			address := ui.TextInput(t.draft).Placeholder("输入网址或搜索").OnSubmit(visit).Label("浏览器地址")
			address.OnChange(func() { t.edited = true }).OnKey(func(e ui.KeyEvent) bool {
				if e.Key != ui.KeyEscape {
					return false
				}
				t.draft.Set(firstNonEmpty(t.location.Peek(), t.address.Peek()))
				t.edited = false
				return true
			})
			address.Style(kit.Grow, text12)
			toolButton("arrow-up-right", 24, 14, "访问", visit)
		})
		ui.Show(func() bool { return t.problem.Get() != "" }, func() { ui.Text(t.problem).Style(text12, st.TextColor(kit.Red), st.Padding(8)) })
		ui.Show(func() bool { return t.location.Get() != "" }, func() {
			toolbar(func() {
				toolButton("arrow-up-right", 24, 14, "在系统浏览器中打开", func() { p.shell.OpenURL(t.location.Peek()) })
				toolButton("copy", 24, 14, "复制网址", func() { ui.Current().WriteClipboard(t.location.Peek()) })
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
						p.Draft(t.location.Peek())
					}
				})
			})
			ui.Show(func() bool { return p.active(Browser) }, func() {
				if t.view != nil && !t.view.IsDestroyed() {
					ui.WebView(t.view).Style(rest)
				}
			})
		}, func() {
			emptyState("globe", "输入网址或搜索", "本地服务可以直接输入 localhost:端口。", nil)
		})
	})
}
func (p *Panels) ClearBrowser(project string) {
	g := p.browser.group(project)
	for _, t := range g.tabs.Peek() {
		if !t.private {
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
