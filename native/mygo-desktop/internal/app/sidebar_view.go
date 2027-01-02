package app

import (
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/mascot"
)

const (
	hoverTime = 120 * time.Millisecond
	rowTime   = 160 * time.Millisecond
)

// hoverFade 是侧栏文字和图标的悬停过渡。
var hoverFade = ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: hoverTime, Ease: kit.EaseHover}, Colors: true, Opacity: true})

func fill() st.Attr { return st.Of(st.Width(st.Fill), st.Height(st.Fill)) }

// reflow 让行在删除、置顶和排序后平移到新位置。
func (d *sidebar) reflow() st.Attr {
	return st.When(d.armed, ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 240 * time.Millisecond, Ease: ui.EaseInOut}, Position: true}))
}

// view 是侧栏、左缘浮出区和顶部按钮。它盖在主区域之上，主区域用 layout.flow 让出位置。
func (d *sidebar) view() {
	l := &d.layout
	d.tree = ui.NewMemoFunc(d.buildTree, func(_, _ *sideTree) bool { return false })
	ui.Watch(func() string {
		if at := d.s.active(); !d.s.inProject(at) {
			return at.ProjectID
		}
		return ""
	}, func(id, _ string) {
		if id != "" {
			d.openProjects.Add(id)
		}
	})
	floating := func() bool { return l.collapsed.Get() && l.phase.Get() != peekIdle }
	hidden := func() bool { return !l.visible() || l.phase.Get() == peekClosing }
	ui.Column().Role(ui.RoleNavigation).Label("主导航").IgnoreInput(hidden).AccessHidden(hidden).Style(
		st.Position(st.Absolute), st.Top(0), st.Left(0), st.Bottom(0), st.Padding(10, 0), st.Overflow(st.Clip),
		st.Width(func() float32 {
			if floating() {
				return l.width.Get()
			}
			return l.visual.Get()
		}),
		st.X(func() float32 {
			if floating() {
				return (l.slide.Get() - 1) * l.width.Get()
			}
			return 0
		}),
		st.Opacity(func() float32 {
			if floating() {
				return l.slide.Get()
			}
			return l.shade.Get()
		}),
	).Children(func() {
		d.card()
		ui.Show(func() bool { return !l.collapsed.Get() }, d.resizer)
	})
	d.chrome()
}

func (d *sidebar) card() {
	l := &d.layout
	ui.Column().Style(
		st.Width(func() float32 { return l.width.Get() - 20 }), st.Height(st.Fill), st.NoShrink(true), st.MarginLeft(10), st.Overflow(st.Clip),
		st.Radius(16), st.BorderWidth(1), st.BorderColor(kit.SidebarBorder), st.Background(kit.Sidebar), st.Shadow(st.BoxShadow{Y: 8, Blur: 28, Spread: -10, Color: kit.ShadowSidebar}),
	).Children(func() {
		ui.Box().DragWindow().Style(st.Height(41), st.Width(st.Fill), st.NoShrink(true), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.SidebarBorder), st.Background(kit.SidebarTopTint))
		ui.Show(d.selecting, d.selectionBar)
		ui.Show(func() bool { return d.deleteError.Get() != "" }, func() {
			ui.Text(d.deleteError).Role(ui.RoleAlert).Style(st.Padding(6, 10), st.TextColor(kit.Red), kit.Font(12))
		})
		// 列表比卡片内侧宽 2，右侧的数字和按钮与顶部按钮对齐。
		ui.ScrollView().Style(st.Grow(1), st.MinHeight(0), st.Width(func() float32 { return l.width.Get() - 20 }), st.Padding(14, 0, 12, 0)).Children(d.sections)
		ui.Row().Style(st.Height(46), st.NoShrink(true), st.Width(st.Fill), st.Align(st.Center), st.Padding(6, 8), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.SidebarBorder)).Children(func() {
			ui.ButtonBase().Label("设置").FocusRing(false).OnClick(func() { d.s.OpenSettings("") }).Style(
				st.Grow(1), st.Height(32), st.Justify(st.Start), st.Align(st.Center), st.Gap(8), st.Padding(0, 8), st.Radius(8), kit.Font(kit.SizeSidebar), st.TextColor(kit.Secondary),
				st.Hover(st.TextColor(kit.Text)), st.Pressed(st.Scale(0.98)), kit.FocusRing, kit.Interactive(hoverTime),
			).Children(func() {
				kit.Icon("settings", 16)
				ui.Text("设置").Style(st.NoWrap(true))
			})
		})
	})
}

func (d *sidebar) selectionBar() {
	ui.Shortcut(0, ui.KeyEscape, d.stopSelecting)
	button := st.Of(st.Gap(4), st.Padding(4), st.Radius(8), st.Align(st.Center), st.Hover(st.Background(kit.Hover)), st.Disabled(st.Opacity(0.4)), kit.FocusRing)
	ui.Row().Role(ui.RoleToolbar).Label("会话多选").Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(6, 10), kit.Font(12)).Children(func() {
		ui.Text(func() string { return "已选 " + countOr0(len(d.chosen())) + " 项" }).Style(kit.Grow, st.TextColor(kit.Secondary))
		ui.ButtonBase().Label("删除").FocusRing(false).Disabled(func() bool { return len(d.chosen()) == 0 }).OnClick(func() { d.deleteSessions(ui.Untrack(d.chosen), true) }).
			Style(button, st.TextColor(kit.Red)).Children(func() {
			kit.Icon("trash", 14)
			ui.Text("删除")
		})
		ui.ButtonBase().Label("退出多选").FocusRing(false).OnClick(d.stopSelecting).Style(button).Children(func() { kit.Icon("close", 14) })
	})
}

func countOr0(count int) string { return firstOf(countLabel(count, false), "0") }

