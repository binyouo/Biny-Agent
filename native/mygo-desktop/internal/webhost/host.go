// Package webhost 替后台进程持有网页和小窗口。后台是普通的 Node 进程，经由适配器的窗口通道调用这里，
// 对应的一侧在 src/desktop/bridge/electron，请求和事件的名称以那边为准。
package webhost

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/webinput"
	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/native" // 引入后 ui.NativeView 才能显示系统视图。
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var errGone = errors.New("网页或窗口已关闭")

// Host 是全部网页和小窗口。只能在主线程使用。
type Host struct {
	emit     func(name string, payload map[string]any)
	owner    *mygo.Window
	pages    map[string]*page
	windows  map[string]*window
	sessions map[string]*mygo.Session
	proxy    json.RawMessage
	watching bool
	awake    func()
}

// New 创建空的宿主。emit 把事件交给后台，按调用顺序送达。
func New(emit func(name string, payload map[string]any)) *Host {
	return &Host{emit: emit, pages: map[string]*page{}, windows: map[string]*window{}, sessions: map[string]*mygo.Session{}}
}

// Reset 关掉后台留下的网页和窗口。后台退出或重启后旧的编号都不再有效。
func (h *Host) Reset() {
	for _, w := range h.windows {
		w.native.Destroy()
	}
	for _, p := range h.pages {
		p.destroy()
	}
	clear(h.windows)
	clear(h.pages)
	clear(h.sessions)
	if h.awake != nil {
		h.awake()
		h.awake = nil
	}
}

type rect struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

func toRect(r mygo.Rectangle) rect { return rect{r.X, r.Y, r.Width, r.Height} }
func (r rect) native() mygo.Rectangle {
	return mygo.Rectangle{X: r.X, Y: r.Y, Width: r.Width, Height: r.Height}
}
func (h *Host) event(name, id string, v map[string]any) {
	if v == nil {
		v = map[string]any{}
	}
	v["id"] = id
	h.emit(name, v)
}

type sessionRef struct {
	// Name 是要保留的分区名，为空时只在内存里。Key 区分同一次运行里的多个内存分区。
	Name, Key, Proxy, Username, Password string
	// Guarded 表示分区里的网页不能访问本机和内网。
	Guarded bool
}

func (h *Host) session(ref sessionRef) (*mygo.Session, error) {
	key := ref.Name + "\n" + ref.Key
	if s := h.sessions[key]; s != nil {
		return s, nil
	}
	options := mygo.SessionOptions{Name: ref.Name, Ephemeral: ref.Name == ""}
	if ref.Proxy != "" {
		options.Proxy = &mygo.SessionProxyConfig{HTTPProxy: ref.Proxy, Username: ref.Username, Password: ref.Password}
	}
	s, err := mygo.NewSessionWithOptions(options)
	if err == nil {
		h.sessions[key] = s
	}
	return s, err
}

type cookie struct {
	Name     string  `json:"name"`
	Value    string  `json:"value"`
	Domain   string  `json:"domain"`
	Path     string  `json:"path"`
	Secure   bool    `json:"secure"`
	HTTPOnly bool    `json:"httpOnly"`
	SameSite string  `json:"sameSite"`
	Expires  float64 `json:"expires,omitempty"`
}

func (c cookie) native() mygo.Cookie {
	n := mygo.Cookie{Name: c.Name, Value: c.Value, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly, SameSite: mygo.CookieSameSite(c.SameSite)}
	if c.Expires > 0 {
		n.Expires = time.Unix(int64(c.Expires), 0)
	}
	return n
}

