package app

import (
	"regexp"
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

type gitBranch struct {
	Name    string `json:"name"`
	Current bool   `json:"current"`
}

// branches 是标题栏所示项目的本地分支。
type branches struct {
	s       *Store
	list    *ui.Signal[[]gitBranch]
	loading *ui.Signal[bool]
	seq     int
}

func newBranches(s *Store) *branches {
	return &branches{s: s, list: ui.NewSignalFunc[[]gitBranch](nil, slices.Equal), loading: ui.NewSignal(false)}
}

func (b *branches) load(project string) {
	b.seq++
	seq := b.seq
	if project == "" {
		b.list.Set(nil)
		b.loading.Set(false)
		return
	}
	b.loading.Set(true)
	b.s.client.Invoke(func(list []gitBranch, err error) {
		if seq != b.seq {
			return
		}
		b.loading.Set(false)
		b.list.Set(list)
		if err != nil {
			b.s.fail(err)
		}
	}, "listProjectBranches", project)
}

// change 切换或新建分支，成功后刷新项目快照和分支列表。
func (b *branches) change(method, project, branch, message string, done func(error)) {
	b.s.client.Invoke(func(workspace desk.Workspace, err error) {
		if err == nil {
			b.s.mergeWorkspace(workspace)
			b.s.panels.BranchChanged(project)
			b.load(project)
			b.s.tell(message + " " + branch)
		}
		done(err)
	}, method, project, branch)
}

// composerProject 是输入区和标题栏指向的项目：新任务页可以先选别的项目，发送时才切过去。
func (s *Store) composerProject() (desk.Project, bool) {
	id := firstOf(s.draftProject.Get(), s.project.Get())
	if workspace := s.workspace.Get(); workspace.Project.ID == id && id != "" {
		return workspace.Project, true
	}
	for _, project := range s.catalog.projects.Get() {
		if project.ID == id {
			return project, true
		}
	}
	return desk.Project{}, false
}

// chooseProject 改变新任务的目标项目，发送时才切换过去。写好的文字跟着走，那个项目已有草稿时各留各的。
func (s *Store) chooseProject(id string) {
	if id == s.project.Peek() {
		id = ""
	}
	from := s.currentComposer()
	s.setDraftProject(id)
	to := s.currentComposer()
	if from == to {
		return
	}
	if text := from.draft.draft(); text.Value != "" && !ui.Untrack(to.filled) {
		to.draft.reset(text)
		from.draft.reset(draftText{})
		if len(from.files.Peek())+len(from.uploads.Peek()) > 0 {
			s.tell("附件属于原来的项目，没有一起带过去。")
		}
	}
	to.isolated.Set(from.isolated.Peek())
}

// setDraftProject 换新任务的目标项目，工具和技能目录随之更换。
func (s *Store) setDraftProject(id string) {
	before := s.targetProject()
	s.draftProject.Set(id)
	if s.targetProject() != before {
		s.tools.Set(composerCatalog{})
		s.loadTools()
	}
}

// titleBar 位于对话区顶部，承载当前位置与连接状态。
func (s *Store) titleBar() {
	layout := &s.side.layout
	c := ui.Current()
	inline := func() float32 {
		if c.Size().Get().Width <= 720 {
			return 10
		}
		return 18
	}
	// 侧栏收起后，左侧要给红绿灯和三个常驻按钮留出位置；右侧让出浮动工具条，或 Windows 的窗口按钮。
	lead := func() float32 {
		return inline() + max(0, max(sidebarChromeWidth, layout.visual.Get())-layout.flow.Get())
	}
	trail := func() float32 {
		if s.panels.Open() {
			return inline()
		}
		return inline() + max(s.panels.RailInset(), kit.WindowControls())
	}
	ui.Row().DragWindow().Style(st.Position(st.Absolute), st.Top(0), st.Left(0), st.Right(0), st.Height(titlebarHeight), st.Align(st.Center), st.When(func() bool { return s.personal.Get() != nil }, st.Justify(st.Center)), st.PaddingTop(10), st.PaddingLeft(lead), st.PaddingRight(trail)).Children(func() {
		ui.DynamicOn(s.personal.Get, func(p *personalUI) {
			if p != nil {
				p.tabs()
				return
			}
			s.breadcrumb()
		})
		s.connectionStatus()
	})
}

// breadcrumb 是「项目 / 会话」。点项目在侧栏里找到当前会话，首页的项目在输入框上方选择，这里留空。
func (s *Store) breadcrumb() {
	project := ui.NewMemo(func() desk.Project { project, _ := s.composerProject(); return project })
	title := func() string {
		if s.session.Get() == "" {
			return "新任务"
		}
		if s.viewingProjectMain() {
			return ""
		}
		return s.title()
	}
	ui.Show(func() bool { return project.Get().ID != "" && !s.hero() }, func() {
		ui.Row().Role(ui.RoleGroup).Label("当前位置").Style(st.MinWidth(0), st.MaxWidth(st.Fill), st.Align(st.Center), st.Gap(2), kit.Font(kit.SizeBody)).Children(func() {
			inWork := func() bool { return s.work.ofSession(s.session.Get()) != nil }
			ui.ButtonBase().Label(func() string {
				if inWork() {
					return "回到项目对话 " + project.Get().Name
				}
				return "在项目中显示 " + project.Get().Name
			}).Tooltip(func() string {
				if inWork() {
					return "回到项目对话"
				}
				if project.Get().Missing {
					return "在项目中显示（路径不可用：" + project.Get().Path + "）"
				}
				return "在项目中显示"
			}).FocusRing(false).OnClick(func() {
				if ui.Untrack(inWork) {
					s.OpenProjectMain(project.Peek().ID, false)
					return
				}
				s.side.reveal(desk.SessionRef{ProjectID: project.Peek().ID, SessionID: s.session.Peek()})
			}).Style(
				st.Height(24), st.MaxWidth(200), st.NoShrink(true), st.Align(st.Center), st.Padding(0, 6), st.Radius(7), st.TextColor(kit.Secondary),
				st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.97)), kit.Interactive(kit.Quick), kit.FocusRing,
			).Children(func() {
				ui.Text(func() string { return project.Get().Name }).Style(st.SingleLine(true), st.MinWidth(0), st.When(func() bool { return project.Get().Missing }, st.TextColor(kit.Red)))
			})
			ui.Show(func() bool { return title() != "" }, func() {
				ui.Text("/").AccessHidden(true).Style(st.NoShrink(true), st.TextColor(kit.Tertiary), st.Opacity(0.6))
				s.markTitle(ui.Text(title).Style(st.SingleLine(true), st.MinWidth(0), st.Padding(0, 6), st.FontWeight(st.Medium)))
			})
		})
	})
}