func (d *sidebar) sections() {
	d.personalRow()
	d.nav()
	ui.Show(func() bool {
		return len(d.workProjects(true)) > 0 || len(d.tree.Get().pinned) > 0 || len(d.section(true)) > 0
	}, func() {
		count := func() int { return len(d.workProjects(true)) + len(d.tree.Get().pinned) + len(d.section(true)) }
		d.sectionView("已置顶", "pinned", d.pinned, count, nil, func() {
			d.workList(true)
			d.sessionList(func() []desk.SessionRef { return d.tree.Get().pinned }, true, false)
			d.projectList("pinned")
		})
	})
	ui.Show(func() bool { return len(d.workProjects(false)) > 0 }, func() {
		d.sectionView("项目", "created", d.created, func() int { return len(d.workProjects(false)) }, nil, func() { d.workList(false) })
	})
	d.sectionView("目录", "projects", d.projects, func() int { return len(d.section(false)) }, d.projectActions, func() {
		d.projectList("projects")
		ui.Show(func() bool { return len(d.section(false)) == 0 }, func() {
			emptyRow(func() string {
				if len(d.tree.Get().order) == 0 {
					return "暂无目录，点击 + 添加"
				}
				return "所有目录已置顶"
			})
		})
	})
	ui.Show(func() bool { return len(d.tree.Get().loose) > 0 }, func() {
		d.sectionView("对话", "dialogue", d.dialogue, func() int { return len(d.tree.Get().loose) }, nil, func() {
			d.collapsibleList("", dialogueSessionLimit, func() []desk.SessionRef { return d.tree.Get().loose })
		})
	})
}

// personalRow 是个人助手的入口：小头像在左，名字和它现在的状态在右。
func (d *sidebar) personalRow() {
	s := d.s
	biny := mascot.New(s.mascotState, s.pointer)
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(0, 8)).Children(func() {
		ui.ButtonBase().Label("Biny").AccessSelected(d.personalActive).FocusRing(false).OnClick(func() { biny.Tap(); s.OpenPersonal() }).Style(
			st.Width(st.Fill), st.Justify(st.Start), st.Align(st.Center), st.Gap(10), st.Padding(6, 8), st.Radius(10),
			st.Hover(st.Background(kit.Hover)), st.When(d.personalActive, st.Background(sessionTint), st.Hover(st.Background(sessionTint))), kit.FocusRing, kit.Interactive(hoverTime),
		).Children(func() {
			ui.Box().Style(st.Size(44), st.NoShrink(true), st.Radius(22), st.Shadow(st.BoxShadow{Spread: 1, Color: kit.Border})).Children(func() { biny.View() })
			ui.Column().Style(kit.Grow, st.Gap(1)).Children(func() {
				ui.Text("Biny").Style(st.SingleLine(true), kit.Font(kit.SizeBody), st.LineHeight(1.35), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
				// 没事时写明这是谁，状态来去时这一行不跳动。
				ui.Text(func() string { return firstOf(s.mascotState().Status(), "个人助手") }).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(12), st.LineHeight(1.3), st.TextColor(kit.Tertiary))
			})
		})
	})
}

// nav 是列表上方的固定入口。项目只在这里手动新建。
func (d *sidebar) nav() {
	s := d.s
	item := func(icon, text, label string, run func()) {
		ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(
			st.Width(st.Fill), st.Height(func() float32 { return kit.Dense(32) }), st.Justify(st.Start), st.Align(st.Center), st.Gap(10), st.Padding(0, 8), st.Radius(8), kit.Font(kit.SizeSidebar), st.TextColor(kit.Secondary),
			st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), kit.FocusRing, kit.Interactive(hoverTime),
		).Children(func() {
			kit.Icon(icon, 16)
			ui.Text(text).Style(st.NoWrap(true))
		})
	}
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(1), st.Padding(0, 8), st.MarginTop(12)).Children(func() {
		item("compose", "新建", "新建任务", s.NewTopLevelTask)
		item("search", "搜索", "搜索", s.OpenSearch)
		item("layers", "项目", "新建项目", s.dialogs.showCreateProject)
	})
}

func emptyRow(text func() string) ui.Element {
	return ui.Text(text).Style(st.MinHeight(30), st.Margin(0, 8), st.Padding(5, 8), st.TextColor(kit.Secondary), kit.Font(12))
}

// sectionView 是一个可以收起的分区，收起后标题旁写明里面有几项。
func (d *sidebar) sectionView(label, key string, open *ui.Signal[bool], count func() int, actions func(), content func()) {
	ui.Column().Role(ui.RoleGroup).Label(label).Style(st.Width(st.Fill), st.NoShrink(true), st.MarginTop(14), d.reflow()).Children(func() {
		ui.Row().Group().Style(st.MinHeight(26), st.Align(st.Center), st.Gap(2), st.Margin(0, 6)).Children(func() {
			ui.ButtonBase().Group().Label(label).Expanded(open).FocusRing(false).OnClick(func() { d.fold(key, open) }).Style(
				kit.Grow, st.Height(26), st.Justify(st.Start), st.Align(st.Center), st.Gap(5), st.Padding(0, 10), st.Radius(8), kit.Font(kit.SizeCaption), st.FontWeight(st.Medium), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing, hoverFade,
			).Children(func() {
				ui.Text(label).Style(st.NoWrap(true))
				ui.Show(func() bool { return !open.Get() && count() > 0 }, func() {
					ui.Text(func() string { return countLabel(count(), false) }).Style(kit.Tabular, st.FontWeight(st.Regular))
				})
				ui.Box().Style(st.Size(15), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Opacity(0), st.TextColor(kit.Secondary), st.Rotate(-90),
					st.When(open, st.Opacity(1), st.Rotate(0)), st.GroupHover(st.Opacity(1)), turn).Children(func() { kit.Icon("chevron", 14) })
			})
			if actions != nil {
				ui.Row().Style(st.Align(st.Center), st.Gap(1), st.Opacity(0.65), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), hoverFade).Children(actions)
			}
		})
		// 收起时不挂载：看不见的标题不该参与隐私截图的打码，旧会话多时也不用全部建出来。
		kit.Reveal(open.Get, content)
	})
}

