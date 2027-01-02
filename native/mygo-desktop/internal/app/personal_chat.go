package app

import (
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 主对话像聊天软件一样只留你和 Biny 说的话：不画思考、工具步骤、文件清单和用时，
// 正在做什么由输入框上方的一行说明。普通会话和项目对话照旧显示过程。

// stampGap 是两段话之间要重新标出时间的间隔。
const stampGap = 5 * time.Minute

// stream 是列表里实际画出的行，stamps 是要在上方标时间的行。
type stream struct {
	rows   []*Row
	stamps map[*Row]string
}

func (a stream) equal(b stream) bool {
	return slices.Equal(a.rows, b.rows) && maps.Equal(a.stamps, b.stamps)
}

func (s *Store) stream() stream {
	rows := s.rows.Get()
	if !s.viewingMain() {
		return stream{rows: rows}
	}
	out := stream{stamps: map[*Row]string{}}
	var last time.Time
	for _, row := range rows {
		at, err := time.Parse(time.RFC3339, row.data.Get().Time)
		at = at.Local()
		if err == nil && (row.Kind == "user" || row.Kind == "label") {
			switch {
			case last.IsZero() || at.Format(time.DateOnly) != last.Format(time.DateOnly):
				out.stamps[row] = personalWhen(at, time.Now())
			case at.Sub(last) > stampGap:
				out.stamps[row] = personalClock(at)
			}
		}
		if err == nil {
			last = at
		}
		if inStream(row) {
			out.rows = append(out.rows, row)
		}
	}
	return out
}

// inStream 表示这一行在主对话里有内容可看。过程行只在带着授权请求、图片或小组件时留下。
func inStream(row *Row) bool {
	switch row.Kind {
	case "status", "working", "compaction", "files", "versions", "empty":
		return false
	case "assistant":
		return strings.TrimSpace(row.text.Get()) != ""
	case "activity":
		d := row.data.Get()
		return awaitsApproval(d, "") || len(d.Images) > 0 || len(d.Widgets) > 0
	case "task":
		p := row.data.Get().Permission
		return p != nil && !p.Resolved
	}
	return true
}

// quietActivity 是过程行在主对话里留下的部分。
func (v *timelineView) quietActivity(row *Row) {
	ui.Column().Style(st.Width(st.Fill), st.MinWidth(0), st.Gap(8)).Children(func() {
		ui.For(func() []Permission {
			return slices.DeleteFunc(slices.Clone(row.data.Get().Approvals), func(p Permission) bool { return p.Resolved })
		}, func(p Permission) string { return p.RequestID }, v.s.pendingPermission)
		ui.For(func() []string { return row.data.Get().Widgets }, func(id string) string { return id }, func(id string) { v.activityWidget(row, id) })
		ui.For(func() []ActivityImages { return row.data.Get().Images }, func(group ActivityImages) ActivityImages { return group }, v.activityImages)
	})
}

// stamp 是居中的时间。
func (v *timelineView) stamp(row *Row) {
	at := func() string { return v.stream.Get().stamps[row] }
	ui.Show(func() bool { return at() != "" }, func() {
		ui.Row().Style(st.Width(st.Fill), st.Justify(st.Center), st.Padding(10, 0, 8, 0)).Children(func() {
			ui.Text(at).Style(kit.Font(11), kit.Tabular, st.TextColor(kit.Tertiary))
		})
	})
}

// replyBubble 与 userBubble 对称，左上角指向 Biny。
var replyBubble = st.Of(
	st.Background(kit.Raised), st.TextColor(kit.Text), st.Shadow(st.BoxShadow{Spread: 0.5, Color: bubbleEdge}),
	st.Padding(9, 15), st.Radius(4, 24, 24, 24), st.MaxWidth(st.Percent(80)), st.MinWidth(0),
)

// wideBlock 是需要占满一栏的内容：表格、代码、图片和公式，挤在窄气泡里看不全。
var wideBlock = regexp.MustCompile("(?m)^\\s*(```|~~~|\\|)|!\\[|\\$\\$")

// bubble 在主对话里给回复正文套上气泡，其他会话原样显示。
func (v *timelineView) bubble(row *Row, body func()) {
	if !ui.Untrack(v.s.viewingMain) {
		body()
		return
	}
	wide := func() bool { return wideBlock.MatchString(row.text.Get()) }
	ui.Row().Style(st.Width(st.Fill), st.Justify(st.Start)).Children(func() {
		ui.Column().Style(replyBubble, st.When(wide, st.Width(st.Fill), st.MaxWidth(st.Percent(100)))).Children(body)
	})
}

// doing 是 Biny 这会儿在做什么，一行说完；空字符串表示没在忙，或正等你处理。
func (s *Store) doing() string {
	if !s.state.Get().Busy {
		return ""
	}
	rows := s.rows.Get()
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		d := row.data.Get()
		switch row.Kind {
		case "status", "working":
			if !d.Suppressed {
				return firstOf(row.text.Get(), "思考中")
			}
		case "permission", "question":
			if p := d.Permission; p != nil && !p.Resolved {
				return ""
			}
		case "activity":
			if d.Header.Waiting || awaitsApproval(d, "") {
				return ""
			}
			if at := activeStep(d); at >= 0 && d.Items[at].Type != "reasoning" {
				return strings.TrimSpace(d.Items[at].Verb + " " + strings.Join(strings.Fields(d.Items[at].Object), " "))
			}
			return "思考中"
		case "task":
			if p := d.Permission; p != nil && !p.Resolved {
				return ""
			}
			return "思考中"
		case "assistant":
			if !row.done.Get() {
				return "正在回复"
			}
			return "思考中"
		case "user":
			return "思考中"
		}
	}
	return "思考中"
}

