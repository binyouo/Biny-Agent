package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
)

// 画面区是一张随应用分发的网页：解码实时画面、换算鼠标键盘。请求何时发送、画面处于什么状态由这里决定。
// 命令和消息的格式见 src/desktop/renderer/src/remoteClient/screenPage.ts。
type screenCommand struct {
	Type    string          `json:"type"`
	Push    json.RawMessage `json:"push,omitempty"`
	Control bool            `json:"control,omitempty"`
}

type screenMessage struct {
	Type  string          `json:"type"`
	Input json.RawMessage `json:"input,omitempty"`
	View  json.RawMessage `json:"view,omitempty"`
	Shown bool            `json:"shown,omitempty"`
	Live  bool            `json:"live,omitempty"`
}

var (
	remoteScreenEvent = mygo.NewEvent[screenCommand]("remoteScreen")
	bindRemoteScreen  = sync.OnceFunc(func() { mygo.BindAs("RemoteScreen", remoteScreenService{}) })
	// remoteScreenPages 按调用方页面找到所属的画面，别的页面调用时没有作用。
	remoteScreenPages sync.Map
)

type remoteScreenService struct{}

// Post 收下画面区的一批消息。页面等上一批返回后才交下一批，先后顺序不变。
func (remoteScreenService) Post(ctx context.Context, batch []screenMessage) {
	if screen, ok := remoteScreenPages.Load(mygo.CallerPage(ctx)); ok {
		s := screen.(*remoteScreen)
		s.r.chat.client.Post(func() { s.receive(batch) })
	}
}

type screenPhase int

const (
	screenIdle screenPhase = iota
	screenStarting
	screenStreaming
	screenEnded
	screenFailed
)

const (
	screenDesktop = "desktop"
	screenAgent   = "agent"
)

type screenStats struct {
	Codec                           string
	FPS, Kbps, RTTMs, Width, Height float64
}

type remoteScreen struct {
	r               *RemoteClient
	target, quality *ui.Signal[string]
	audio           *ui.Signal[bool]
	phase           *ui.Signal[screenPhase]
	// message 是结束或失败的原因，notice 是几秒后消失的提示。
	message, notice *ui.Signal[string]
	label           *ui.Signal[string]
	shown, live     *ui.Signal[bool]
	stats           *ui.Signal[screenStats]

	web     *ui.Signal[*mygo.WebView]
	ready   *ui.Signal[bool]
	failure *ui.Signal[string]
	// tell 把命令交给画面区。
	tell func(screenCommand)

	// session 随每次开始和停止递增，旧画面的回复据此丢弃。
	session     int
	view        json.RawMessage
	queue       []params
	sending     bool
	noticeTimer *time.Timer
	closed      bool
}

func newRemoteScreen(r *RemoteClient) *remoteScreen {
	failure := ""
	if r.window.NewPage == nil {
		failure = "此窗口无法显示电脑画面。"
	}
	return &remoteScreen{
		r: r, target: ui.NewSignal(screenDesktop), quality: ui.NewSignal("hd"), audio: ui.NewSignal(false), phase: ui.NewSignal(screenIdle),
		message: ui.NewSignal(""), notice: ui.NewSignal(""), label: ui.NewSignal(""), shown: ui.NewSignal(false), live: ui.NewSignal(false), stats: ui.NewSignal(screenStats{}),
		web: ui.NewSignal[*mygo.WebView](nil), ready: ui.NewSignal(false), failure: ui.NewSignal(failure), tell: func(screenCommand) {},
	}
}

func (s *remoteScreen) active() bool {
	phase := s.phase.Get()
	return phase == screenStarting || phase == screenStreaming
}

func (s *remoteScreen) controlling() bool {
	return s.target.Get() == screenDesktop && s.phase.Get() == screenStreaming
}

func (s *remoteScreen) setPhase(phase screenPhase, message string) {
	s.message.Set(message)
	s.phase.Set(phase)
	s.tell(screenCommand{Type: "control", Control: ui.Untrack(s.controlling)})
}

func (s *remoteScreen) start(target string) {
	if !s.r.online.Peek() || !s.ready.Peek() {
		return
	}
	s.session++
	s.target.Set(target)
	s.clear()
	s.setNotice("")
	s.setPhase(screenStarting, "")
	input := params{"method": "screen.start", "target": target, "quality": s.quality.Peek()}
	if s.view != nil {
		input["view"] = s.view
	}
	// 电脑支持时先发截图帧，同时在后台建立实时画面，连通后自动换过去。
	if s.r.host.Peek().ScreenRTC {
		input["rtc"] = params{"audio": s.audio.Peek()}
	}
	s.send(params{"key": s.session, "input": input})
}

