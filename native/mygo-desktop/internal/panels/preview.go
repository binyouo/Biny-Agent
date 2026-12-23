package panels

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type previewAvailability struct {
	Available bool     `json:"available"`
	Reason    string   `json:"reason"`
	Command   string   `json:"command"`
	Kind      string   `json:"kind"`
	Entry     string   `json:"entry"`
	Entries   []string `json:"entries"`
}

type previewStatus struct {
	Kind       string `json:"kind"`
	TerminalID string `json:"terminalId"`
	URL        string `json:"url"`
	Error      string `json:"error"`
	// Message 说明为什么迟迟没有就绪，服务仍在运行。
	Message string `json:"message"`
}

type previewStart struct {
	Kind       string `json:"kind"`
	TerminalID string `json:"terminalId"`
	URL        string `json:"url"`
	Command    string `json:"command"`
}

type projectPreview struct {
	p             *Panels
	at            checkout
	available     *ui.Signal[*previewAvailability]
	checking      *ui.Signal[bool]
	serverID      *ui.Signal[string]
	staticURL     *ui.Signal[string]
	starting      *ui.Signal[bool]
	busy          *ui.Signal[bool]
	failure       *ui.Signal[string]
	statusError   *ui.Signal[string]
	notice        *ui.Signal[string]
	choosing      *ui.Signal[bool]
	selectedEntry *ui.Signal[string]
	checked       bool
	opened        map[string]bool
	pollTimer     *time.Timer
	seq           int
}

func (b *browser) preview(at checkout) *projectPreview {
	if b.previews[at] == nil {
		b.previews[at] = &projectPreview{
			p: b.p, at: at,
			available: ui.NewSignal[*previewAvailability](nil), checking: ui.NewSignal(false),
			serverID: ui.NewSignal(""), staticURL: ui.NewSignal(""), starting: ui.NewSignal(false), busy: ui.NewSignal(false),
			failure: ui.NewSignal(""), statusError: ui.NewSignal(""), notice: ui.NewSignal(""), choosing: ui.NewSignal(false), selectedEntry: ui.NewSignal(""), opened: map[string]bool{},
		}
	}
	return b.previews[at]
}

func (v *projectPreview) running() bool {
	return v.serverID.Peek() != "" || v.staticURL.Peek() != ""
}

// drop 忘掉上一个后台进程里的服务，返回是否有正在运行的。
func (v *projectPreview) drop() bool {
	running := v.running() || v.starting.Peek()
	v.nextRequest()
	v.serverID.Set("")
	v.staticURL.Set("")
	v.starting.Set(false)
	v.busy.Set(false)
	v.notice.Set("")
	v.opened = map[string]bool{}
	return running
}

// enter 在浏览器面板显示时读取预览入口和当前状态。
func (v *projectPreview) enter() {
	if !v.checked {
		v.refreshAvailability()
	}
	v.refreshStatus()
}

func (v *projectPreview) refreshAvailability() {
	if v.checking.Peek() {
		return
	}
	v.checked = true
	v.checking.Set(true)
	v.p.shell.Client.Invoke(func(result previewAvailability, err error) {
		v.checking.Set(false)
		if err != nil {
			v.checked = false
			v.failure.Set(err.Error())
			return
		}
		v.available.Set(&result)
		if result.Kind != "static" {
			v.choosing.Set(false)
			v.selectedEntry.Set("")
		} else {
			if !containsString(result.Entries, result.Entry) {
				v.choosing.Set(false)
			}
			if chosen := v.selectedEntry.Peek(); chosen != "" && !containsString(result.Entries, chosen) {
				v.selectedEntry.Set("")
			}
		}
	}, "projectPreviewAvailability", v.at.args()...)
}

func (v *projectPreview) visible() bool {
	return v.p.scope.Peek().checkout == v.at && v.p.open.Peek() && v.p.view.Peek() == Browser
}

// 每次状态查询、启动和停止都取代上一次轮询。入口检查独立完成。
func (v *projectPreview) nextRequest() int {
	if v.pollTimer != nil {
		v.pollTimer.Stop()
		v.pollTimer = nil
	}
	v.seq++
	return v.seq
}

func (v *projectPreview) refreshStatus() {
	if v.busy.Peek() || !v.visible() {
		return
	}
	seq := v.nextRequest()
	v.p.shell.Client.Invoke(func(status previewStatus, err error) {
		if seq != v.seq || !v.visible() {
			return
		}
		if err != nil {
			v.statusError.Set(err.Error())
		} else {
			v.statusError.Set("")
			v.applyStatus(status)
		}
		if v.serverID.Peek() != "" {
			v.pollTimer = time.AfterFunc(600*time.Millisecond, func() {
				v.p.shell.Client.Post(func() {
					if seq == v.seq {
						v.refreshStatus()
					}
				})
			})
		}
	}, "projectPreviewStatus", v.at.args()...)
}

