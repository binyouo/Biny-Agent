package app

import (
	"fmt"
	"regexp"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type dateDetail struct {
	Range         struct{ StartDate, EndDate, TimeZone string }
	Coverage      struct{ Conversations, Facts, Scheduled, Runs string }
	HasMore       struct{ Conversations, Facts, Scheduled, Runs bool }
	Conversations []struct{ SessionID, MessageID, Time, Quote string }
	Facts         []struct{ Title, State, Quote, SourceURI string }
	Scheduled     []struct {
		Name, DueAt, Status string
		Fired               bool
	}
	Runs []struct{ Kind, OccurredAt, Status string }
}

type dateCalendar struct {
	Events  []struct{ Title, StartDate, EndDate string }
	HasMore bool
}

var factSource = regexp.MustCompile("^session://([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)$")

func (s *Store) dateDialog(target reference, dismiss func()) {
	detail := ui.NewSignal[*dateDetail](nil)
	hint := func(text string) ui.Element {
		return ui.Text(text).Style(kit.Font(11.375), st.LineHeight(1.4286), st.TextColor(kit.Secondary))
	}
	ui.Column().Style(st.Padding(0, 4, 0, 8), st.Gap(0)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			ui.Text("日期详情").Role(ui.RoleHeading).Style(kit.Grow, kit.Font(16.25), st.LineHeight(1.4), st.FontWeight(st.Semibold))
			kit.FilledIconButton("close", 22, 14, "关闭", dismiss)
		})
		ui.Dynamic(func() {
			if d := detail.Get(); d != nil {
				ui.Text(d.Range.StartDate+" 至 "+d.Range.EndDate+"（结束日期不含） · "+d.Range.TimeZone).Style(kit.Font(9.75), st.LineHeight(1.185), st.TextColor(kit.Secondary))
			}
		})
	})
	failure, status := ui.NewSignal(""), ui.NewSignal("")
	calendar := ui.NewSignal[*dateCalendar](nil)
	calendarBusy, calendarError := ui.NewSignal(false), ui.NewSignal("")
	index := ui.NewSignal("")
	alive := true
	cancel := func() {
		if id := index.Peek(); id != "" {
			index.Set("")
			s.client.Run(nil, "referenceCancelIndex", id)
		}
	}
	ui.OnCleanup(func() { alive = false; cancel() })
	load := func() {
		failure.Set("")
		s.client.Invoke(func(value dateDetail, err error) {
			if !alive {
				return
			}
			if err != nil {
				failure.Set(err.Error())
				return
			}
			detail.Set(&value)
		}, "referenceDateDetail", target.ProjectID, target.URI)
	}
	load()
	readCalendar := func() {
		calendarBusy.Set(true)
		calendarError.Set("")
		s.client.Invoke(func(value dateCalendar, err error) {
			if !alive {
				return
			}
			calendarBusy.Set(false)
			if err != nil {
				calendarError.Set(err.Error())
				return
			}
			calendar.Set(&value)
		}, "referenceDateCalendar", target.ProjectID, target.URI)
	}
	indexOriginal := func(session string) {
		id := newID()
		index.Set(id)
		status.Set("")
		s.client.Invoke(func(result struct{ IndexedMessages int }, err error) {
			if !alive || index.Peek() != id {
				return
			}
			index.Set("")
			if err != nil {
				status.Set("索引失败：" + err.Error())
				return
			}
			status.Set(fmt.Sprintf("已索引 %d 条原始消息", result.IndexedMessages))
			load()
		}, "referenceIndexOriginal", target.ProjectID, session, id)
	}
	action := func(label string, run func()) ui.Element {
		return ui.ButtonBase().Label(label).Style(st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.MinHeight(18), st.Radius(4), st.Hover(st.Background(kit.Hover))).OnClick(run).Children(func() {
			ui.Text(label).Style(kit.Font(13), st.LineHeight(1.4))
		})
	}
	group := func(label, coverage string, first bool) {
		top := float32(20)
		if first {
			top = 0
		}
		ui.Text(label).Role(ui.RoleHeading).Style(kit.Font(12), st.LineHeight(1.4118), st.FontWeight(st.Semibold), st.MarginTop(top), st.MarginBottom(6))
		if coverage != "" {
			hint(coverage)
		}
	}
	source := func(title, quote, session, message string) {
		ui.ButtonBase().Label(title).Style(st.Direction(st.Vertical), st.Align(st.Start), st.Width(st.Fill), st.Padding(0), st.Radius(8), st.Gap(3), st.Hover(st.Background(kit.Hover))).OnClick(func() {
			if session == "" || message == "" {
				s.warn("来源已不可用。")
				return
			}
			dismiss()
			s.openSource(target.ProjectID, session, message)
		}).Children(func() {
			ui.Text(title).Style(kit.Font(13), st.LineHeight(1.4), st.FontWeight(st.Medium))
			ui.Text(quote).Style(kit.Font(13), st.LineHeight(1.4), st.Width(st.Fill), st.TextColor(kit.Secondary))
		})
	}
	ui.ScrollView().Style(st.MaxHeight(600), st.MinHeight(0), st.Padding(13, 24, 15, 24), st.Gap(0)).Children(func() {
		ui.Dynamic(func() {
			if msg := failure.Get(); msg != "" {
				ui.Text("读取失败：" + msg).Role(ui.RoleAlert).Style(st.TextColor(kit.Red))
				kit.Button("重试", load)
				return
			}
			d := detail.Get()
			if d == nil {
				hint("正在读取…")
				return
			}
			group("对话", d.Coverage.Conversations, true)
			if len(d.Conversations) == 0 {
				hint("此范围没有对话。")
			}
			var sessions []string
			seen := map[string]bool{}
			for _, v := range d.Conversations {
				source(v.Time, v.Quote, v.SessionID, v.MessageID)
				if !seen[v.SessionID] {
					sessions = append(sessions, v.SessionID)
					seen[v.SessionID] = true
				}
			}
			if d.HasMore.Conversations {
				hint("仅显示前 100 条。")
			}
			group("工作事实", d.Coverage.Facts, false)
			if len(d.Facts) == 0 {
				hint("尚无已索引工作事实。")
			}
			for _, v := range d.Facts {
				if ids := factSource.FindStringSubmatch(v.SourceURI); ids != nil {
					source(v.Title+" · "+v.State, v.Quote, ids[1], ids[2])
				} else {
					hint(v.Title + " · 来源已不可用")
				}
			}
			if d.HasMore.Facts {
				hint("仅显示前 50 条。")
			}
			busy := func() bool { return index.Get() != "" }
			for _, session := range sessions {
				action("索引会话 "+session+" 的原文", func() { indexOriginal(session) }).Disabled(busy)
			}
			ui.Show(busy, func() { kit.Button("取消索引", cancel) })
			ui.Show(func() bool { return status.Get() != "" }, func() { ui.Text(status).Role(ui.RoleStatus) })
			group("一次性任务", d.Coverage.Scheduled, false)
			if len(d.Scheduled) == 0 {
				hint("此范围没有一次性任务。")
			}
			for _, v := range d.Scheduled {
				text := v.Name + " · " + v.DueAt + " · " + v.Status
				if v.Fired {
					text += " · 已触发"
				}
				ui.Text(text)
			}
			if d.HasMore.Scheduled {
				hint("仅显示前 100 条。")
			}
			group("运行记录", d.Coverage.Runs, false)
			if len(d.Runs) == 0 {
				hint("此范围没有运行记录。")
			}
			for _, v := range d.Runs {
				ui.Text(v.Kind + " · " + v.OccurredAt + " · " + v.Status)
			}
			if d.HasMore.Runs {
				hint("仅显示前 100 条。")
			}
			group("本机日历", "只在点击后读取，不保存到记忆。", false)
			ui.Dynamic(func() {
				c := calendar.Get()
				title := "读取本机日历"
				if c != nil {
					title = "重新读取日历"
				}
				action(title, readCalendar).Disabled(calendarBusy)
				if msg := calendarError.Get(); msg != "" {
					ui.Text("日历读取失败：" + msg).Role(ui.RoleAlert)
					return
				}
				if c == nil {
					return
				}
				if len(c.Events) == 0 {
					hint("此范围没有日历事件。")
				}
				for _, v := range c.Events {
					ui.Text(v.Title + " · " + v.StartDate + "–" + v.EndDate)
				}
				if c.HasMore {
					hint("仅显示部分日历事件。")
				}
			})
		})
	})
}
