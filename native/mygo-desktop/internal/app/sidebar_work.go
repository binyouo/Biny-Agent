package app

import (
	"slices"
	"strconv"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// sidebarWorkLimit 是一个项目下面最多列几件，再多的到右侧一栏里看。
const sidebarWorkLimit = 6

// item 让侧栏的一行用和卡片一样的状态点与文字。
func (n workNeed) item() workItem {
	item := workItem{WorkID: n.WorkID, Title: n.Title, Status: n.Status}
	if n.PR != "" {
		item.PR = &workPR{Note: &struct{ Kind, Text string }{n.PR, prNotes[n.PR]}}
	}
	return item
}

func (d *sidebar) openWork(project string) []workNeed { return d.s.work.overview.Get()[project].Open }

// shownWork 是正在看的那件事，不在项目下面列着时为空。
func (d *sidebar) shownWork(project string) string {
	w, at := d.s.work, d.s.active()
	if at.ProjectID != project || w.scope != project {
		return ""
	}
	id := ""
	if d.s.isProjectMain(at) {
		id = w.selected.Get()
	} else if item := w.ofSession(at.SessionID); item != nil {
		id = item.WorkID
	}
	if !slices.Contains(d.workRows(project, id), id) {
		return ""
	}
	return id
}

// workRows 是项目下面列出的事；收起时只留正在看的那件。
func (d *sidebar) workRows(project, shown string) []string {
	var ids []string
	folded := d.foldedWork.Has(project)
	for i, need := range d.openWork(project) {
		if need.WorkID == shown || !folded && i < sidebarWorkLimit {
			ids = append(ids, need.WorkID)
		}
	}
	return ids
}

// workFold 收起或展开项目下面的事。
func (d *sidebar) workFold(project string) {
	open := func() bool { return !d.foldedWork.Has(project) }
	ui.Show(func() bool { return len(d.openWork(project)) > 0 }, func() {
		ui.ButtonBase().Label(func() string {
			if open() {
				return "收起项目里的事"
			}
			return "展开项目里的事"
		}).Expanded(open).FocusRing(false).OnClick(func() { d.arm(); d.foldedWork.Toggle(project) }).Style(
			st.Size(24), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(7), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.HoverTint)), kit.FocusRing, hoverFade,
		).Children(func() { kit.Chevron90(open, 12) })
	})
}

// projectWorks 把派出去、还没了结的事列在项目下面，点一件就在项目对话里展开它。
func (d *sidebar) projectWorks(project string) {
	rows := func() []string { return d.workRows(project, d.shownWork(project)) }
	more := func() int { return len(d.openWork(project)) - sidebarWorkLimit }
	kit.Reveal(func() bool { return len(rows()) > 0 }, func() {
		ui.Box().AccessHidden(true).Style(st.Position(st.Absolute), st.Left(21.5), st.Top(1), st.Bottom(6), st.Width(1), st.Background(kit.SidebarBorder))
		ui.Column().Role(ui.RoleGroup).Label("项目里的事").Style(st.Width(st.Fill), st.Gap(1), st.Padding(1, 0, 4, 28)).Children(func() {
			ui.For(rows, workKey, func(id string) { d.workRow(project, id) })
			ui.Show(func() bool { return more() > 0 && !d.foldedWork.Has(project) }, func() {
				label := func() string { return "还有 " + strconv.Itoa(more()) + " 件" }
				ui.ButtonBase().Label(label).FocusRing(false).OnClick(func() {
					d.s.work.panel.Set(true)
					d.s.work.reveal(project, "")
				}).Style(
					st.AlignSelf(st.Start), st.Height(24), st.Padding(0, 8, 0, 21), st.Align(st.Center), st.Radius(7), kit.Font(kit.SizeCaption), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing, hoverFade,
				).Children(func() { ui.Text(label) })
			})
		})
	})
}

func (d *sidebar) workRow(project, id string) {
	var last workItem
	item := func() workItem {
		open := d.openWork(project)
		if at := slices.IndexFunc(open, func(need workNeed) bool { return need.WorkID == id }); at >= 0 {
			last = open[at].item()
		}
		return last
	}
	active := func() bool { return d.shownWork(project) == id }
	ui.ButtonBase().Label(func() string { return item().Title + "，" + item().state() }).AccessSelected(active).FocusRing(false).OnClick(func() { d.s.work.reveal(project, id) }).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.MinWidth(0), st.NoShrink(true), st.Height(func() float32 { return kit.Dense(28) }), st.Align(st.Center), st.Justify(st.Start), st.Gap(5), st.Padding(0, 8, 0, 4), st.Radius(8), st.TextColor(kit.Secondary),
		st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), st.When(active, st.TextColor(kit.Text), st.Background(sessionTint), st.Hover(st.Background(sessionTint))), kit.FocusRing, kit.Interactive(hoverTime), d.reflow(),
	).Children(func() {
		workDot(item, 6, int(id[len(id)-1]))
		d.s.markTitle(ui.Text(func() string { return item().Title }).Style(kit.Grow, st.SingleLine(true), kit.Font(12.5)).TooltipTruncated())
		ui.Show(func() bool { return item().needsYou() }, func() { workState(item) })
	})
}