var contextTrigger = st.Of(
	st.Direction(st.Horizontal), st.Height(24), st.MaxWidth(260), st.MinWidth(0), st.Align(st.Center), st.Gap(5), st.Padding(0, 6), st.Radius(7), kit.Font(kit.SizeSmall), st.TextColor(kit.Tertiary),
	st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.97)), kit.Interactive(kit.Quick), kit.FocusRing,
)

var stripFill = kit.Mix(kit.Soft, kit.Surface, 0.6)

// contextStrip 在输入框上方说明下一条消息在哪里执行：新任务可以选项目、分支和是否使用独立工作树，
// 已有会话显示分支的 PR、CI 和未提交改动，并给出交付入口。
func (s *Store) contextStrip() {
	target := ui.NewMemo(func() desk.Project { project, _ := s.composerProject(); return project })
	drafting := func() bool { return s.session.Get() == "" }
	onBranch := func() bool { return target.Get().Branch != "" }
	isolated := func() bool { return s.composer(s.composerKey()).isolated.Get() }
	d := s.delivery
	ui.Watch(func() string { return target.Get().ID }, func(id, _ string) { s.branches.load(id) })
	d.mount()
	d.dialog()
	ui.Show(func() bool {
		return s.personal.Get() == nil && target.Get().ID != "" && (drafting() || onBranch() || s.inWorktree() || s.viewingProjectMain())
	}, func() {
		ui.Row().Role(ui.RoleGroup).Label("执行位置").Style(
			// 只用浅底色区分，不画边框：紧挨着输入框再描一圈会显得重。左边距让图标和输入框里的文字对齐。
			st.Width(st.Fill), st.MinWidth(0), st.Height(34), st.NoShrink(true), st.Align(st.Center), st.Gap(2), st.Padding(0, 6, 0, 9),
			st.Radius(12), st.Background(stripFill),
		).Children(func() {
			ui.Show(s.viewingProjectMain, s.work.recipient)
			ui.Show(drafting, func() { s.projectTrigger(target) }, d.pullChips)
			ui.Show(func() bool { return onBranch() && !s.inWorktree() }, func() { s.branchTrigger(target) })
			ui.Show(func() bool { return drafting() && (onBranch() || isolated()) }, func() { s.placeTrigger(target, isolated) })
			ui.Show(s.inWorktree, s.runtime.worktreeLabel)
			ui.Show(func() bool { return !drafting() }, func() {
				ui.Box().Style(st.Grow(1), st.MinWidth(4))
				d.autoChip()
				d.changeCount()
				d.actionButton()
			})
		})
	})
}