// Call 执行一个请求。done 可能在别的协程里调用。
func (h *Host) Call(op string, body json.RawMessage, done func(any, error)) {
	switch op {
	case "session.cookies", "session.setCookie", "session.deleteCookie", "session.clear":
		var in struct {
			Session sessionRef
			Cookie  cookie
		}
		if err := json.Unmarshal(body, &in); err != nil {
			done(nil, err)
			return
		}
		session, err := h.session(in.Session)
		if err != nil {
			done(nil, err)
			return
		}
		go func() { done(sessionCall(session, op, in.Cookie)) }()
		return
	case "page.create":
		var in pageOptions
		if err := json.Unmarshal(body, &in); err != nil {
			done(nil, err)
			return
		}
		if !in.Session.Guarded {
			done(nil, h.createPage(in, nil))
			return
		}
		go func() {
			rules, err := blockPrivate()
			mygo.RunOnMain(func() {
				// 没有规则就不能保证挡住本机地址，宁可不打开。
				if err == nil {
					err = h.createPage(in, []*mygo.ContentRules{rules})
				}
				done(nil, err)
			})
		}()
		return
	case "window.create":
		var in windowOptions
		if err := json.Unmarshal(body, &in); err != nil {
			done(nil, err)
			return
		}
		done(h.createWindow(in))
		return
	case "session.forget":
		var in struct{ Session sessionRef }
		if err := json.Unmarshal(body, &in); err != nil {
			done(nil, err)
			return
		}
		delete(h.sessions, in.Session.Name+"\n"+in.Session.Key)
		done(nil, nil)
		return
	case "system.start":
		done(h.startSystem(), nil)
		return
	case "system.permissions":
		done(permissions(), nil)
		return
	case "system.proxy":
		// 网页引擎创建分区后不能更换代理，后台重启时要用回同一个端口和密码。
		h.proxy = slices.Clone(body)
		done(nil, nil)
		return
	case "system.awake":
		var in struct{ On bool }
		if err := json.Unmarshal(body, &in); err != nil {
			done(nil, err)
			return
		}
		if h.awake != nil {
			h.awake()
			h.awake = nil
		}
		if in.On {
			h.awake = mygo.Power.KeepAwake("Biny 正在操作电脑", true)
		}
		done(nil, nil)
		return
	case "clipboard.write":
		var in struct {
			Text  string
			Image []byte
		}
		if err := json.Unmarshal(body, &in); err != nil {
			done(nil, err)
			return
		}
		if in.Image != nil {
			done(nil, mygo.Clipboard.WriteImage(in.Image))
			return
		}
		mygo.Clipboard.WriteText(in.Text)
		done(nil, nil)
		return
	case "clipboard.read":
		done(map[string]any{"text": mygo.Clipboard.ReadText(), "image": mygo.Clipboard.ReadImage()}, nil)
		return
	}
	var in call
	if err := json.Unmarshal(body, &in); err != nil {
		done(nil, err)
		return
	}
	if w := h.windows[in.ID]; w != nil && len(op) > 7 && op[:7] == "window." {
		done(nil, w.call(op, in))
		return
	}
	p := h.pages[in.ID]
	if p == nil || p.view.IsDestroyed() {
		done(nil, errGone)
		return
	}
	p.call(op, in, done)
}

func sessionCall(s *mygo.Session, op string, c cookie) (any, error) {
	switch op {
	case "session.setCookie":
		return nil, s.Cookies.Set(c.native())
	case "session.deleteCookie":
		return nil, s.Cookies.Delete(c.native())
	case "session.clear":
		return nil, s.ClearData(mygo.SiteDataAll)
	}
	list, err := s.Cookies.List(mygo.CookieFilter{})
	if err != nil {
		return nil, err
	}
	out := make([]cookie, 0, len(list))
	for _, c := range list {
		item := cookie{Name: c.Name, Value: c.Value, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly, SameSite: string(c.SameSite)}
		if !c.Expires.IsZero() {
			item.Expires = float64(c.Expires.Unix())
		}
		out = append(out, item)
	}
	return out, nil
}

// startSystem 返回显示器信息，之后显示器变化、锁屏和休眠都会通知后台。
func (h *Host) startSystem() any {
	displays := func() map[string]any {
		list := []map[string]any{}
		primary := mygo.Screen.PrimaryDisplay().ID
		for _, d := range mygo.Screen.Displays() {
			list = append(list, map[string]any{"id": d.ID, "bounds": toRect(d.Bounds), "workArea": toRect(d.WorkArea), "scaleFactor": d.ScaleFactor, "primary": d.ID == primary})
		}
		return map[string]any{"displays": list}
	}
	if !h.watching {
		h.watching = true
		mygo.Screen.OnDisplaysChanged(func() { h.emit("system.displays", displays()) })
		power := func(name string) func() {
			return func() { h.emit("system.power", map[string]any{"event": name}) }
		}
		mygo.Power.OnSuspend(power("suspend"))
		mygo.Power.OnResume(power("resume"))
		mygo.Power.OnLockScreen(power("lock-screen"))
		mygo.Power.OnUnlockScreen(power("unlock-screen"))
	}
	start := displays()
	for name, granted := range permissions() {
		start[name] = granted
	}
	if h.proxy != nil {
		start["proxy"] = h.proxy
	}
	return start
}

// call 是对已有网页或窗口的操作，各操作只用到其中几项。
type call struct {
	ID, URL, HTML, Base, Code, Text, Title, Token, Page string
	Accept, On                                          bool
	Zoom, Opacity                                       float64
	Bounds                                              rect
	Input                                               webinput.Event
	Commands                                            []string
	// Clip 只截网页的一块，坐标从网页内容的左上角算起。
	Clip *rect
}

type pageOptions struct {
	ID          string
	Session     sessionRef
	Width       float64
	Height      float64
	Transparent bool
	UserAgent   string
}