func (s *remoteScreen) stop() {
	active := ui.Untrack(s.active)
	s.session++
	s.clear()
	s.setPhase(screenIdle, "")
	if active {
		s.request(params{"method": "screen.stop"})
	}
}

func (s *remoteScreen) clear() {
	s.label.Set("")
	s.stats.Set(screenStats{})
	s.shown.Set(false)
	s.live.Set(false)
	s.tell(screenCommand{Type: "clear"})
}

// end 结束画面，最后一帧留在原处。
func (s *remoteScreen) end(message string) {
	s.session++
	s.stats.Set(screenStats{})
	s.tell(screenCommand{Type: "still"})
	s.setPhase(screenEnded, message)
}

// disconnected 在断线或换了线路后执行，电脑上的画面已随旧通道结束。
func (s *remoteScreen) disconnected() {
	s.queue = nil
	if ui.Untrack(s.active) {
		s.end("与电脑的连接断开了。")
	}
}

func (s *remoteScreen) close() {
	if ui.Untrack(s.active) {
		// 关窗时自己的请求会被放弃，由主窗口送出。
		s.r.owner.main.client.Op("remote.screen", params{"window": s.r.id, "requests": []params{{"input": params{"method": "screen.stop"}}}}, nil, nil)
	}
	s.closed = true
	s.session++
	s.queue = nil
	if s.noticeTimer != nil {
		s.noticeTimer.Stop()
	}
}

// choose 在看着时换目标立即重新开始；没在看时只选中，等点「开始」。
func (s *remoteScreen) choose(target string) {
	if target == s.target.Peek() {
		return
	}
	if ui.Untrack(s.active) {
		s.start(target)
		return
	}
	s.target.Set(target)
}

func (s *remoteScreen) setQuality(quality string) {
	s.quality.Set(quality)
	if s.phase.Peek() == screenStreaming {
		s.request(params{"method": "screen.update", "quality": quality})
	}
}

// setAudio 换声音要让电脑重新采集，期间先看逐帧画面。
func (s *remoteScreen) setAudio(on bool) {
	s.audio.Set(on)
	if s.phase.Peek() == screenStreaming {
		s.stats.Set(screenStats{})
		s.tell(screenCommand{Type: "still"})
		s.request(params{"method": "screen.update", "audio": on})
	}
}

func (s *remoteScreen) setNotice(text string) {
	if s.noticeTimer != nil {
		s.noticeTimer.Stop()
		s.noticeTimer = nil
	}
	s.notice.Set(text)
	if text == "" {
		return
	}
	var timer *time.Timer
	timer = time.AfterFunc(4*time.Second, func() {
		s.r.chat.client.Post(func() {
			if timer == s.noticeTimer {
				s.notice.Set("")
			}
		})
	})
	s.noticeTimer = timer
}

func (s *remoteScreen) request(input any) { s.send(params{"input": input}) }

// send 按顺序送出请求：前一批交到后台后才交下一批，点按和滚动的先后才不会错。
func (s *remoteScreen) send(request params) {
	if s.closed || !s.r.online.Peek() {
		return
	}
	s.queue = append(s.queue, request)
	s.flush()
}

func (s *remoteScreen) flush() {
	if s.sending || len(s.queue) == 0 {
		return
	}
	batch := s.queue[:min(len(s.queue), 200)]
	s.queue = s.queue[len(batch):]
	s.sending = true
	s.r.chat.call("remote.screen", params{"window": s.r.id, "requests": batch}, nil, func(err error) {
		s.sending = false
		if err != nil && ui.Untrack(s.active) {
			s.setNotice(err.Error())
		}
		s.flush()
	})
}

// reply 处理主机的回复。只有「开始」带着编号，其余请求失败时才有回复。
func (s *remoteScreen) reply(key *int, method string, result json.RawMessage, failed string) {
	if key != nil {
		if *key != s.session {
			return
		}
		if failed != "" {
			s.setPhase(screenFailed, failed)
			return
		}
		var started struct{ Label string }
		_ = json.Unmarshal(result, &started)
		s.label.Set(started.Label)
		if s.phase.Peek() == screenStarting {
			s.setPhase(screenStreaming, "")
		}
		return
	}
	if !ui.Untrack(s.active) {
		return
	}
	if method == "screen.rtc.answer" {
		s.tell(screenCommand{Type: "still"})
		return
	}
	s.setNotice(failed)
}