func (v *projectPreview) applyStatus(status previewStatus) {
	switch status.Kind {
	case "starting":
		if status.TerminalID != "" {
			v.serverID.Set(status.TerminalID)
		}
		v.staticURL.Set("")
		v.starting.Set(true)
		if status.Message != "" {
			v.notice.Set(status.Message)
		}
	case "script":
		v.notice.Set("预览服务已启动。")
		v.serverID.Set(status.TerminalID)
		v.staticURL.Set("")
		v.starting.Set(false)
		if status.URL != "" {
			v.openURL(status.URL)
		}
	case "static":
		v.serverID.Set("")
		v.staticURL.Set(status.URL)
		v.starting.Set(false)
		if status.URL != "" {
			v.openURL(status.URL)
		}
	case "failed":
		v.serverID.Set("")
		v.staticURL.Set("")
		v.starting.Set(false)
		v.failure.Set(status.Error)
		v.notice.Set("")
		v.opened = map[string]bool{}
	case "stopped":
		v.opened = map[string]bool{}
		v.notice.Set("")
		v.serverID.Set("")
		v.staticURL.Set("")
		v.starting.Set(false)
	default:
		return
	}
}

// openURL 在项目浏览器里打开预览地址；已有同一地址的标签时直接切换过去。
func (v *projectPreview) openURL(target string) {
	if !v.visible() || target == "" || v.opened[target] {
		return
	}
	v.opened[target] = true
	g := v.p.browser.group(v.at.project)
	for _, t := range g.tabs.Peek() {
		if t.location.Peek() == target {
			g.current.Set(t)
			return
		}
	}
	t := g.add(v.p.shell.Prefs.Bool("browser.private"))
	v.p.navigate(g, t, target)
}

func (v *projectPreview) toggle(entry string) {
	if v.busy.Peek() {
		return
	}
	availability := v.available.Peek()
	if !v.running() && !v.starting.Peek() && (v.checking.Peek() || availability == nil || !availability.Available) {
		return
	}
	chosen := entry
	if chosen == "" {
		chosen = v.selectedEntry.Peek()
	}
	if entry == "" && chosen == "" && !v.running() && !v.starting.Peek() && availability != nil && availability.Kind == "static" &&
		!containsString(availability.Entries, "index.html") && len(availability.Entries) > 1 {
		v.choosing.Set(true)
		return
	}
	v.choosing.Set(false)
	if v.running() || v.starting.Peek() {
		v.stop()
		return
	}
	if chosen == "" && availability != nil && availability.Kind == "static" {
		chosen = availability.Entry
	}
	if chosen != "" {
		v.selectedEntry.Set(chosen)
	}
	v.start(chosen)
}

func (v *projectPreview) start(entry string) {
	v.busy.Set(true)
	v.statusError.Set("")
	v.failure.Set("")
	v.notice.Set("")
	seq := v.nextRequest()
	var argument any
	if entry != "" {
		argument = entry
	}
	v.p.shell.Client.Invoke(func(result previewStart, err error) {
		if seq != v.seq {
			return
		}
		v.busy.Set(false)
		if err != nil {
			v.failure.Set(err.Error())
			return
		}
		switch result.Kind {
		case "static":
			v.staticURL.Set(result.URL)
			v.starting.Set(false)
			v.notice.Set("静态预览已启动。")
			if result.URL != "" {
				v.openURL(result.URL)
			}
		case "script":
			v.serverID.Set(result.TerminalID)
			v.starting.Set(true)
			v.notice.Set("正在启动 " + result.Command + "…")
			v.refreshStatus()
		}
	}, "startProjectPreview", v.at.args(argument)...)
}

func (v *projectPreview) stop() {
	if v.busy.Peek() {
		return
	}
	v.busy.Set(true)
	v.statusError.Set("")
	v.failure.Set("")
	v.notice.Set("")
	seq := v.nextRequest()
	v.p.shell.Client.Invoke(func(_ struct{}, err error) {
		if seq != v.seq {
			return
		}
		v.busy.Set(false)
		if err != nil {
			v.failure.Set(err.Error())
			return
		}
		v.serverID.Set("")
		v.staticURL.Set("")
		v.starting.Set(false)
		v.opened = map[string]bool{}
		v.notice.Set("预览服务已停止。")
	}, "stopProjectPreview", v.at.args()...)
}

