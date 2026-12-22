package app

import (
	"strings"
	"sync"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
)

// 避免把可视化交给项目浏览器。封闭页面只接受静态文档，内容规则编译失败时不创建页面。
var offlineRules = sync.OnceValues(func() (*mygo.ContentRules, error) {
	return mygo.CompileContentRules("biny.offline-embeds", `[
		{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
		{"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}},
		{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
		{"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}}
	]`)
})

type embeddedPreview struct {
	Title, HTML, Document string
	Executable            bool
}

func (s *Store) embeddedPage(document string, height float32, host *widgetHost) {
	s.embeddedPageStream(func() string { return document }, height, host)
}

func (s *Store) embeddedPageStream(document func() string, height float32, host *widgetHost) {
	initial := ui.Untrack(document)
	if s.platform.NewPage == nil || initial == "" {
		hintText("此窗口无法显示交互预览。")
		return
	}
	view := ui.NewSignal[*mygo.WebView](nil)
	message := ui.NewSignal("")
	if host != nil {
		message = host.failure
	}
	alive := true
	lastLoaded := initial
	var stop func()
	ui.OnCleanup(func() {
		alive = false
		if stop != nil {
			stop()
		}
		if page := view.Peek(); page != nil {
			page.Destroy()
		}
	})
	ui.Watch(document, func(next, _ string) {
		if !alive || next == "" || next == lastLoaded {
			return
		}
		lastLoaded = next
		if web := view.Peek(); web != nil {
			if host != nil {
				// 新文档的 widgetState.Revision 重新从 1 计数，重置计数以接收新高度，但保留当前高度不闪回 50。
				host.latest = 0
				host.failure.Set("")
			}
			web.Page().LoadHTML(next, "")
		}
	})
	go func() {
		rules, err := offlineRules()
		s.post(func() {
			if !alive {
				return
			}
			if err != nil {
				message.Set("无法启用离线预览。")
				return
			}
			web, err := s.platform.NewPage(mygo.WebViewOptions{URL: "about:blank", Transparent: true, Page: mygo.PageOptions{
				Session: mygo.NewEphemeralSession(), Untrusted: true, DevTools: mygo.DevToolsDisabled, ContentRules: []*mygo.ContentRules{rules},
			}})
			if err != nil {
				message.Set(err.Error())
				return
			}
			page := web.Page()
			page.OnWillNavigate(func(e *mygo.NavigateEvent) {
				if e.URL != "about:blank" && e.URL != "about:srcdoc" {
					e.PreventDefault()
				}
			})
			if host != nil {
				stop = s.watchWidget(page, host)
			}
			page.LoadHTML(lastLoaded, "")
			view.Set(web)
		})
	}()
	ui.Dynamic(func() {
		if web := view.Get(); web != nil {
			s.markWeb(ui.WebView(web).Style(st.Width(st.Fill), st.Height(func() float32 {
				if host != nil {
					return host.height.Get()
				}
				return height
			})), web)
		} else if msg := message.Get(); msg != "" {
			if host == nil {
				hintText(msg)
			}
		} else {
			hintText("正在载入预览…")
		}
	})
}

func widgetByID(row *Row, id string) ActivityItem {
	for _, item := range row.data.Get().WidgetStates {
		if item.ID == id {
			item.Running = item.Status == "running" || item.Status == "waiting"
			return item
		}
	}
	return activityByID(row, id)
}