func (s *remoteScreen) push(body json.RawMessage) {
	var push struct {
		T, Kind, Label, Reason, Message string
		Stats                           screenStats
	}
	if !ui.Untrack(s.active) || json.Unmarshal(body, &push) != nil {
		return
	}
	switch push.T {
	case "screen":
		if push.Label != "" {
			s.label.Set(push.Label)
		}
		if s.phase.Peek() == screenStarting {
			s.setPhase(screenStreaming, "")
		}
		s.tell(screenCommand{Type: "push", Push: body})
	case "screen.end":
		s.end(screenEndText(push.Reason))
	case "screen.notice":
		s.setNotice(push.Message)
	case "rtc":
		if push.Kind == "stats" {
			s.stats.Set(push.Stats)
			return
		}
		s.tell(screenCommand{Type: "push", Push: body})
	}
}

func screenEndText(reason string) string {
	switch reason {
	case "stopped_on_computer":
		return "电脑上点了停止。"
	case "phone_inactive":
		return "长时间没有响应，已结束。"
	case "agent_window_gone":
		return "Biny 已经不再操作这个窗口。"
	case "capture_failed":
		return "电脑上截取不了画面，请检查「屏幕录制」授权。"
	}
	return "画面已结束。"
}

// receive 处理画面区交来的消息。
func (s *remoteScreen) receive(batch []screenMessage) {
	if s.closed {
		return
	}
	for _, message := range batch {
		switch message.Type {
		case "ready":
			s.ready.Set(true)
		case "picture":
			s.shown.Set(message.Shown)
			s.live.Set(message.Live)
			if message.Live && s.phase.Peek() == screenStarting {
				s.setPhase(screenStreaming, "")
			}
		case "view":
			s.view = message.View
			if s.phase.Peek() == screenStreaming && (s.live.Peek() || s.r.host.Peek().ScreenRTC) {
				s.request(params{"method": "screen.update", "view": message.View})
			}
		case "request":
			if ui.Untrack(s.active) {
				s.request(message.Input)
			}
		}
	}
}

// mount 建立画面区，离开页面时销毁。
func (s *remoteScreen) mount() {
	r := s.r
	alive := true
	ui.OnCleanup(func() {
		alive = false
		if web := s.web.Peek(); web != nil {
			remoteScreenPages.Delete(web.Page())
			web.Destroy()
		}
	})
	var page struct{ Document string }
	r.chat.call("remote.page", params{}, &page, func(err error) {
		if err != nil {
			s.failure.Set(err.Error())
			return
		}
		go func() {
			rules, err := offlineRules()
			r.chat.client.Post(func() {
				if !alive || r.window.NewPage == nil {
					return
				}
				if err != nil {
					s.failure.Set("无法启用离线页面。")
					return
				}
				bindRemoteScreen()
				web, err := r.window.NewPage(mygo.WebViewOptions{URL: "about:blank", Transparent: true, Page: mygo.PageOptions{
					Session: mygo.NewEphemeralSession(), DevTools: mygo.DevToolsDisabled, ContentRules: []*mygo.ContentRules{rules}, Autoplay: mygo.AutoplayAllow,
				}})
				if err != nil {
					s.failure.Set(err.Error())
					return
				}
				view := web.Page()
				view.OnWillNavigate(func(e *mygo.NavigateEvent) {
					if e.URL != "about:blank" {
						e.PreventDefault()
					}
				})
				remoteScreenPages.Store(view, s)
				s.tell = func(command screenCommand) { _ = remoteScreenEvent.EmitPage(view, command) }
				view.LoadHTML(page.Document, "")
				s.web.Set(web)
			})
		}()
	})
}

var screenQualities = []kit.SelectOption{
	{Value: "original", Label: "原画（最高 4K · 30 帧）"}, {Value: "hd", Label: "1080p · 30 帧"}, {Value: "smooth", Label: "流畅优先（720p · 60 帧）"},
}

// status 是画面以外的状态文字，正常看着画面时为空。
func (s *remoteScreen) status() string {
	desktop := s.target.Get() == screenDesktop
	switch s.phase.Get() {
	case screenStarting:
		if desktop {
			return "正在等电脑上允许远程控制…"
		}
		return "正在打开画面…"
	case screenEnded, screenFailed:
		return s.message.Get()
	case screenIdle:
		if failure := s.failure.Get(); failure != "" {
			return failure
		}
		if desktop {
			return "查看并控制这台电脑的整个桌面，需要电脑上允许。"
		}
		return "查看 Biny 正在操作的窗口，只能看不能操作。"
	}
	if !s.shown.Get() {
		return "正在接收画面…"
	}
	return ""
}