// turn 是箭头转向的过渡。
var turn = ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: rowTime, Ease: kit.EaseHover}, Opacity: true, Pose: true, Colors: true})

func (d *sidebar) projectActions() {
	sorting, creating := ui.NewSignal(false), ui.NewSignal(false)
	kit.DropMenu(kit.IconButton("more", 24, 14, "目录排序", nil), sorting, kit.MenuOption{Label: "目录排序菜单", Width: 180}, func(m *kit.Menu) {
		m.Heading("排序方式")
		for _, item := range [][2]string{{"recent", "最近打开"}, {"manual", "手动排序"}} {
			m.Choice(item[1], d.sort.Peek() == item[0], func() { d.setSort(item[0]) })
		}
	})
	kit.DropMenu(kit.IconButton("add", 24, 14, "添加目录", nil), creating, kit.MenuOption{Label: "添加目录菜单"}, func(m *kit.Menu) {
		m.Item("add", "新建空目录", d.s.dialogs.showNewProject)
		m.Item("folder", "使用现有文件夹", d.s.OpenProject)
		m.Item("globe", "远程主机上的文件夹", d.s.dialogs.showRemoteProject)
	})
}

func (d *sidebar) projectList(section string) {
	ui.For(func() []string { return d.section(section == "pinned") }, func(id string) string { return id }, func(id string) { d.projectGroup(id, section) })
}

// projectGroup 是一个目录和其中的会话，可以拖动换位置。
func (d *sidebar) projectGroup(id, section string) {
	project := ui.NewMemo(func() desk.Project { return d.tree.Get().projects[id] })
	open := func() bool { return d.openProjects.Has(id) }
	roots := func() []desk.SessionRef { return d.tree.Get().roots[id] }
	mark := func(after bool) func() bool {
		return func() bool { return d.drop.Get() == dropMark{ID: id, After: after} }
	}
	line := func(after bool) {
		ui.Show(mark(after), func() {
			bar := ui.Box().Style(st.Position(st.Absolute), st.Left(0), st.Right(0), st.Height(2), st.Radius(2), st.Background(kit.Accent), st.Top(-2))
			if after {
				bar.Style(st.Top(st.Auto), st.Bottom(-2))
			}
		})
	}
	var group ui.Element
	below := func(at ui.Point) bool { box := group.Bounds(); return at.Y >= box.Y+box.H/2 }
	group = ui.Column().Style(st.Width(st.Fill), st.Padding(1, 8), st.NoShrink(true), st.When(func() bool { return d.dragging.Get() == id }, st.Opacity(0.45)), d.reflow()).
		OnDragMove(func(v draggedProject, at ui.Point) {
			if v.Section == section && v.ID != id {
				d.drop.Set(dropMark{ID: id, After: below(at)})
			}
		}).
		OnDragOver(func(_ draggedProject, over bool) {
			if !over && d.drop.Peek().ID == id {
				d.drop.Set(dropMark{})
			}
		}).
		OnDrop(func(v draggedProject, at ui.Point) {
			d.drop.Set(dropMark{})
			if v.Section == section {
				d.moveProject(v, id, below(at))
			}
		})
	group.Children(func() {
		d.directoryRow(project, section, open)
		kit.Reveal(open, func() {
			ui.Box().Style(st.Position(st.Absolute), st.Left(15.5), st.Top(2), st.Bottom(4), st.Width(1), st.Background(kit.SidebarBorder))
			ui.Show(func() bool { return len(roots()) == 0 && !d.canLoadRoots(id) }, func() {
				emptyRow(func() string { return "没有聊天" }).Style(st.MarginLeft(24))
			}, func() { d.collapsibleList(id, projectSessionLimit, roots) })
		})
		line(false)
		line(true)
	})
}