func (v *timelineView) activityWidget(row *Row, id string) {
	s := v.s
	c := ui.Current()
	attempt := ui.NewSignal(0)
	retry := func() { attempt.Set(attempt.Peek() + 1) }
	type revision struct {
		attempt         int
		status, version string
		dark, streaming bool
	}
	ui.DynamicOn(func() revision {
		item := widgetByID(row, id)
		key := revision{attempt: attempt.Get(), status: item.Status, dark: c.Theme().Dark, streaming: item.Running}
		if !item.Running {
			key.version = item.Revision
		}
		return key
	}, func(key revision) {
		in := v.scope.request(s, id)
		in["dark"] = key.dark
		result := ui.NewSignal[*embeddedPreview](nil)
		message := ui.NewSignal("")
		host := newWidgetHost(false)
		// 流式写入期间合并请求，始终保留上次已画出的预览与 WebView 实例。切换状态时销毁旧页面和回调。
		alive, pending, dirty := true, false, false
		var cancel func()
		var schedule func()
		schedule = func() {
			if pending {
				dirty = true
				return
			}
			pending = true
			cancel = c.After(150*time.Millisecond, func() {
				dirty = false
				var value embeddedPreview
				s.call("item.widget", in, &value, func(err error) {
					if !alive {
						return
					}
					pending = false
					if err != nil {
						message.Set(err.Error())
					} else {
						message.Set("")
						host.executable = value.Executable
						result.Set(&value)
					}
					if dirty {
						schedule()
					}
				})
			})
		}
		schedule()
		if key.streaming {
			ui.Watch(func() string { return widgetByID(row, id).Revision }, func(_, _ string) { schedule() })
		}
		ui.OnCleanup(func() { alive = false; cancel() })
		ui.Show(func() bool { return message.Get() != "" }, func() {
			ui.Text(message.Get).Style(kit.Font(12), st.TextColor(kit.Tertiary))
			kit.Button("重试", retry)
		}, func() {
			ui.Show(func() bool { return result.Get() == nil }, func() {
				hintText("正在生成可视化…")
			}, func() {
				ui.Column().Role(ui.RoleGroup).Label("可视化").Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
					ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
						ui.Text(func() string {
							if v := result.Get(); v != nil {
								return firstOf(v.Title, "可视化")
							}
							return "可视化"
						}).Style(kit.Grow, st.SingleLine(true), st.FontWeight(st.Medium))
						kit.Button("复制可视化源码", func() {
							if v := result.Peek(); v != nil {
								c.WriteClipboard(v.HTML)
							}
						})
					})
					ui.Show(func() bool {
						v := result.Get()
						return v != nil && !v.Executable
					}, func() {
						if key.streaming {
							hintText("生成中")
						} else {
							hintText("预览未完成，交互尚未启用")
						}
					})
					ui.Show(func() bool {
						v := result.Get()
						return v != nil && v.HTML != ""
					}, func() {
						s.embeddedPageStream(func() string {
							if v := result.Get(); v != nil {
								return v.Document
							}
							return ""
						}, 0, host)
						s.widgetActions(host, retry)
					})
				})
			})
		})
	})
}

func (s *Store) chatPattern(block *markdown.CodeBlockView) {
	c := ui.Current()
	type pattern struct {
		code string
		dark bool
	}
	markdown.DefaultCodeBlock(block)
	ui.DynamicOn(func() pattern {
		if block.Open() {
			return pattern{}
		}
		return pattern{strings.TrimSpace(block.Code()), c.Theme().Dark}
	}, func(key pattern) {
		if key.code == "" {
			return
		}
		ready := ui.NewSignal("")
		message := ui.NewSignal("")
		alive := true
		ui.OnCleanup(func() { alive = false })
		var result embeddedPreview
		s.call("render.pattern", params{"code": key.code, "dark": key.dark}, &result, func(err error) {
			if !alive {
				return
			}
			if err != nil {
				message.Set(err.Error())
				return
			}
			ready.Set(result.Document)
		})
		ui.Column().Label("音乐片段").Role(ui.RoleGroup).Style(st.Width(st.Fill)).Children(func() {
			ui.Dynamic(func() {
				if msg := message.Get(); msg != "" {
					hintText(msg)
					return
				}
				if document := ready.Get(); document != "" {
					s.embeddedPage(document, 68, nil)
				} else {
					hintText("正在载入音乐片段…")
				}
			})
		})
	})
}