func (s *remoteScreen) details() string {
	rate, stats := "", s.stats.Get()
	switch {
	case s.live.Get() && stats.Width > 0:
		rate = fmt.Sprintf("%.0f×%.0f · %.0f 帧 · %.1f Mbps · %s", stats.Width, stats.Height, stats.FPS, stats.Kbps/1000, stats.Codec)
		if stats.RTTMs > 0 {
			rate += fmt.Sprintf(" · %.0f ms", stats.RTTMs)
		}
	case s.phase.Get() == screenStreaming && s.shown.Get() && !s.live.Get():
		rate = "逐帧截图"
	}
	return strings.Trim(s.label.Get()+" · "+rate, " ·")
}

func (s *remoteScreen) viewPage() {
	r := s.r
	s.mount()
	full := r.full.Get
	ui.Column().Role(ui.RoleGroup).Label("电脑画面").Style(st.Width(st.Fill), kit.GrowDown).Children(func() {
		ui.Show(full, func() {
			// 网页会盖住原生内容，退出按钮放在画面外才始终看得见。
			ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(10), st.Padding(6, 12), st.Background(kit.Surface)).Children(func() {
				ui.Text(s.details).Style(kit.Grow, kit.Font(12), st.TextColor(kit.Secondary), st.SingleLine(true))
				kit.Button("退出全屏", func() { r.window.SetFullScreen(false) })
			})
		}, s.toolbar)
		// 有画面时状态和提示放在画面上方，没有画面时状态写在画面的位置。
		line := func() string {
			if notice := s.notice.Get(); notice != "" {
				return notice
			}
			if s.shown.Get() {
				return s.status()
			}
			return ""
		}
		ui.Show(func() bool { return line() != "" }, func() {
			ui.Text(line).Role(ui.RoleStatus).Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(7, 14), kit.Font(12), st.TextColor(kit.Amber), st.Background(kit.AmberBg))
		})
		ui.ZStack().Style(st.Width(st.Fill), kit.GrowDown, st.Background(st.RGBA(0, 0, 0, 1))).Children(func() {
			ui.Show(func() bool { return !s.shown.Get() && s.status() != "" }, func() {
				ui.Column().Style(fill(), st.Align(st.Center), st.Justify(st.Center), st.Padding(24)).Children(func() {
					ui.Text(s.status).Role(ui.RoleStatus).Style(st.MaxWidth(420), kit.Font(13), st.LineHeight(1.6), st.TextAlign(st.Center), st.TextColor(st.RGBA(255, 255, 255, 0.72)))
				})
			})
			ui.Dynamic(func() {
				if web := s.web.Get(); web != nil {
					ui.WebView(web).Style(fill())
				}
			})
		})
		ui.Show(func() bool { return !full() && (s.details() != "" || s.controlling()) }, func() {
			ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(2), st.Padding(8, 14), kit.Font(11), st.TextColor(kit.Tertiary)).Children(func() {
				ui.Show(func() bool { return s.details() != "" }, func() { ui.Text(s.details).Style(kit.Tabular, st.SingleLine(true)).TooltipTruncated() })
				ui.Show(s.controlling, func() { ui.Text("点画面后可直接打字；Command+Tab 等系统快捷键仍作用在本机。") })
			})
		})
	})
}

func (s *remoteScreen) toolbar() {
	r := s.r
	offline := func() bool { return !r.online.Get() || !s.ready.Get() }
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Wrap(true), st.Align(st.Center), st.Gap(8), st.Padding(10, 14), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		settings.Segmented("查看内容", []kit.SelectOption{{Value: screenDesktop, Label: "整个桌面"}, {Value: screenAgent, Label: "Biny 的窗口"}}, s.target.Get, s.choose, offline)
		kit.Select("清晰度", func() []kit.SelectOption { return screenQualities }, s.quality.Get, s.setQuality).Style(st.Width(200))
		ui.Show(func() bool { return r.host.Get().ScreenRTC }, func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(6), st.NoShrink(true)).Children(func() {
				settings.Switch("电脑声音", s.audio.Get, s.setAudio, nil)
				ui.Text("电脑声音").Style(kit.Font(12), st.TextColor(kit.Secondary))
			})
		})
		ui.Box().Style(st.Grow(1))
		ui.Show(s.active, func() {
			kit.GhostButton("全屏", func() { r.window.SetFullScreen(true) }).Disabled(func() bool { return !s.shown.Get() })
			kit.Button("停止", s.stop)
		}, func() {
			ui.DynamicOn(func() bool { return s.phase.Get() == screenIdle }, func(idle bool) {
				label := "重新开始"
				if idle {
					label = "开始"
				}
				kit.PrimaryButton(label, func() { s.start(s.target.Peek()) }).Disabled(offline)
			})
		})
	})
}