func (d *sidebar) directoryRow(project *ui.Memo[desk.Project], section string, open func() bool) {
	s, id := d.s, project.Peek().ID
	menu := ui.NewSignal(false)
	active := func() bool { at := s.active(); return at.ProjectID == id && at.SessionID == "" }
	lit := st.Of(st.GroupHover(st.TextColor(kit.Text)), st.When(active, st.TextColor(kit.Text)), hoverFade)
	row := ui.Row().Group().Style(st.Width(st.Fill), st.Align(st.Center), st.Radius(8))
	d.scrollTo(row, desk.SessionRef{ProjectID: id})
	row.Drag(draggedProject{id, section}).OnDragging(func(on bool) {
		if on {
			menu.Set(false)
			d.dragging.Set(id)
			return
		}
		d.dragging.Set("")
		d.drop.Set(dropMark{})
	}).Children(func() {
		ui.ButtonBase().Label(func() string { return project.Get().Name }).Expanded(open).FocusRing(false).
			OnClick(func() { d.openProjects.Toggle(id) }).Style(
			kit.Grow, st.Height(func() float32 { return kit.Dense(32) }), st.Justify(st.Start), st.Align(st.Center), st.Gap(6), st.Padding(0, 8), st.Radius(8), st.Overflow(st.Clip), kit.Font(kit.SizeSidebar), st.TextColor(kit.Secondary), st.FontWeight(st.Medium),
			st.GroupHover(st.PaddingRight(58)), st.GroupFocusWithin(st.PaddingRight(58)), st.When(menu, st.PaddingRight(58)), lit, kit.FocusRing,
		).Children(func() {
			ui.DynamicOn(func() string { return project.Get().IconDataURL }, func(icon string) {
				if bitmap := dataImage(icon); bitmap != nil {
					ui.Image(func() ui.ImageSource { return bitmap }).Style(st.Size(16), st.NoShrink(true)).AccessHidden(true)
					return
				}
				kit.IconOf(func() string {
					if open() {
						return "folder-open"
					}
					return "folder"
				}, 16)
			})
			ui.Text(func() string { return project.Get().Name }).Style(st.SingleLine(true), st.MinWidth(0))
			ui.Box().Style(st.Size(12), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Tertiary), st.Rotate(-90), st.When(open, st.Rotate(0), st.Opacity(0)),
				st.GroupHover(st.Opacity(1), st.TextColor(kit.Secondary)), st.GroupFocusWithin(st.Opacity(1)), st.When(active, st.TextColor(kit.Secondary)), turn).Children(func() { kit.Icon("chevron", 12) })
			ui.Spacer()
			ui.Show(func() bool { return project.Get().Missing }, func() {
				ui.Box().Label("路径不可用").Tooltip("路径不可用").Style(st.Size(5), st.Radius(2.5), st.NoShrink(true), st.Background(kit.Red))
			})
			count := func() string { return countLabel(len(d.tree.Get().roots[id]), d.canLoadRoots(id)) }
			ui.Text(count).Label(func() string { return count() + " 个会话" }).Style(st.NoShrink(true), st.TextColor(kit.Tertiary), kit.Font(kit.SizeCaption), st.FontWeight(st.Regular), st.FontFeatures("tnum"),
				st.GroupHover(st.Opacity(0)), st.GroupFocusWithin(st.Opacity(0)), st.When(menu, st.Opacity(0)), hoverFade)
		})
		ui.Row().Style(st.Position(st.Absolute), st.Top(4), st.Right(4), st.Align(st.Center), st.Gap(1), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), st.When(menu, st.Opacity(1)), hoverFade).Children(func() {
			kit.IconButton("compose", 24, 14, "新建任务 "+project.Peek().Name, func() { s.NewTask(id, false, false) }).Tooltip("新建任务")
			more := kit.IconButton("more", 24, 14, project.Peek().Name+" 目录操作", nil).Tooltip("目录操作")
			kit.DropMenu(more, menu, kit.MenuOption{Label: "目录操作菜单"}, func(m *kit.Menu) { d.projectMenu(m, project.Peek()) })
		})
	})
}

func (d *sidebar) workList(pinned bool) {
	ui.Column().Style(st.Width(st.Fill), st.Gap(1), st.Padding(1, 8)).Children(func() {
		ui.For(func() []string { return d.workProjects(pinned) }, func(id string) string { return id }, d.workRow)
	})
}

// workRow 是一个手动新建的项目，点开就是它的对话。
func (d *sidebar) workRow(id string) {
	s := d.s
	project := ui.NewMemo(func() desk.Project { return d.tree.Get().projects[id] })
	menu := ui.NewSignal(false)
	work := func() projectSummary { return s.work.overview.Get()[id] }
	name := func() string { return work().Name }
	active := func() bool { at := s.active(); return at.ProjectID == id && s.inProject(at) }
	row := ui.Row().Group().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Radius(8), d.reflow())
	d.scrollTo(row, desk.SessionRef{ProjectID: id, SessionID: projectRow})
	row.Children(func() {
		ui.ButtonBase().Label(name).AccessSelected(active).FocusRing(false).OnClick(func() { s.OpenProjectMain(id, false) }).Style(
			kit.Grow, st.MinHeight(func() float32 { return kit.Dense(34) }), st.Justify(st.Start), st.Align(st.Center), st.Gap(9), st.Padding(4, 8), st.Radius(8), st.Overflow(st.Clip), st.TextColor(kit.Secondary),
			st.Hover(st.Background(kit.Hover)), st.When(active, st.Background(sessionTint), st.Hover(st.Background(sessionTint))), kit.FocusRing, kit.Interactive(hoverTime),
		).Children(func() {
			d.projectTile(project, name, active)
			ui.Column().Style(kit.Grow, st.Gap(1)).Children(func() {
				ui.Text(name).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(kit.SizeSidebar), st.LineHeight(1.35), st.FontWeight(st.Medium), st.When(active, st.TextColor(kit.Text)), st.GroupHover(st.TextColor(kit.Text)), hoverFade)
				ui.Show(func() bool { return work().Line != "" }, func() {
					s.markTitle(ui.Text(func() string { return work().Line }).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(12), st.LineHeight(1.3), st.TextColor(kit.Tertiary)).TooltipTruncated())
				})
			})
			ui.Show(func() bool { return project.Get().Missing }, func() {
				ui.Box().Label("路径不可用").Tooltip("路径不可用").Style(st.Size(5), st.Radius(2.5), st.NoShrink(true), st.Background(kit.Red))
			})
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.GroupHover(st.Opacity(0)), st.GroupFocusWithin(st.Opacity(0)), st.When(menu, st.Opacity(0)), hoverFade).Children(func() {
				ui.Show(func() bool { return work().Attention > 0 }, func() {
					count := func() string { return countLabel(work().Attention, false) }
					ui.Text(count).Label(func() string { return count() + " 件事等你处理" }).Style(
						st.MinWidth(18), st.Height(18), st.Padding(0, 5), st.Radius(9), st.TextAlign(st.Center), st.FixedLineHeight(func() float32 { return 18 }),
						st.Background(kit.AmberBg), st.TextColor(kit.Amber), kit.Font(11), st.FontWeight(st.Semibold), kit.Tabular)
				}, func() {
					ui.Show(func() bool { return work().Working > 0 }, func() { kit.WorkingIndicator(false) })
				})
			})
		})
		ui.Row().Style(st.Position(st.Absolute), st.Top(0), st.Bottom(0), st.Right(6), st.Align(st.Center), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), st.When(menu, st.Opacity(1)), hoverFade).Children(func() {
			more := kit.IconButton("more", 24, 14, "项目操作", nil).Label(func() string { return name() + " 项目操作" }).Tooltip("项目操作")
			kit.DropMenu(more, menu, kit.MenuOption{Label: "项目操作菜单"}, func(m *kit.Menu) { d.workMenu(m, project.Peek(), s.work.overview.Peek()[id]) })
		})
	})
}

