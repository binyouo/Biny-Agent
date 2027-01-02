package app

import (
	"slices"
	"strconv"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// sidebarWorkLimit 是一个项目下面先列几件，其余收在「显示全部」后面。
const sidebarWorkLimit = 5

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

// workRows 是展开后项目下面列出的事，正在看的那件总在里面。
func (d *sidebar) workRows(project, shown string) []string {
	if !d.openWorks.Has(project) {
		return nil
	}
	all := d.showAll.Has(workList(project))
	var ids []string
	for i, need := range d.openWork(project) {
		if all || need.WorkID == shown || i < sidebarWorkLimit {
			ids = append(ids, need.WorkID)
		}
	}
	return ids
}

// workList 是 showAll 里代表项目下面那些事的键，和旧会话的分开。
func workList(project string) string { return "work:" + project }

// toggleWork 手动展开或收起，下次打开仍是这样；有新的事时不自己弹开。
func (d *sidebar) toggleWork(project string) { d.remember(d.openWorks, openWorkPreference, project) }

func (d *sidebar) remember(set *ui.Set[string], preference, key string) {
	set.Toggle(key)
	d.s.prefs.Set(preference, strings.Join(slices.Sorted(slices.Values(set.PeekKeys())), " "))
}

// workFold 是项目行最左边的箭头，展开或收起下面的事。
func (d *sidebar) workFold(project string) {
	open := func() bool { return d.openWorks.Has(project) }
	ui.ButtonBase().Label(func() string {
		text := "展开项目里的事"
		if open() {
			text = "收起项目里的事"
		}
		if count := len(d.openWork(project)); count > 0 {
			text += "，" + strconv.Itoa(count) + " 件"
		}
		if needs := d.s.work.overview.Get()[project].Attention; needs > 0 {
			text += "，" + strconv.Itoa(needs) + " 件等你"
		}
		return text
	}).Expanded(open).FocusRing(false).OnClick(func() { d.toggleWork(project) }).Style(
		st.Width(arrowColumn), st.Height(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Radius(headRadius), kit.FocusRing,
	).Children(func() { headArrow(open) })
}

// projectWorks 把派出去、还没了结的事列在项目下面，点一件就在项目对话里展开它。
func (d *sidebar) projectWorks(project string) {
	rows := func() []string { return d.workRows(project, d.shownWork(project)) }
	all := func() bool { return d.showAll.Has(workList(project)) }
	hidden := func() int { return len(d.openWork(project)) - len(rows()) }
	kit.Reveal(func() bool { return d.openWorks.Has(project) }, func() {
		guide()
		ui.Column().Role(ui.RoleGroup).Label("项目里的事").Style(st.Width(st.Fill), st.Gap(1), st.Padding(2, 0, 6, rowInset)).Children(func() {
			ui.For(rows, workKey, func(id string) { d.workRow(project, id) })
			ui.Show(func() bool { return len(rows()) == 0 }, func() { emptyRow(func() string { return "没有要跟进的事" }) })
			ui.Show(func() bool { return all() && len(rows()) > sidebarWorkLimit || hidden() > 0 }, func() {
				label := func() string {
					if all() {
						return "只看前几件"
					}
					return "显示全部 · 还有 " + strconv.Itoa(hidden()) + " 件"
				}
				d.expandButton(func() {
					kit.Chevron180(all, 10)
					ui.Text(label).Style(st.SingleLine(true), st.MinWidth(0))
				}).Label(label).Expanded(all).OnClick(func() { d.showAll.Toggle(workList(project)) }).Style(st.Margin(0))
			})
		})
	})
}

// workRow 只有一行字，行尾的点说明等你，转圈说明在做；排队的不标。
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
	row := ui.ButtonBase().Label(func() string { return item().Title + "，" + item().state() }).AccessSelected(active).FocusRing(false).OnClick(func() { d.s.work.reveal(project, id) }).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.MinWidth(0), st.NoShrink(true), st.Height(func() float32 { return kit.Dense(rowHeight) }), st.Align(st.Center), st.Justify(st.Start), st.Gap(5), st.Padding(0, 8), st.Radius(rowRadius), st.TextColor(kit.Secondary),
		st.Hover(st.TextColor(kit.Text)), st.When(active, st.TextColor(kit.Text), st.Background(sessionTint)), kit.FocusRing, kit.Interactive(hoverTime), d.reflow(),
	)
	row.Children(func() {
		d.s.markTitle(ui.Text(func() string { return item().Title }).Style(rowText, kit.Grow).TooltipTruncated())
		workMark(item)
	})
}