type page struct {
	host          *Host
	id            string
	view          *mygo.WebView
	width, height float64
	// parked 表示网页没有显示在任何窗口里。
	parked bool
	// popups 允许网页用 window.open 打开与自己关联的登录窗口，其余打开新窗口的请求交给后台决定。
	popups bool
	// local 是 Biny 自己的页面，从本机文件载入，不能导航到别处。
	local     bool
	downloads map[string]*download
	last      string
	native    *delegateState
}

// NativeView 让网页能放进任何一个窗口的界面。
func (p *page) NativeView() uintptr {
	if p.view.IsDestroyed() {
		return 0
	}
	return p.view.Page().NativeHandle()
}

func (h *Host) createPage(in pageOptions, rules []*mygo.ContentRules) error {
	session, err := h.session(in.Session)
	if err != nil {
		return err
	}
	if h.owner == nil || h.owner.IsDestroyed() {
		// 网页属于这个从不显示的窗口，主窗口关闭后仍然活着。
		h.owner = mygo.NewWindow(mygo.WindowOptions{Hidden: true, Frameless: true, SkipTaskbar: true, Width: 100, Height: 100, Content: ui.View(func() {})})
	}
	view, err := h.owner.NewWebView(mygo.WebViewOptions{Transparent: in.Transparent, Page: mygo.PageOptions{
		Session: session, ContentRules: rules, Untrusted: true, SwipeNavigation: true, PinchZoom: true, DevTools: mygo.DevToolsEnabled,
		UserAgent: in.UserAgent, UserAgentSuffix: userAgentSuffix, BackgroundThrottling: mygo.ThrottlingOff,
	}})
	if err != nil {
		return err
	}
	p := &page{host: h, id: in.ID, view: view, width: in.Width, height: in.Height, downloads: map[string]*download{}}
	h.pages[in.ID] = p
	page := view.Page()
	page.OnWillNavigate(func(e *mygo.NavigateEvent) {
		if !allowed(e.URL, p.local) {
			e.PreventDefault()
			// 小窗口里的按钮用自定义地址把操作告诉后台。
			h.event("page.blocked", p.id, map[string]any{"url": e.URL})
		}
	})
	page.OnDidNavigate(func(url string) { p.state("navigate") })
	page.OnDOMReady(func() { p.state("dom-ready") })
	page.OnDidFinishLoad(func() { p.state("finish") })
	page.OnDidFailLoad(func(e *mygo.LoadError) {
		h.event("page.fail", p.id, map[string]any{"url": e.URL, "code": e.Code, "description": e.Description})
	})
	page.OnRenderProcessGone(func(reason string) { h.event("page.gone", p.id, map[string]any{"reason": reason}) })
	page.OnPageTitleUpdated(func(e *mygo.TitleEvent) { e.PreventDefault(); p.state("title") })
	page.SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		if p.popups && rules == nil && req.UserInitiated && (req.URL == "" || req.URL == "about:blank" || allowed(req.URL, false)) {
			return &mygo.WindowOptions{Title: "Biny 浏览器", Width: 620, Height: 760, Page: mygo.PageOptions{Untrusted: true, UserAgentSuffix: userAgentSuffix}}
		}
		h.event("page.open", p.id, map[string]any{"url": req.URL})
		return nil
	})
	p.watchDownloads()
	p.native = attachDelegate(p)
	if in.Session.Guarded {
		disableWebRTC(p)
	}
	p.park()
	return nil
}

// state 把网页当前的地址、标题和加载状态交给后台。地址是已经打开的那个，正要去的另放在 target，离开前可能还要询问用户。reason 为空时只在确有变化时发送。
func (p *page) state(reason string) {
	if p.view.IsDestroyed() || p.host.pages[p.id] != p {
		return
	}
	page := p.view.Page()
	now := map[string]any{"url": committedURL(p), "title": pageTitle(p), "loading": page.IsLoading(), "canGoBack": page.CanGoBack(), "canGoForward": page.CanGoForward()}
	key := fmt.Sprint(now)
	if reason == "" && key == p.last {
		return
	}
	p.last = key
	now["reason"] = reason
	if reason == "start" || reason == "redirect" {
		now["target"] = page.URL()
	}
	p.host.event("page.state", p.id, now)
}

func (p *page) park() {
	p.parked = true
	if err := webinput.Park(p.NativeView(), p.width, p.height); err != nil && !errors.Is(err, webinput.ErrUnsupported) {
		p.host.event("page.fail", p.id, map[string]any{"url": "", "code": 0, "description": err.Error()})
	}
}

func (p *page) destroy() {
	delete(p.host.pages, p.id)
	p.cancelDownloads()
	detachDelegate(p)
	webinput.Forget(p.NativeView())
	p.view.Destroy()
}