// placeTrigger 选择新任务直接修改项目目录，还是在独立工作树里修改。
func (s *Store) placeTrigger(target *ui.Memo[desk.Project], isolated func() bool) {
	open := ui.NewSignal(false)
	label := func() string {
		if isolated() {
			return "独立工作树"
		}
		return "当前目录"
	}
	trigger := ui.ButtonBase().Label(func() string { return "修改位置：" + label() }).Tooltip("选择在哪里修改文件").FocusRing(false).Style(contextTrigger, st.NoShrink(true), litWhen(open)).Children(func() {
		kit.IconOf(func() string {
			if isolated() {
				return "folder-git"
			}
			return "folder-open"
		}, 12)
		ui.Text(label).Style(st.NoWrap(true))
		kit.Chevron180(open.Get, 10)
	})
	kit.DropMenu(trigger, open, kit.MenuOption{Label: "修改位置菜单", Width: 260, Place: above}, func(m *kit.Menu) {
		c, project := s.currentComposer(), target.Peek()
		m.Heading("在哪里修改文件")
		m.Choice("当前目录", !c.isolated.Peek(), func() { c.setIsolated(false) }).Tooltip(project.Path)
		m.Choice("独立工作树", c.isolated.Peek(), func() { c.setIsolated(true) }).Tooltip("发送时从当前分支的最新提交创建，和项目目录互不影响")
		if project.Dirty {
			m.Heading("未提交的更改不会带进独立工作树")
		}
	})
}

func litWhen(open *ui.Signal[bool]) st.Attr {
	return st.When(open, st.TextColor(kit.Text), st.Background(kit.Hover))
}

func (s *Store) projectTrigger(target *ui.Memo[desk.Project]) {
	open := ui.NewSignal(false)
	name := func() string {
		if project := target.Get(); project.Missing {
			return project.Name + "（路径不可用）"
		}
		return target.Get().Name
	}
	trigger := ui.ButtonBase().Label(name).Tooltip(func() string {
		if project := target.Get(); project.Missing {
			return "选择项目（当前路径不可用：" + project.Path + "）"
		}
		return "选择项目"
	}).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(contextTrigger, litWhen(open)).Children(func() {
		kit.Icon("folder", 12)
		ui.Text(name).Style(st.SingleLine(true), st.MinWidth(0))
		kit.Chevron180(open.Get, 10)
	})
	kit.Popover(trigger, open, "选择项目", 300, above, func(ui.Element) { s.projectPicker(target.Peek().ID, func() { open.Set(false) }) })
}

