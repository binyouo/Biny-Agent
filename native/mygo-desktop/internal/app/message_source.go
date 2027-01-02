package app

import (
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// sourceIcons 与 timelineRows.ts 的 BridgeLabelSource 对应。
var sourceIcons = map[string]string{"routine": "calendar-clock", "schedule": "calendar-clock", "heartbeat": "bell", "task": "layers", "message": "message", "check": "check"}

// source 是没有用户消息的一轮的开头：小图标表示类别，后面是哪一件事和时间，紧贴着正文。
// 例行任务和后台运行可以点开，看它的安排或那次运行。主对话另有居中的时间，这里不重复。
func (v *timelineView) source(row *Row) {
	data := row.data.Get
	name := func() string { return firstOf(data().Tip, row.text.Get()) }
	if row.data.Peek().Source == "schedule" {
		// 定时触发的提示是整段提示词，不适合当名称。
		name = row.text.Get
	}
	content := func(hint func()) {
		ui.Box().Style(st.Size(20), st.Radius(6), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.Soft), st.TextColor(kit.Secondary)).Children(func() {
			kit.IconOf(func() string { return firstOf(sourceIcons[data().Source], "calendar-clock") }, 12)
		})
		ui.Text(row.text).Style(kit.Font(12), st.LineHeight(1.4), st.FontWeight(st.Medium), st.TextColor(kit.Secondary), st.MinWidth(0), st.SingleLine(true))
		if !ui.Untrack(v.s.viewingMain) {
			ui.Text(func() string { return clockTime(data().Time) }).Style(kit.Font(11), kit.Tabular, st.LineHeight(1.4), st.TextColor(kit.Tertiary), st.NoShrink(true), st.NoWrap(true))
		}
		if hint != nil {
			hint()
		}
	}
	tip := func() string {
		lines := []string{data().Tip, fullTime(data().Time)}
		if lines[0] == "" {
			lines = lines[1:]
		}
		return strings.TrimSpace(strings.Join(lines, "\n"))
	}
	line := st.Of(st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(7), st.MinWidth(0))
	ui.Row().Role(ui.RoleGroup).Label("消息来源").Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
		ui.Show(func() bool {
			return data().SourceID != "" && (data().Source == "routine" || data().Source == "task") && v.s.personal.Get() != nil
		}, func() {
			// 左移内边距，图标与正文左缘对齐，悬停时底色向外扩一圈。
			ui.ButtonBase().Label(func() string { return "查看" + name() }).Tooltip(tip).FocusRing(false).Style(
				line, st.Padding(3, 6, 3, 4), st.Margin(-3, 0, -3, -4), st.Radius(8),
				st.Hover(st.Background(kit.HoverTint)), kit.FocusRing, kit.Colors(hoverTime),
			).OnClick(func() {
				if p := v.s.personal.Peek(); p != nil {
					p.openSource(row.data.Peek().Source, row.data.Peek().SourceID)
				}
			}).Group().Children(func() {
				content(func() {
					kit.Icon("chevron", 11).Style(st.TextColor(kit.Tertiary), st.Opacity(0), st.GroupHover(st.Opacity(1)), hoverFade)
				})
			})
		}, func() {
			ui.Row().Tooltip(tip).Style(line).Children(func() { content(nil) })
		})
		v.bulkToggle(row)
	})
}