// projectTile 是项目自己的图标，没有时用名称的首字。
func (d *sidebar) projectTile(project *ui.Memo[desk.Project], name func() string, active func() bool) {
	ui.Box().AccessHidden(true).Style(
		st.Size(20), st.NoShrink(true), st.Radius(6), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.Soft), st.TextColor(kit.Secondary),
		st.When(active, st.TextColor(kit.Text)), kit.Colors(kit.Quick),
	).Children(func() {
		ui.DynamicOn(func() string { return project.Get().IconDataURL }, func(icon string) {
			if bitmap := dataImage(icon); bitmap != nil {
				ui.Image(func() ui.ImageSource { return bitmap }).Style(st.Size(14))
				return
			}
			ui.Text(func() string {
				for _, letter := range strings.TrimSpace(name()) {
					return strings.ToUpper(string(letter))
				}
				return ""
			}).Style(kit.Font(11), st.FontWeight(st.Semibold), st.LineHeight(1))
		})
	})
}

func (d *sidebar) projectMenu(m *kit.Menu, project desk.Project) {
	s, id := d.s, project.ID
	pin := "置顶目录"
	if project.Pinned {
		pin = "取消置顶目录"
	}
	m.Item("compose", "新建隔离任务", func() { s.NewTask(id, false, true) }).Tooltip("在独立 Git 工作树中修改文件").Disabled(project.Missing)
	m.Item("pin", pin, func() { d.arm(); s.PinProject(id, !project.Pinned) })
	m.Item("download", "导入会话…", func() { s.ImportSession(id) })
	m.Item("refresh", "刷新目录状态", func() { s.RefreshProject(id) })
	m.Item("external", kit.RevealLabel(), func() { s.client.Run(s.fail, "revealProject", id) })
	m.Item("terminal", "在终端中打开", func() { s.client.Run(s.fail, "openProjectTerminal", id) })
	m.Item("edit", "重命名目录", func() {
		s.dialogs.rename.Set(renameTarget{Kind: "project", Ref: desk.SessionRef{ProjectID: id}, Title: project.Name})
	})
	m.Separator()
	m.Danger("trash", "移除目录", func() { s.RemoveProject(id) }).Tooltip("仅从侧栏移除，不会删除本地文件")
}

func (d *sidebar) workMenu(m *kit.Menu, project desk.Project, work projectSummary) {
	s, id := d.s, project.ID
	pin := "置顶项目"
	if work.Pinned {
		pin = "取消置顶项目"
	}
	m.Item("compose", "开始新的对话", func() { s.OpenProjectMain(id, true) }).Tooltip("现在这段收进「目录」里，项目里的事都还在").Disabled(project.Missing)
	m.Item("pin", pin, func() { d.arm(); s.work.update(id, params{"pinned": !work.Pinned}, s.fail) })
	m.Item("file", "项目说明…", func() { s.dialogs.preferences.Set(projectTarget{ID: id, Name: work.Name}) }).Tooltip("这个项目里的事都照着做；也能调同时做几件、用哪个模型").Disabled(project.Missing)
	m.Item("edit", "重命名项目", func() {
		s.dialogs.rename.Set(renameTarget{Kind: "work", Ref: desk.SessionRef{ProjectID: id}, Title: work.Name})
	})
	m.Item("external", kit.RevealLabel(), func() { s.client.Run(s.fail, "revealProject", id) })
	m.Separator()
	m.Danger("trash", "移除项目", func() { d.arm(); s.work.remove(id) }).Tooltip("目录、文件和说过的话都留着，对话收进「目录」里")
}

// collapsibleList 先显示前几条一级会话，其余收在「显示全部」后面。
func (d *sidebar) collapsibleList(project string, limit int, roots func() []desk.SessionRef) {
	many := func() bool { return len(roots()) > limit }
	expanded := func() bool { return many() && d.showAll.Has(project) }
	more := func() bool { return project != "" && d.canLoadRoots(project) }
	d.sessionList(func() []desk.SessionRef {
		refs := roots()
		if many() && !expanded() {
			return refs[:limit]
		}
		return refs
	}, false, project != "")
	ui.Show(func() bool { return more() && (expanded() || !many()) }, func() {
		root := d.s.catalog.root(project)
		ui.Show(func() bool { return root.Get().Failed }, func() {
			emptyRow(func() string { return "加载失败，请重试。" }).Role(ui.RoleAlert)
		})
		d.expandButton(project != "", func() { ui.Text("加载更早会话") }).Label("加载更早会话").Busy(func() bool { return root.Get().Loading }).
			Disabled(func() bool { return root.Get().Loading }).OnClick(func() { d.s.catalog.LoadMore(project) })
	})
	ui.Show(many, func() {
		label := func() string {
			if expanded() {
				return "收起"
			}
			return "显示全部 · 还有 " + countLabel(len(roots())-limit, more()) + " 条"
		}
		d.expandButton(project != "", func() {
			kit.Chevron180(expanded, 12)
			ui.Text(label).Style(st.SingleLine(true), st.MinWidth(0))
		}).Label(label).Expanded(expanded).OnClick(func() { d.showAll.Toggle(project) })
	})
}