func (s *Store) branchTrigger(target *ui.Memo[desk.Project]) {
	open := ui.NewSignal(false)
	dirty := func() bool { return target.Get().Dirty }
	running := func() bool { return s.session.Get() != "" && s.state.Get().Busy }
	trigger := ui.ButtonBase().Label(func() string {
		if dirty() {
			return "分支 " + target.Get().Branch + "，有未提交更改"
		}
		return "分支 " + target.Get().Branch
	}).Disabled(running).Tooltip(func() string {
		if running() {
			return "Biny 正在运行，结束后才能切换分支"
		}
		if dirty() {
			return "选择分支（有未提交更改）"
		}
		return "选择分支"
	}).FocusRing(false).OnClick(func() {
		open.Set(!open.Peek())
		if open.Peek() {
			s.branches.load(target.Peek().ID)
		}
	}).Style(contextTrigger, litWhen(open)).Children(func() {
		kit.Icon("branch", 12)
		ui.Text(func() string { return target.Get().Branch }).Style(st.SingleLine(true), st.MinWidth(0))
		// 已有会话在右侧显示改动行数，不重复提示。
		ui.Show(func() bool { return dirty() && s.session.Get() == "" }, func() { ui.Box().Style(st.Size(5), st.Radius(2.5), st.NoShrink(true), st.Background(kit.Amber)) })
		kit.Chevron180(open.Get, 10)
	})
	kit.Popover(trigger, open, "选择 Git 分支", 300, above, func(ui.Element) { s.branchPicker(target.Peek(), func() { open.Set(false) }) })
}

var homePath = regexp.MustCompile(`^(?:/Users/[^/]+|/home/[^/]+)(/|$)`)

func homeRelative(path string) string { return homePath.ReplaceAllString(path, "~$1") }

func (s *Store) projectPicker(current string, dismiss func()) {
	query, list := ui.NewSignal(""), &kit.PickList{}
	matches := func() []desk.Project {
		text := strings.ToLower(strings.TrimSpace(query.Get()))
		return slices.DeleteFunc(slices.Clone(s.catalog.projects.Get()), func(p desk.Project) bool {
			return !strings.Contains(strings.ToLower(p.Name+" "+p.Path), text)
		})
	}
	choose := func(project desk.Project) {
		dismiss()
		s.chooseProject(project.ID)
	}
	list.Search(query, "搜索项目", func() {
		projects := ui.Untrack(matches)
		if first := slices.IndexFunc(projects, func(p desk.Project) bool { return !p.Missing }); first >= 0 {
			choose(projects[first])
		}
	})
	list.Options("项目", 320, func() {
		projects := matches()
		for _, project := range projects {
			selected := project.ID == current
			icon, detail, weight, tone := "folder", homeRelative(project.Path), st.Regular, kit.Tertiary
			if selected {
				icon, weight, tone = "folder-open", st.Medium, kit.Secondary
			}
			if project.Missing {
				detail = "路径不可用"
			}
			list.Option(project.Name+"，"+detail, 40, func() { choose(project) }, func() {
				kit.Icon(icon, 16).Style(st.TextColor(tone))
				ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
					ui.Text(project.Name).Style(st.SingleLine(true), st.FontWeight(weight))
					ui.Text(detail).Style(st.SingleLine(true), st.TextColor(kit.Tertiary), kit.Font(11))
				})
				if selected {
					kit.Icon("check", 14).Style(st.TextColor(kit.Accent))
				}
			}).AccessSelected(selected).Tooltip(project.Path).Disabled(project.Missing)
		}
		if len(projects) == 0 {
			kit.PickEmpty("没有匹配的项目")
		}
	})
	kit.PickFooter(func() {
		list.Option("新建项目…", 32, func() { dismiss(); s.dialogs.showNewProject() }, func() {
			kit.Icon("add", 14).Style(st.TextColor(kit.Tertiary))
			ui.Text("新建项目…")
		}).Style(st.TextColor(kit.Secondary))
	})
}