// Show 在界面里放置一个网页，离开界面后网页回到后台继续运行。没有这个网页时返回 false。
func (h *Host) Show(id string, style ...st.Attr) (ui.Element, *mygo.WebView, bool) {
	p := h.pages[id]
	if p == nil {
		return ui.Element{}, nil, false
	}
	p.parked = false
	ui.OnCleanup(func() {
		// 界面先收起原来的位置，再把网页放回后台。
		mygo.RunOnMain(func() {
			if h.pages[id] == p && !p.parked {
				p.park()
			}
		})
	})
	return ui.NativeView(p).Style(style...), p.view, true
}

func (p *page) call(op string, in call, done func(any, error)) {
	page := p.view.Page()
	switch op {
	case "page.load":
		done(nil, page.LoadURL(in.URL))
	case "page.file":
		p.local = true
		done(nil, page.LoadFile(in.URL))
	case "page.html":
		page.LoadHTML(in.HTML, in.Base)
		done(nil, nil)
	case "page.reload":
		page.Reload()
		done(nil, nil)
	case "page.stop":
		page.Stop()
		done(nil, nil)
	case "page.back":
		page.GoBack()
		done(nil, nil)
	case "page.forward":
		page.GoForward()
		done(nil, nil)
	case "page.zoom":
		page.SetZoomFactor(in.Zoom)
		done(nil, nil)
	case "page.focus":
		p.view.Focus()
		done(nil, nil)
	case "page.close":
		p.destroy()
		p.host.event("page.closed", p.id, nil)
		done(nil, nil)
	case "page.size":
		p.width, p.height = float64(in.Bounds.Width), float64(in.Bounds.Height)
		if p.parked {
			p.park()
		}
		done(nil, nil)
	case "page.input":
		err := webinput.Send(p.NativeView(), in.Input)
		if err == nil {
			err = webinput.Commands(p.NativeView(), in.Commands)
		}
		done(nil, err)
	case "page.popups":
		p.popups = in.On
		done(nil, nil)
	case "page.history":
		done(history(p), nil)
	case "page.saveDownload":
		done(nil, p.saveDownload(in.Token, in.URL))
	case "page.dialog":
		done(nil, answerDialog(p, in.Token, in.Accept, in.Text))
	case "page.eval":
		go func() { done(page.EvalContext(context.Background(), in.Code)) }()
	case "page.pdf":
		go func() {
			data, err := page.PrintToPDF(mygo.PDFOptions{Background: true})
			done(base64.StdEncoding.EncodeToString(data), err)
		}()
	case "page.capture":
		p.capture(in, done)
	default:
		done(nil, fmt.Errorf("未知的网页操作：%s", op))
	}
}

// capture 截取网页。要截的部分不在视口里时，临时滚到顶部并把网页撑大，截完恢复。
func (p *page) capture(in call, done func(any, error)) {
	finish := func(data []byte, err error) { done(base64.StdEncoding.EncodeToString(data), err) }
	if in.Clip == nil {
		go func() { finish(p.view.CapturePage()) }()
		return
	}
	area := *in.Clip
	go func() {
		view, err := mygo.EvalAs[[4]float64](p.view.Page(), "[scrollX, scrollY, innerWidth, innerHeight]")
		if err != nil {
			finish(nil, err)
			return
		}
		x, y := area.X-int(view[0]), area.Y-int(view[1])
		if x >= 0 && y >= 0 && float64(x+area.Width) <= view[2] && float64(y+area.Height) <= view[3] {
			data, err := p.view.CapturePage()
			if err == nil {
				data, err = crop(data, rect{x, y, area.Width, area.Height}, view[2])
			}
			finish(data, err)
			return
		}
		width := max(view[2], float64(area.X+area.Width))
		restore := make(chan func(), 1)
		mygo.RunOnMain(func() {
			undo, stretchErr := webinput.Stretch(p.NativeView(), width, max(view[3], float64(area.Y+area.Height)))
			err = stretchErr
			restore <- undo
		})
		undo := <-restore
		if err != nil {
			finish(nil, err)
			return
		}
		// 等网页按新的大小排好版并画出来。
		_, err = mygo.EvalAs[bool](p.view.Page(), "new Promise(r => { scrollTo({ left: 0, top: 0, behavior: 'instant' }); requestAnimationFrame(() => requestAnimationFrame(() => r(true))); setTimeout(() => r(true), 500); })")
		var data []byte
		if err == nil {
			if data, err = p.view.CapturePage(); err == nil {
				data, err = crop(data, area, width)
			}
		}
		mygo.RunOnMain(undo)
		_, _ = mygo.EvalAs[bool](p.view.Page(), fmt.Sprintf("new Promise(r => { requestAnimationFrame(() => { scrollTo({ left: %f, top: %f, behavior: 'instant' }); r(true); }); setTimeout(() => r(true), 500); })", view[0], view[1]))
		finish(data, err)
	}()
}