// dock 贴在输入框上方：后台等你点头的事，和正在做什么。
func (p *personalUI) dock() {
	ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
		ui.Show(func() bool { return p.failure.Get() != "" }, func() {
			ui.Row().Style(personalLine).Children(func() {
				ui.Text(p.failure).Role(ui.RoleAlert).Selectable().Style(kit.Grow, kit.Font(12), st.TextColor(kit.Red))
				kit.Button("重新读取", p.refresh).Disabled(p.busy)
			})
		})
		ui.Dynamic(func() {
			items := p.approvals()
			if len(items) == 0 {
				return
			}
			size := ui.Current().Size()
			ui.ScrollView().Role(ui.RoleGroup).Label("等你处理").Style(personalBox, st.MaxHeight(func() float32 { return max(size.Get().Height*0.35, 120) })).Children(func() {
				for i, item := range items {
					p.approval(item, i > 0)
				}
			})
		})
		busy := ui.NewMemo(func() bool { return p.s.doing() != "" })
		ui.Show(busy, func() {
			label := ui.NewMemo(func() string { return "Biny · " + firstOf(p.s.doing(), "思考中") })
			ui.Row().Role(ui.RoleStatus).Label(label).Style(
				st.AlignSelf(st.Start), st.MaxWidth(420), st.MinWidth(0), st.Align(st.Center), st.Gap(7), st.Padding(5, 12, 5, 9), st.Radius(999), st.Background(kit.Soft), kit.FadeRise(kit.Base, 4),
			).Children(func() {
				kit.Orb(kit.OrbSolving, 16)
				kit.Shimmer(label.Get, kit.Font(12), st.SingleLine(true), st.MinWidth(0))
			})
		})
	})
}

// approvals 是后台运行等你点头的事；主对话自己的授权卡片已经在对话里。
func (p *personalUI) approvals() []personalApproval {
	o := p.data.Get()
	if o == nil {
		return nil
	}
	return slices.DeleteFunc(slices.Clone(o.Approvals), func(a personalApproval) bool {
		return a.ProjectID == p.ref.ProjectID && a.SessionID == p.ref.SessionID
	})
}

func (p *personalUI) approval(item personalApproval, divided bool) {
	row := ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(10), st.Padding(10, 12), st.NoShrink(true))
	if divided {
		row.Style(personalDivider)
	}
	row.Children(func() {
		ui.Box().Style(st.Size(28), st.NoShrink(true), st.Radius(8), st.Justify(st.Center), st.Align(st.Center), st.Background(kit.AmberBg), st.TextColor(kit.Amber)).Children(func() { kit.Icon("hand", 15) })
		ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
			personalHead(item.Title, "", kit.Tertiary)
			source := ""
			if item.Source != "" {
				source = "来自 " + item.Source
			}
			ui.Text(personalJoin(item.Detail, item.Preview, source)).Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Secondary), st.MaxLines(3), st.Width(st.Fill)).TooltipTruncated()
		})
		ui.Row().Style(st.Gap(8), st.NoShrink(true), st.AlignSelf(st.Center)).Children(func() {
			if item.NeedsConfirmation {
				kit.Button("打开处理", func() { p.open(item.ProjectID, item.SessionID) })
				return
			}
			resolve := func(approved bool) {
				p.act(params{"kind": "approval", "projectId": item.ProjectID, "requestId": item.RequestID, "approved": approved})
			}
			kit.Button("拒绝", func() { resolve(false) }).Disabled(p.busy)
			kit.PrimaryButton("批准", func() { resolve(true) }).Disabled(p.busy)
		})
	})
}
