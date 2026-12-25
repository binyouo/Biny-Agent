package app

import (
	"encoding/json"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type widgetAction struct {
	ID              int
	Type, Text, URL string
}

type widgetSnapshot struct {
	Ready    bool
	Revision int
	Height   float32
	Error    string
	Action   widgetAction
}

type widgetHost struct {
	executable       bool
	latest, consumed int
	height           *ui.Signal[float32]
	action           *ui.Signal[widgetAction]
	failure          *ui.Signal[string]
}

func newWidgetHost(executable bool) *widgetHost {
	return &widgetHost{executable: executable, height: ui.NewSignal[float32](50), action: ui.NewSignal(widgetAction{}), failure: ui.NewSignal("")}
}

// 只读取顶层离线文档验证后的快照。标题不含用户数据，网页无法直接调用宿主。
func (s *Store) watchWidget(page *mygo.Page, host *widgetHost) func() {
	alive := true
	timeout := ui.Current().After(10*time.Second, func() {
		if alive {
			host.failure.Set("可视化加载超时，请重试。")
		}
	})
	off := page.OnPageTitleUpdated(func(e *mygo.TitleEvent) {
		e.PreventDefault()
		if !strings.HasPrefix(e.Title, "widget:") {
			return
		}
		go func() {
			raw, err := mygo.EvalAs[string](page, "JSON.stringify(window.widgetState)")
			var snap widgetSnapshot
			if err != nil || len(raw) > 65536 || json.Unmarshal([]byte(raw), &snap) != nil {
				return
			}
			s.post(func() {
				if !alive || !snap.Ready || snap.Revision <= host.latest {
					return
				}
				timeout()
				host.apply(snap)
			})
		}()
	})
	return func() { alive = false; timeout(); off() }
}

func (h *widgetHost) apply(state widgetSnapshot) {
	if state.Revision <= h.latest || !state.Ready {
		return
	}
	h.latest = state.Revision
	h.height.Set(max(50, min(4000, state.Height)))
	h.failure.Set(state.Error)
	h.action.Set(h.validate(state))
}

func (h *widgetHost) validate(state widgetSnapshot) widgetAction {
	a := state.Action
	if !h.executable || a.ID <= h.consumed || a.ID > h.latest || state.Error != "" {
		return widgetAction{}
	}
	switch a.Type {
	case "send-prompt":
		a.Text = strings.TrimSpace(a.Text)
		if a.Text == "" || len(utf16.Encode([]rune(a.Text))) > 8000 {
			return widgetAction{}
		}
	case "open-link":
		if len(a.URL) > 2048 || !browserLink(a.URL) {
			return widgetAction{}
		}
	default:
		return widgetAction{}
	}
	return a
}

func (s *Store) widgetActions(h *widgetHost, retry func()) {
	target := s.here()
	ui.Dynamic(func() {
		if msg := h.failure.Get(); msg != "" {
			ui.Row().Style(st.Gap(6), st.Align(st.Center)).Children(func() {
				ui.Text(msg).Role(ui.RoleAlert).Style(kit.Grow, kit.Font(12), st.TextColor(kit.Red))
				kit.Button("重试", retry)
			})
			return
		}
		a := h.action.Get()
		if a.ID == 0 {
			return
		}
		prompt := a.Type == "send-prompt"
		label, preview := "打开链接", a.URL
		if prompt {
			label, preview = "填入输入框", a.Text
		}
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			ui.Text(preview).Tooltip(preview).Style(kit.Grow, st.SingleLine(true), kit.Font(12), st.TextColor(kit.Secondary))
			kit.Button(label, func() {
				if s.here() != target || s.going != nil || h.action.Peek() != a {
					return
				}
				if prompt {
					composer := s.currentComposer()
					if composer.locked() {
						return
					}
					composer.AppendText(a.Text)
				} else {
					s.openLink(a.URL)
				}
				h.consumed = a.ID
				h.action.Set(widgetAction{})
			}).Tooltip(preview).Disabled(func() bool { return prompt && s.currentComposer().locked() })
		})
	})
}