func (s *Store) branchPicker(project desk.Project, dismiss func()) {
	query, failure, busy, list := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal(false), &kit.PickList{}
	name := func() string { return strings.TrimSpace(query.Get()) }
	matches := func() []gitBranch {
		text := strings.ToLower(name())
		return slices.DeleteFunc(slices.Clone(s.branches.list.Get()), func(b gitBranch) bool { return !strings.Contains(strings.ToLower(b.Name), text) })
	}
	creatable := func() bool {
		return name() != "" && !s.branches.loading.Get() && !slices.ContainsFunc(s.branches.list.Get(), func(b gitBranch) bool { return b.Name == name() })
	}
	choose := func(branch string) {
		dismiss()
		s.branches.change("switchProjectBranch", project.ID, branch, "已切换到分支", func(err error) {
			if err != nil {
				s.fail(err)
			}
		})
	}
	create := func() {
		if busy.Peek() || !ui.Untrack(creatable) {
			return
		}
		busy.Set(true)
		failure.Set("")
		s.branches.change("createProjectBranch", project.ID, ui.Untrack(name), "已创建并检出分支", func(err error) {
			busy.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			dismiss()
		})
	}
	ui.Watch(query.Get, func(_, _ string) { failure.Set("") })
	list.Search(query, "搜索或新建分支", func() {
		found := ui.Untrack(matches)
		exact := slices.IndexFunc(found, func(b gitBranch) bool { return b.Name == ui.Untrack(name) })
		switch {
		case exact >= 0:
			choose(found[exact].Name)
		case len(found) > 0:
			choose(found[0].Name)
		default:
			create()
		}
	}).Disabled(busy)
	list.Options("本地分支", 320, func() {
		if s.branches.loading.Get() && len(s.branches.list.Get()) == 0 {
			kit.PickEmpty("正在读取本地分支…")
			return
		}
		found := matches()
		for _, branch := range found {
			selected := branch.Name == project.Branch
			weight, tone := st.Regular, kit.Tertiary
			if selected {
				weight, tone = st.Medium, kit.Secondary
			}
			list.Option(branch.Name, 32, func() { choose(branch.Name) }, func() {
				kit.Icon("branch", 14).Style(st.TextColor(tone))
				ui.Text(branch.Name).Style(kit.Grow, st.SingleLine(true), st.FontWeight(weight))
				if selected {
					kit.Icon("check", 14).Style(st.TextColor(kit.Accent))
				}
			}).AccessSelected(selected).Tooltip(branch.Name)
		}
		if len(found) == 0 && !creatable() {
			kit.PickEmpty("没有本地分支")
		}
	})
	ui.Show(func() bool { return failure.Get() != "" }, func() { kit.PickEmpty(failure.Get).Role(ui.RoleAlert) })
	// 有未提交更改时后台会拒绝切换，先说明原因并给出处理入口。提交面板只跟随当前项目。
	if project.Dirty {
		kit.PickFooter(func() {
			ui.Text("有未提交更改，提交或清理后才能切换").Style(st.Width(st.Fill), st.Padding(4, 8), kit.Font(12), st.TextColor(kit.Amber))
			if project.ID == s.project.Peek() {
				list.Option("查看更改", 32, func() { dismiss(); s.panels.Show(panels.Commit) }, func() {
					kit.Icon("commit", 14).Style(st.TextColor(kit.Tertiary))
					ui.Text("查看更改")
				}).Style(st.TextColor(kit.Secondary))
			}
		})
	}
	ui.Show(creatable, func() {
		kit.PickFooter(func() {
			list.Option("创建并检出分支", 32, create, func() {
				kit.Icon("add", 14).Style(st.TextColor(kit.Tertiary))
				ui.Text(func() string { return "创建并检出「" + name() + "」" }).Style(st.SingleLine(true), st.MinWidth(0))
			}).Style(st.TextColor(kit.Secondary)).Busy(busy).Disabled(busy)
		})
	})
}

// connectionStatus 只在后台没有就绪时出现。
func (s *Store) connectionStatus() {
	text := ""
	ui.Show(func() bool { return s.connecting.Get() != "" }, func() {
		ui.Row().Role(ui.RoleStatus).Style(st.Position(st.Absolute), st.Top(10), st.Right(func() float32 { return max(60, kit.WindowControls()+12) }), st.Height(titlebarHeight-10), st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary), kit.FadeRise(kit.Base, -4)).Children(func() {
			kit.Orb(kit.OrbConnecting, 14)
			kit.Shimmer(func() string {
				// 退场动画期间保留原文。
				if now := s.connecting.Get(); now != "" {
					text = now
				}
				return text
			}, kit.Font(12), st.NoWrap(true))
		})
	})
}