// workMark 是等你的点，或在做的转圈。
func workMark(item func() workItem) {
	ui.DynamicOn(func() string {
		switch {
		case item().needsYou():
			return "needs"
		case item().Status == "running":
			return "running"
		}
		return ""
	}, func(mark string) {
		switch mark {
		case "needs":
			ui.Box().AccessHidden(true).Tooltip(func() string { return item().state() }).Style(st.Size(6), st.Radius(3), st.NoShrink(true), st.Background(func() st.Color { return item().color() }))
		case "running":
			kit.WorkingIndicator(false).AccessHidden(true)
		}
	})
}

type statusRow struct {
	Project string
	Need    workNeed
}

// statusRows 是所有项目里等你处理的，或正在做的事。正在看的那件不列，它自己那里看得到。
func (d *sidebar) statusRows(needs bool) []statusRow {
	overview := d.s.work.overview.Get()
	var rows []statusRow
	for _, project := range d.tree.Get().order {
		for _, need := range overview[project].Open {
			item := need.item()
			if (needs && item.needsYou() || !needs && item.Status == "running") && !d.viewing(project, need.WorkID) {
				rows = append(rows, statusRow{project, need})
			}
		}
	}
	return rows
}

// viewing 表示主区域正在看这件事。
func (d *sidebar) viewing(project, id string) bool {
	w, at := d.s.work, d.s.active()
	if at.ProjectID != project || w.scope != project {
		return false
	}
	if d.s.isProjectMain(at) {
		return w.selected.Get() == id
	}
	item := w.ofSession(at.SessionID)
	return item != nil && item.WorkID == id
}

// statusSection 在项目上面，先说正在发生的：哪些等你，哪些在做。都没有时不显示。
func (d *sidebar) statusSection() {
	part := func(key, label string, needs bool) {
		rows := func() []statusRow { return d.statusRows(needs) }
		folded := func() bool { return d.foldedStatus.Has(key) }
		ui.Show(func() bool { return len(rows()) > 0 }, func() {
			ui.Column().Role(ui.RoleGroup).Label(label).Style(st.Width(st.Fill), st.NoShrink(true), st.PaddingBottom(statusSpacing), d.reflow()).Children(func() {
				ui.ButtonBase().Group().Label(label).Expanded(func() bool { return !folded() }).FocusRing(false).OnClick(func() { d.remember(d.foldedStatus, foldedStatusPreference, key) }).Style(
					st.Direction(st.Horizontal), listEdge, st.Height(statusHeight), st.NoShrink(true), st.Padding(0, 8), st.Gap(6), st.Align(st.Center), st.Justify(st.Start), st.Radius(rowRadius), kit.Font(11), st.LineHeight(1.43), st.TextColor(kit.Tertiary), kit.FocusRing,
				).Children(func() {
					ui.Text(label).Style(st.NoWrap(true), st.FontWeight(st.Medium))
					ui.Show(folded, func() {
						ui.Text(func() string { return strconv.Itoa(len(rows())) }).Style(kit.Tabular)
					})
					ui.Spacer()
					ui.Box().Style(st.NoShrink(true), st.Opacity(0), st.When(folded, st.Opacity(1)), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), hoverFade).Children(func() {
						kit.Chevron90(func() bool { return !folded() }, 11)
					})
				})
				kit.Reveal(func() bool { return !folded() }, func() {
					ui.Column().Style(st.Width(st.Fill), st.Padding(0, 8, 0, 6.5)).Children(func() {
						ui.For(rows, func(row statusRow) string { return row.Project + "/" + row.Need.WorkID }, d.statusRow)
					})
				})
			})
		})
	}
	part("needs", "等你处理", true)
	part("running", "在做", false)
}

func (d *sidebar) statusRow(row statusRow) {
	project := func() string { return d.tree.Get().projects[row.Project].Name }
	item := func() workItem {
		for _, need := range d.openWork(row.Project) {
			if need.WorkID == row.Need.WorkID {
				return need.item()
			}
		}
		return row.Need.item()
	}
	ui.ButtonBase().Label(func() string { return project() + "：" + item().Title + "，" + item().state() }).FocusRing(false).OnClick(func() { d.s.work.reveal(row.Project, row.Need.WorkID) }).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.MinWidth(0), st.NoShrink(true), st.Height(func() float32 { return kit.Dense(rowHeight) }), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Padding(0, 8), st.Radius(rowRadius), st.TextColor(kit.Secondary),
		st.Hover(st.TextColor(kit.Text), st.Background(kit.Fade(kit.Hover, 0.6))), kit.FocusRing, kit.Interactive(hoverTime), d.reflow(),
	).Children(func() {
		ui.Box().Style(st.Size(iconColumn), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center)).Children(func() { workMark(item) })
		d.s.markTitle(ui.Text(func() string { return item().Title }).Style(rowText, kit.Grow).TooltipTruncated())
		ui.Text(project).AccessHidden(true).Style(st.SingleLine(true), st.MinWidth(0), st.MaxWidth(kit.Scaled(90)), kit.Font(11), st.TextColor(kit.Tertiary))
	})
}
