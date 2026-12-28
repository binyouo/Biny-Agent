package app

import (
	"regexp"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var stackLine = regexp.MustCompile(`^(at\s|file://|node:|requestBody:|url:)`)

// errorSummary 去掉堆栈和请求内容，只留给人看的几行。
func errorSummary(text string) string {
	var lines []string
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSpace(line)
		if stackLine.MatchString(line) {
			break
		}
		if line != "" && !slices.Contains(lines, line) {
			lines = append(lines, line)
		}
	}
	return firstOf(strings.Join(lines, "\n"), "生成失败，请重试。")
}

// errorBar 是一次失败的说明，单击展开全文。
func errorBar(title, text, model string, dismiss func()) {
	open := ui.NewSignal(false)
	text = errorSummary(text)
	if model != "" {
		text += "\n模型 " + model
	}
	choose := func(opened, closed string) func() string {
		return func() string {
			if open.Get() {
				return opened
			}
			return closed
		}
	}
	tool := st.Of(st.Size(22), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(11), st.TextColor(kit.Red), st.Hover(st.Background(kit.Fade(kit.Red, 0.12))), kit.FocusRing, kit.Colors(120*time.Millisecond))
	ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(2), st.Margin(0, 0, 6, 0), st.Padding(0, 2, 0, 10), st.TextColor(kit.Red), kit.Font(13)).Children(func() {
		ui.Show(open, func() {
			ui.RichText(func() {
				ui.Text(title).Style(st.FontWeight(st.Semibold))
				ui.Text(" " + text)
			}).Selectable().Style(kit.Grow, st.FixedLineHeight(22))
		}, func() {
			ui.Text(title+" "+strings.ReplaceAll(text, "\n", " ")).OnClick(func() { open.Set(true) }).Style(kit.Grow, st.SingleLine(true), st.FontWeight(st.Semibold), st.FixedLineHeight(22), st.Cursor(st.CursorPointer))
		})
		ui.ButtonBase().Label(choose("收起错误详情", "展开错误详情")).Tooltip(choose("收起", "展开")).Expanded(open).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(tool).Children(func() { kit.Turn(open, 14, 150*time.Millisecond) })
		ui.ButtonBase().Label("关闭错误提示").Tooltip("关闭").FocusRing(false).OnClick(dismiss).Style(tool).Children(func() { kit.Icon("close", 14) })
	})
}

// compactionBar 是上下文压缩的结果，失败时可以重试。
func (c *Composer) compactionBar() {
	state := c.s.compactions.of(c.projectID, c.sessionID)
	if state.Status == "" {
		return
	}
	pending := state.Status == "pending"
	tone, role := kit.Secondary, ui.RoleStatus
	if state.Status == "failed" {
		tone, role = kit.Red, ui.RoleAlert
	}
	ui.Row().Role(role).Style(
		st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.MinHeight(32), st.Padding(7, 12), st.Radius(10),
		st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft),
		st.TextColor(tone), kit.Font(12), st.FixedLineHeight(18), kit.FadeRise(kit.Base, 4),
	).Children(func() {
		if pending {
			kit.Orb(kit.OrbWeaving, 16)
			kit.Shimmer(func() string { return firstOf(state.Message, "正在压缩上下文") }, kit.Grow, kit.Font(12))
			return
		}
		kit.Icon("fold", 14)
		ui.Text(state.Message).Style(kit.Grow)
		if state.Retryable {
			ui.ButtonBase().Label("重试压缩").FocusRing(false).OnClick(func() { c.s.compactions.retry(c.projectID, c.sessionID) }).Style(st.Height(24), st.NoShrink(true), st.Padding(0, 8), st.Align(st.Center), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(8), st.TextColor(tone), st.Hover(st.Background(kit.Hover)), kit.FocusRing, kit.PressScale).Children(func() { ui.Text("重试").Style(st.NoWrap(true)) })
		}
		ui.ButtonBase().Label("关闭压缩提示").FocusRing(false).OnClick(func() { c.s.compactions.dismiss(c.projectID, c.sessionID) }).Style(roundIcon(24), st.TextColor(tone)).Children(func() { kit.Icon("close", 12) })
	})
}

// slashDialog 显示命令输出。
func (s *Store) slashDialog() {
	size := ui.Current().Size()
	kit.DialogFor(s.slashResult, 760, func(r *slashResult) string { return r.Title }, func(r *slashResult, dismiss func()) {
		ui.Column().Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return min(720, size.Get().Height-64) })).Children(func() {
			ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(12), st.Padding(12, 12, 12, 16), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border)).Children(func() {
				ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
					ui.Text(r.Title).Role(ui.RoleHeading).Style(kit.Font(kit.SizeTitle), st.FontWeight(st.Semibold))
					ui.Text(r.Command).Style(st.SingleLine(true), st.TextColor(kit.Secondary), kit.Font(13))
				})
				kit.FilledIconButton("close", 28, 16, "关闭", dismiss)
			})
			ui.ScrollView().Style(st.Width(st.Fill), st.MinHeight(0), st.Padding(16)).Children(func() {
				if r.body != nil {
					r.body()
					return
				}
				ui.Text(r.Content).Selectable().Style(st.Width(st.Fill), kit.Mono, kit.Font(13), st.LineHeight(1.5))
			})
		})
	})
}

// notify 转交后台给出的通知，按设置里的开关决定发不发、带不带提示音。点按后打开对应会话。
func (s *Store) notify(note struct{ Title, Body, ProjectID, SessionID string }) {
	s.alert(note.Title, note.Body, func() {
		if note.SessionID != "" && !s.isCurrent(note.ProjectID, note.SessionID) {
			s.OpenSession(desk.SessionRef{ProjectID: note.ProjectID, SessionID: note.SessionID})
		}
	})
}

// alert 发一条系统通知；窗口在前台时由平台层略过。
func (s *Store) alert(title, body string, open func()) {
	if s.platform.Notify == nil || s.shell.Prefs.Bool(desk.PrefNotificationsOff) {
		return
	}
	s.platform.Notify(title, body, s.shell.Prefs.Bool(desk.PrefNotificationSound), open)
}
