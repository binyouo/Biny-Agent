package app

import (
	"strconv"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type turnTrace struct {
	Model, Reason, Tone, Source, Totals, Error string
	Steps                                      []traceStep
}

type traceStep struct {
	Tool                                bool
	Reason, Tone, Usage, Preview, Error string
	Calls                               []string
}

// showTrace 读取一轮的执行详情，期间切换了会话就不再弹出。
func (s *Store) showTrace(turn string) {
	in, nav := s.target(), s.nav
	in["turn"] = turn
	var trace turnTrace
	s.call("turn.trace", in, &trace, func(err error) {
		if nav != s.nav {
			return
		}
		if err != nil {
			s.fail(err)
			return
		}
		s.slashResult.Set(&slashResult{Title: "执行详情", Command: trace.Model, body: trace.view})
	})
}

func (t turnTrace) view() {
	small := st.Of(kit.Font(12), st.LineHeight(1.5))
	ui.Column().Style(st.Width(st.Fill), st.Gap(14)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(func() {
			ui.Box().Style(st.Size(8), st.Radius(4), st.Background(finishReasonColor(t.Tone)))
			ui.Text("结束原因").Style(small, st.TextColor(kit.Tertiary))
			ui.Text(t.Reason).Selectable().Style(small, kit.Mono)
			if t.Source == "step" {
				ui.Text("取自最后一步").Style(small, st.TextColor(kit.Tertiary))
			}
			ui.Spacer()
			ui.Text(t.Totals).Selectable().Style(small, kit.Tabular, st.TextColor(kit.Secondary))
		})
		traceError(t.Error, 0)
		if len(t.Steps) == 0 {
			ui.Text("这一轮没有记录模型请求。").Style(small, st.TextColor(kit.Tertiary))
			return
		}
		ui.Column().Style(st.Width(st.Fill), st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.Border), st.Overflow(st.Clip)).Children(func() {
			for i, step := range t.Steps {
				border := st.BorderWidth(0)
				if i > 0 {
					border = st.BorderWidth(1, 0, 0, 0)
				}
				ui.Column().Role(ui.RoleGroup).Label("第 "+strconv.Itoa(i+1)+" 步").Style(st.Width(st.Fill), st.Gap(6), st.Padding(10, 12), border, st.BorderColor(kit.BorderSubtle)).Children(func() {
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
						ui.Text(strconv.Itoa(i+1)).Style(small, kit.Tabular, st.MinWidth(16), st.TextColor(kit.Tertiary))
						icon := "brain"
						if step.Tool {
							icon = "wrench"
						}
						kit.Icon(icon, 13).Style(st.TextColor(kit.Tertiary))
						ui.Box().Style(st.Size(6), st.Radius(3), st.NoShrink(true), st.Background(finishReasonColor(step.Tone)))
						ui.Text(step.Reason).Style(small, kit.Grow, kit.Mono, st.SingleLine(true))
						ui.Text(step.Usage).Style(small, kit.Tabular, st.NoShrink(true), st.TextColor(kit.Tertiary))
					})
					if len(step.Calls) > 0 {
						ui.Text(strings.Join(step.Calls, "、")).Selectable().Style(small, st.PaddingLeft(24), st.TextColor(kit.Secondary))
					}
					if step.Preview != "" {
						ui.Text(step.Preview).Selectable().Style(small, st.PaddingLeft(24), st.MaxLines(4))
					}
					traceError(step.Error, 24)
				})
			}
		})
	})
}

func traceError(text string, indent float32) {
	if text != "" {
		ui.Text(text).Role(ui.RoleAlert).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.PaddingLeft(indent), st.TextColor(kit.Red))
	}
}