func (d *sidebar) expandButton(inProject bool, content func()) ui.Element {
	left := float32(16)
	if inProject {
		left = 8
	}
	return ui.ButtonBase().FocusRing(false).Style(st.MinHeight(26), st.Margin(0, 8, 2, left), st.Padding(0, 8, 0, 24), st.Gap(3), st.Radius(8), st.Justify(st.Start), st.Align(st.Center), st.NoShrink(true),
		st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing, d.reflow()).Children(content)
}

func (d *sidebar) sessionList(refs func() []desk.SessionRef, flat, indented bool) {
	left := float32(16)
	if indented {
		left = 8
	}
	ui.Column().Style(st.Width(st.Fill), st.Gap(2), st.Padding(2, 8, 2, left)).Children(func() {
		ui.For(refs, sameRef, func(ref desk.SessionRef) { d.sessionNode(ref, flat) })
	})
}

func sameRef(ref desk.SessionRef) desk.SessionRef { return ref }

// sessionNode 是一条会话和它派生出的会话。
func (d *sidebar) sessionNode(ref desk.SessionRef, flat bool) {
	session := ui.NewMemoFunc(func() desk.Session { return d.tree.Get().sessions[ref] }, sameSession)
	expandable := func() bool { has := session.Get().HasChildren; return !flat && has != nil && *has }
	d.sessionRow(ref, session, flat, expandable)
	ui.Show(expandable, func() {
		kit.Collapse(func() bool { return d.sessionOpen(ref) }, func() {
			ui.Column().Style(st.Width(st.Fill), st.Gap(2), st.Padding(1, 0)).Children(func() {
				ui.For(func() []desk.SessionRef { return d.tree.Get().children[ref] }, sameRef, func(child desk.SessionRef) { d.sessionNode(child, false) })
				ui.Show(func() bool { return d.s.catalog.child(ref).Get().Cursor != "" }, func() {
					d.expandButton(true, func() { ui.Text("显示更多") }).Label("显示更多").Style(st.Margin(0)).OnClick(func() { d.s.catalog.LoadChildren(ref) })
				})
			})
		}).Style(st.Margin(-1, 0))
	})
}

func (d *sidebar) sessionRow(ref desk.SessionRef, session *ui.Memo[desk.Session], flat bool, expandable func() bool) {
	s := d.s
	current := func() bool { return s.active() == ref }
	selected := func() bool { return current() && !d.selecting.Get() }
	menu := ui.NewSignal(false)
	// 按下时底色就滑向这一行，松开在行外再滑回当前会话。
	grounded := func() bool {
		if d.selecting.Get() {
			return false
		}
		if pressed := d.pressed.Get(); pressed.SessionID != "" {
			return pressed == ref
		}
		return current()
	}
	phase := func() deletion { return d.deletions.Get()[ref] }
	running := func() bool { return session.Get().Running() }
	title := func() string { return sessionTitle(session.Get()) }
	loading := func() bool { return s.catalog.child(ref).Get().Loading }
	open := func() bool { return d.sessionOpen(ref) }
	deletable := func() bool { return !d.selecting.Get() && !running() }
	enter := st.Of()
	if flat {
		enter = st.Enter(st.Opacity(0))
	}
	row := ui.Row()
	if !flat {
		d.scrollTo(row, ref)
	}
	row.Group().Busy(func() bool { return phase() != 0 }).IgnoreInput(func() bool { return phase() != 0 }).Style(
		st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Radius(8), st.When(func() bool { return d.selecting.Get() && d.selected.Has(ref) }, st.Background(kit.Selected)),
		st.When(func() bool { return phase() == deleteExiting }, st.Opacity(0), st.Scale(0.98), ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 160 * time.Millisecond, Ease: ui.EaseOut}, Opacity: true, Pose: true})),
		enter, d.reflow(),
	).Children(func() {
		ui.Show(grounded, sessionGround)
		ui.Show(expandable, func() {
			ui.ButtonBase().Label(func() string {
				if open() {
					return "收起子会话"
				}
				return "展开子会话"
			}).Expanded(open).FocusRing(false).Disabled(loading).OnClick(func() { d.toggleSession(ref) }).Style(
				st.Width(16), st.Height(32), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(8), st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing,
			).Children(func() {
				ui.Show(loading, func() { ui.Text("…") }, func() {
					kit.Chevron90(open, 12).Style(st.Radius(4), st.Background(kit.Sidebar))
				})
			})
		}, func() { ui.Box().Style(st.Width(16), st.NoShrink(true)) })
		ui.Show(d.selecting, func() {
			chosen := func() bool { return d.selected.Has(ref) }
			kit.CheckBox(chosen, func() string { return "选择 " + title() }, func() { d.selected.Toggle(ref) }).Style(st.Margin(0, 4))
		})
		var label ui.Element
		item := ui.ButtonBase().FocusRing(false).AccessSelected(selected).Label(func() string {
			if session.Get().Isolation == "worktree" {
				return title() + " · Git 工作树 · " + fullTime(session.Get().UpdatedAt)
			}
			return title()
		}).OnClick(func() {
			if d.selecting.Peek() {
				d.selected.Toggle(ref)
				return
			}
			s.OpenSession(ref)
		}).OnPress(func(down bool) {
			switch {
			case down:
				d.pressed.Set(ref)
			case d.pressed.Peek() == ref:
				d.pressed.Set(desk.SessionRef{})
			}
		}).Style(kit.Grow, st.MinHeight(func() float32 { return kit.Dense(31) }), st.Padding(func() st.Edges { return st.Pad(kit.Dense(4), 8) }), st.Gap(8), st.Align(st.Center), st.Justify(st.Start), st.Radius(8), st.Overflow(st.Clip), st.TextColor(kit.Secondary), kit.FocusRing,
			// 悬停不换底色，只让右侧操作出现并照亮鼠标附近的标题；底色由 sessionGround 绘制。
			st.When(deletable, st.GroupHover(st.PaddingRight(50)), st.GroupFocusWithin(st.PaddingRight(50))),
			st.When(func() bool { return menu.Get() && !grounded() }, st.Background(sessionTint)), hoverFade,
			st.When(func() bool { return session.Get().Archived }, st.Opacity(0.72))).Children(func() {
			label = ui.Row().Style(kit.Grow, st.MinWidth(0), st.Gap(8), st.Align(st.Center), st.Overflow(st.Clip)).Children(func() {
				ui.DynamicOn(func() string {
					switch {
					case session.Get().Pinned:
						return "pin"
					case session.Get().Unread:
						return "unread"
					}
					return ""
				}, func(mark string) {
					switch mark {
					case "pin":
						kit.Icon("pin", 12).Style(st.TextColor(kit.Secondary))
					case "unread":
						ui.Box().Label("未读").Style(st.Size(6), st.Radius(3), st.NoShrink(true), st.Background(kit.Accent))
					}
				})
				text := ui.Text(title).Style(st.SingleLine(true), st.MinWidth(0), st.Shrink(1), kit.Font(kit.SizeSidebar),
					// 常态颜色必须写明：只靠继承时，颜色过渡会先淡到透明再跳回来。
					st.TextColor(kit.Secondary), st.When(selected, st.TextColor(kit.Text), st.FontWeight(st.Medium)), hoverFade)
				s.markTitle(text)
			})
			ui.DynamicOn(func() string {
				if running() {
					return session.Get().Status
				}
				return ""
			}, func(status string) {
				if status != "" {
					kit.WorkingIndicator(status == "waiting_permission")
					return
				}
				full := func() string { return fullTime(session.Get().UpdatedAt) }
				ui.Text(func() string { s.clock.Get(); return sessionAge(session.Get().UpdatedAt, time.Now()) }).Label(func() string { return "上次活动：" + full() }).Tooltip(full).Style(
					st.SingleLine(true), st.NoShrink(true), st.MaxWidth(kit.Scaled(55)), st.LineHeight(1), kit.Font(kit.SizeCaption), st.FontFeatures("tnum"), st.TextColor(kit.Tertiary),
					st.When(deletable, st.GroupHover(st.Opacity(0), st.Width(0), st.Overflow(st.Clip)), st.GroupFocusWithin(st.Opacity(0), st.Width(0), st.Overflow(st.Clip))))
			})
		})
		lampOn(row, label, func() bool { return !d.selecting.Get() && !current() && !menu.Get() })
		kit.ContextMenu(item, menu, kit.MenuOption{Label: "会话操作菜单", Width: 208, Session: true}, func(m *kit.Menu) { d.sessionMenu(m, session.Peek()) })
		ui.Show(deletable, func() { d.sessionActions(session, title) })
	})
}

