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

func (s *Store) embeddedPage(document string, height float32) {
	if s.platform.NewPage == nil || document == "" {
		hintText("此窗口无法显示交互预览。")
		return
	}
	view := ui.NewSignal[*mygo.WebView](nil)
	message := ui.NewSignal("")
	alive := true
	ui.OnCleanup(func() {
		alive = false
		if page := view.Peek(); page != nil {
			page.Destroy()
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
			page.LoadHTML(document, "")
			view.Set(web)
		})
	}()
	ui.Dynamic(func() {
		if web := view.Get(); web != nil {
			ui.WebView(web).Style(st.Width(st.Fill), st.Height(height))
		} else if msg := message.Get(); msg != "" {
			hintText(msg)
		} else {
			hintText("正在载入预览…")
		}
	})
}

func (v *timelineView) activityWidget(row *Row, id string) {
	s := v.s
	c := ui.Current()
	type revision struct {
		version string
		dark    bool
	}
	ui.DynamicOn(func() revision {
		item := activityByID(row, id)
		return revision{item.Revision + ":" + item.Status, c.Theme().Dark}
	}, func(key revision) {
		in := v.scope.request(s, id)
		in["dark"] = key.dark
		result := ui.NewSignal[*embeddedPreview](nil)
		message := ui.NewSignal("")
		alive := true
		cancel := c.After(150*time.Millisecond, func() {
			var value embeddedPreview
			s.call("item.widget", in, &value, func(err error) {
				if !alive {
					return
				}
				if err != nil {
					message.Set(err.Error())
					return
				}
				result.Set(&value)
			})
		})
		ui.OnCleanup(func() { alive = false; cancel() })
		ui.Dynamic(func() {
			if msg := message.Get(); msg != "" {
				hintText(msg)
				return
			}
			value := result.Get()
			if value == nil {
				hintText("正在生成可视化…")
				return
			}
			ui.Column().Role(ui.RoleGroup).Label("可视化").Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
					ui.Text(firstOf(value.Title, "可视化")).Style(kit.Grow, st.SingleLine(true), st.FontWeight(st.Medium))
					kit.Button("复制可视化源码", func() { c.WriteClipboard(value.HTML) })
				})
				if !value.Executable {
					hintText("预览未完成，交互尚未启用")
				}
				if value.HTML != "" {
					s.embeddedPage(value.Document, 300)
				}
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
					s.embeddedPage(document, 68)
				} else {
					hintText("正在载入音乐片段…")
				}
			})
		})
	})
}