func containsString(items []string, target string) bool {
	for _, item := range items {
		if item == target {
			return true
		}
	}
	return false
}

func (v *projectPreview) toolbar() {
	a := v.available.Get()
	starting := v.starting.Get()
	running := v.serverID.Get() != "" || v.staticURL.Get() != ""
	busy := v.busy.Get()
	failure := v.failure.Get()
	if failure == "" {
		failure = v.statusError.Get()
	}
	notice := v.notice.Get()
	choosing := v.choosing.Get()
	unavailable := !running && !starting && (v.checking.Get() || a == nil || !a.Available)
	label := "运行预览"
	if starting {
		label = "停止启动"
	} else if running {
		label = "停止预览"
	}
	icon := "play"
	if running || starting {
		icon = "stop"
	}
	tooltip := "运行或停止项目预览"
	if a != nil && !a.Available {
		tooltip = a.Reason
	}
	toolbar(func() {
		ui.ButtonBase().Label(label).Tooltip(tooltip).FocusRing(false).OnClick(func() { v.toggle("") }).Disabled(func() bool {
			return v.busy.Get() || unavailable
		}).Style(
			st.Direction(st.Horizontal), st.NoShrink(true), st.Height(24), st.Padding(0, 8), st.Radius(8), st.Gap(5), st.Align(st.Center), text12,
			st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Colors(kit.Quick),
		).Children(func() {
			kit.Icon(icon, 14)
			ui.Text(label).Style(st.NoWrap(true))
		})
		toolButton("refresh", 24, 14, "重新检查预览入口", func() {
			v.available.Set(nil)
			v.failure.Set("")
			v.refreshAvailability()
			v.refreshStatus()
		}).Disabled(func() bool { return v.checking.Get() || busy })
		ui.Show(func() bool { return v.serverID.Get() != "" }, func() {
			toolButton("terminal", 24, 14, "查看开发服务器终端", func() {
				v.p.shells(v.at).requested = "preview"
				v.p.Show(Terminal)
			})
		})
		ui.Box().Style(kit.Grow).Children(func() {
			ui.Show(func() bool { return v.notice.Get() != "" }, func() {
				ui.Text(v.notice).TooltipTruncated().Style(text11, st.TextColor(kit.Tertiary), st.SingleLine(true))
			})
		})
	})
	ui.Show(func() bool { return failure != "" }, func() {
		ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(6, 10), st.TextColor(kit.Red), text12).Children(func() {
			kit.Icon("warning", 14)
			ui.Text(failure).Selectable().Style(kit.Grow, st.LineHeight(1.5))
			textButton("refresh", "重新检查", 24, func() {
				v.failure.Set("")
				if a == nil || !a.Available {
					v.refreshAvailability()
				}
				v.refreshStatus()
			}).Disabled(func() bool { return v.busy.Get() || v.checking.Get() })
			if v.p.Draft != nil && v.failure.Peek() != "" {
				textButton("wand", "让 Biny 修复", 24, func() {
					why := []rune(failure)
					v.p.Draft("当前项目的预览服务无法启动。请检查项目实际文件和启动方式，修复后验证预览可运行。\n\n错误：" + string(why[:min(2000, len(why))]))
				})
			}
		})
	})
	ui.Show(func() bool { return a != nil && !a.Available && failure == "" && notice == "" && !running && !starting }, func() {
		ui.Text(a.Reason).Style(text11, st.TextColor(kit.Tertiary), st.Padding(4, 10))
	})
	ui.Show(func() bool { return choosing }, func() {
		ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(6, 10), st.Gap(6), lineUnder).Children(func() {
			ui.Text("选择要预览的 HTML 页面").Style(text11, st.TextColor(kit.Secondary))
			ui.Row().Style(st.Wrap(true), st.Gap(6)).Children(func() {
				if a == nil {
					return
				}
				for _, entry := range a.Entries {
					entry := entry
					ui.ButtonBase().Label(entry).FocusRing(false).OnClick(func() { v.toggle(entry) }).Style(
						st.Height(24), st.Padding(0, 8), st.Radius(6), st.BorderWidth(1), st.BorderColor(kit.Border), st.TextColor(kit.Text), text11,
						st.Hover(st.Background(kit.Hover)), kit.FocusRing, kit.Colors(kit.Quick),
					).Children(func() { ui.Text(entry).Style(st.NoWrap(true)) })
				}
				textButton("close", "取消", 24, func() { v.choosing.Set(false) })
			})
		})
	})
}