// actionButton 是会话行右侧的图标按钮，悬停或键盘聚焦时随行出现，悬停只提亮底色和图标。
var actionButton = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Center), st.Gap(3), st.MinWidth(22), st.Height(22), st.Padding(0, 4), st.Radius(8), kit.Font(11), st.FontWeight(st.Medium), st.LineHeight(1),
	st.TextColor(kit.DeleteMuted), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)),
	kit.FocusRing, kit.Colors(200*time.Millisecond),
)

// sessionActions 把归档和删除按钮放在行右侧，悬停时替换掉时间。
func (d *sidebar) sessionActions(session *ui.Memo[desk.Session], title func() string) {
	s := d.s
	ui.Row().PassThrough(true).Style(st.Position(st.Absolute), st.Top(0), st.Bottom(0), st.Right(6), st.Align(st.Center), st.Gap(2)).Children(func() {
		archived := func() bool { return session.Get().Archived }
		ui.ButtonBase().FocusRing(false).Label(func() string {
			if archived() {
				return "取消归档 " + title()
			}
			return "归档 " + title()
		}).Tooltip(func() string {
			if archived() {
				return "取消归档"
			}
			return "归档会话"
		}).OnClick(func() { s.ArchiveSession(session.Peek(), !archived()) }).Style(
			actionButton, st.Hover(st.Background(kit.Fade(kit.Text, 0.1)), st.TextColor(kit.Text)),
		).Children(func() { kit.Icon("archive", 14) })
		d.deleteButton(title, func() { d.deleteSessions([]desk.Session{session.Peek()}, false) })
	})
}

