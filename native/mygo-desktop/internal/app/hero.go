package app

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const suggestionCache = 5 * time.Minute

// suggestions 是首页按近期活动给出的话题，几分钟内不重复读取。
type suggestions struct {
	list *ui.Signal[[]string]
	at   time.Time
	busy bool
}

func (s *Store) loadSuggestions() {
	if s.suggest.busy || time.Since(s.suggest.at) < suggestionCache {
		return
	}
	s.suggest.busy = true
	s.client.Invoke(func(list []string, err error) {
		s.suggest.busy = false
		if err != nil {
			return
		}
		s.suggest.at = time.Now()
		if len(list) > 0 {
			s.suggest.list.Set(list)
		}
	}, "activitySuggestions")
}

// hero 表示显示居中的首页：顶层新建任务，或启动时没有选中会话。
func (s *Store) hero() bool {
	return s.heroStart.Get() && s.session.Get() == "" && len(s.rows.Get()) == 0 && !s.loading.Get()
}

var ease = ui.CubicBezier(0.22, 1, 0.36, 1)

func appear(delay, duration time.Duration, from ...st.Attr) st.Attr {
	return st.Of(ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: duration, Ease: ease, Delay: delay}, Opacity: true, Pose: true}), st.Enter(st.Opacity(0), st.Of(from...)))
}

// heroView 是没有消息时的欢迎区，输入区紧跟在下面。
func (s *Store) heroView() {
	c := ui.Current()
	ui.Watch(s.phase.Get, func(phase, _ bridge.Phase) {
		if phase == bridge.Ready {
			s.loadSuggestions()
		}
	})
	ui.Column().Style(st.NoShrink(true), st.Width(st.Fill), st.MaxWidth(kit.Scaled(546)), st.Align(st.Center), st.Padding(24, 0, 28, 0)).Children(func() {
		kit.Aurora().Style(st.Position(st.Absolute), st.Top(-64), st.Left(0), st.Right(0), st.Height(260))
		ui.Image(kit.AppIcon()).Style(st.Size(64), st.Radius(16), st.MarginBottom(14), kit.Lift, ui.Animate(&ui.Transition{Animation: kit.Lively, Opacity: true, Pose: true}), st.Enter(st.Opacity(0), st.Y(14), st.Scale(0.8))).AccessHidden(true)
		ui.Text("今天聊点什么？").Role(ui.RoleHeading).Style(
			st.FontSize(func() float32 { return clamp(c.Size().Get().Width*0.028, 26, 34) }), st.FontWeight(st.Medium), st.LetterSpacing(-0.6), st.LineHeight(1.4), st.TextAlign(st.Center), appear(60*time.Millisecond, 360*time.Millisecond))
		ui.Text("把下一件事，交给 Biny。").Style(st.MarginTop(12), kit.Font(14), st.LineHeight(1.6), st.TextColor(kit.Secondary), st.TextAlign(st.Center), appear(120*time.Millisecond, 360*time.Millisecond))
		action := func(label string, run func()) {
			ui.Row().Style(st.MarginTop(14), appear(60*time.Millisecond, 360*time.Millisecond)).Children(func() { kit.PrimaryButton(label, run) })
		}
		ui.Show(func() bool { return s.project.Get() == "" && s.phase.Get() == bridge.Ready }, func() { action("打开项目…", s.OpenProject) })
		ui.Show(func() bool { return s.project.Get() != "" && s.workspace.Get().RequiresModel }, func() {
			action("配置模型供应商…", func() { s.OpenSettings("模型") })
		})
		ui.Show(func() bool { return s.project.Get() != "" && len(s.suggest.list.Get()) > 0 }, func() {
			ui.Row().Role(ui.RoleGroup).Label("根据近期活动建议的新对话").Style(st.Wrap(true), st.Align(st.Center), st.Justify(st.Center), st.Gap(6), st.Width(st.Fill), st.PaddingTop(24)).Children(func() {
				ui.For(s.suggest.list.Get, func(text string) string { return text }, func(text string) {
					pop := kit.Lively
					ui.ButtonBase().Label(text).Tooltip(text).OnClick(func() { s.sendText(text) }).Style(
						st.Padding(4, 12), st.Radius(999), st.BorderWidth(1), st.BorderColor(kit.Fade(kit.Border, 0.7)), st.Background(kit.Raised), kit.Lift, st.TextColor(kit.Fade(kit.Text, 0.8)), kit.Font(12), st.FontWeight(st.Medium),
						st.Hover(st.BorderColor(kit.Fade(kit.Accent, 0.5)), st.Background(kit.AccentSoft), st.TextColor(kit.Accent), st.Y(-1)), st.Pressed(st.Scale(0.96)), kit.FocusRing,
						ui.Animate(&ui.Transition{Animation: pop, Colors: true, Opacity: true, Pose: true}), st.Enter(st.Opacity(0), st.Y(6), st.Scale(0.85)),
					).Children(func() { ui.Text(text).Style(st.TextAlign(st.Center)) })
				})
			})
		})
	})
}