// deleteButton 第一次点击变为确认，3.5 秒内再次点击才删除；双击的第二下不算确认。
func (d *sidebar) deleteButton(title func() string, run func()) {
	c, confirming := ui.Current(), ui.NewSignal(false)
	var expire func()
	clicks := 1
	cancel := func() { stop(&expire); confirming.Set(false) }
	ui.ButtonBase().FocusRing(false).Label(func() string {
		if confirming.Get() {
			return "确认删除 " + title()
		}
		return "删除 " + title()
	}).Tooltip(func() string {
		if confirming.Get() {
			return "再次点击确认删除，此操作无法撤销"
		}
		return "删除会话"
	}).OnPointer(func(e ui.PointerEvent) { clicks = e.Clicks }).OnFocusLeave(cancel).OnKey(func(e ui.KeyEvent) bool {
		if e.Key == ui.KeyEscape && confirming.Peek() {
			cancel()
			return true
		}
		return false
	}).OnClick(func() {
		if !confirming.Peek() {
			confirming.Set(true)
			stop(&expire)
			expire = c.After(3500*time.Millisecond, cancel)
		} else if clicks < 2 {
			cancel()
			run()
		}
	}).Style(
		actionButton, st.Hover(st.Background(kit.Fade(kit.Text, 0.1)), st.TextColor(kit.DeleteHover)),
		st.When(confirming, st.Opacity(1), st.Padding(0, 6), st.Background(kit.DeleteConfirm), st.TextColor(st.Hex("#ffffff")), st.Hover(st.Background(kit.DeleteConfirm), st.TextColor(st.Hex("#ffffff"))), st.Shadow(st.BoxShadow{Y: 1, Blur: 2, Color: kit.Shadow})),
	).Children(func() {
		kit.Icon("circle-close", 14)
		ui.Show(confirming, func() { ui.Text("删除").Style(st.NoWrap(true)) })
	})
}

func (d *sidebar) sessionMenu(m *kit.Menu, session desk.Session) {
	s, ref := d.s, session.Ref()
	choose := func(on bool, yes, no string) string {
		if on {
			return yes
		}
		return no
	}
	m.Item("edit", "重命名", func() {
		s.dialogs.rename.Set(renameTarget{Kind: "session", Ref: ref, Title: session.Title, Revision: session.MetadataRevision})
	})
	m.Item("copy", "创建会话分支", func() { s.BranchSession(ref) }).Disabled(s.branching[ref] || s.here() == ref && s.state.Peek().Busy)
	m.Item("download", "导出会话包…", func() { s.client.Run(s.fail, "exportSession", ref.ProjectID, ref.SessionID, "biny") }).Disabled(session.Running())
	m.Item("download", "导出为 Claude Code 会话…", func() { s.client.Run(s.fail, "exportSession", ref.ProjectID, ref.SessionID, "claude") }).Disabled(session.Running())
	m.Copy("复制会话 ID", session.ID)
	m.Item("pin", choose(session.Pinned, "取消置顶", "置顶"), func() { d.arm(); s.PinSession(session, !session.Pinned) })
	m.Item("archive", choose(session.Archived, "取消归档", "归档"), func() { s.ArchiveSession(session, !session.Archived) })
	main := s.personalMain.Peek() == ref
	m.Item("message", choose(main, "已是主对话", "设为主对话"), func() { s.SetMainSession(ref) }).Disabled(main)
	m.Item("check", "多选", func() { d.startSelecting(ref) })
	remove := m.Danger("trash", "删除", func() {
		if d.selecting.Peek() && d.selected.PeekHas(ref) {
			d.deleteSessions(ui.Untrack(d.chosen), true)
			return
		}
		d.deleteSessions([]desk.Session{session}, true)
	}).Disabled(session.Running())
	if session.Running() {
		remove.Tooltip("任务运行中，请先停止后再删除")
	}
}

// chrome 停在左上角。搜索和新建平时在侧栏里，侧栏收起后才移到这里。
func (d *sidebar) chrome() {
	l, s := &d.layout, d.s
	ui.Row().DragWindow().Style(st.Position(st.Absolute), st.Top(0), st.Left(0), st.Height(titlebarHeight), st.Align(st.Center), st.Justify(st.End), st.Gap(4), st.Padding(10, 18, 0, 78), st.When(!kit.Mac, st.Justify(st.Start), st.PaddingLeft(14)),
		st.Width(func() float32 { return max(minSidebarWidth, l.visual.Get()) })).Children(func() {
		toggle := func() string {
			if l.visible() {
				return "收起侧栏"
			}
			return "展开侧栏"
		}
		button := func(icon string, label string, run func()) ui.Element {
			return kit.IconButton(icon, 28, 16, label, run).Style(st.Radius(8))
		}
		button("sidebar", "收起侧栏", l.toggle).Label(toggle).Tooltip(toggle).Expanded(l.visible)
		ui.Show(func() bool { return !l.visible() }, func() {
			button("search", "搜索", s.OpenSearch)
			button("compose", "新建任务", s.NewTopLevelTask)
		})
	})
}

func (d *sidebar) resizer() {
	l := &d.layout
	start, from := float32(0), float32(0)
	save := func() { d.s.client.Run(nil, "setSidebarWidth", l.width.Peek()) }
	ui.Box().Group().Role(ui.RoleSeparator).Label("调整侧栏宽度").Focusable().FocusRing(false).OnPointer(func(e ui.PointerEvent) {
		switch e.Kind {
		case ui.PointerPress:
			start, from = e.Window.X, l.width.Peek()
			l.resizing.Set(true)
		case ui.PointerMove:
			if l.resizing.Peek() {
				l.setWidth(from + e.Window.X - start)
			}
		default:
			if l.resizing.Peek() {
				l.resizing.Set(false)
				save()
			}
		}
	}).OnKey(func(e ui.KeyEvent) bool {
		step := map[ui.Key]float32{ui.KeyLeft: -16, ui.KeyRight: 16}[e.Key]
		if step == 0 {
			return false
		}
		l.setWidth(l.width.Peek() + step)
		save()
		return true
	}).Style(st.Position(st.Absolute), st.Top(38), st.Right(0), st.Bottom(0), st.Width(10), st.Cursor(st.CursorResizeColumn)).Children(func() {
		ui.Box().Style(st.Position(st.Absolute), st.Top(0), st.Bottom(10), st.Right(4), st.Width(1), st.GroupHover(st.Background(kit.ResizerHover)), st.GroupFocusWithin(st.Background(kit.ResizerHover)),
			st.When(l.resizing, st.Background(kit.ResizerDragging)), kit.Colors(kit.Quick))
	})
}
