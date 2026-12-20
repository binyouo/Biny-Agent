package app

import (
	"regexp"
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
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

// chooseProject 在新任务页只改目标项目，在会话里则切换过去。
func (s *Store) chooseProject(id string) {
	if s.session.Peek() != "" {
		s.SelectProject(id)
		return
	}
	if id == s.project.Peek() {
		id = ""
	}
	s.draftProject.Set(id)
}

// titleBar 盖在对话上方，内容滚到它下面时逐渐虚化。
func (s *Store) titleBar() {
	layout := &s.side.layout
	c := ui.Current()
	inline := func() float32 {
		if c.Size().Get().Width <= 720 {
			return 10
		}
		return 18
	}
	// 侧栏收起后，左侧要给红绿灯和三个常驻按钮留出位置；右侧与对话列同样让出浮动工具条宽度，保持视觉居中对齐。
	lead := func() float32 {
		return inline() + max(0, max(sidebarChromeWidth, layout.visual.Get())-layout.flow.Get())
	}
	trail := func() float32 {
		return inline() + s.panels.RailInset()
	}
	ui.Row().DragWindow().Style(st.Position(st.Absolute), st.Top(0), st.Left(0), st.Right(0), st.Height(titlebarHeight), st.Align(st.Center), st.Justify(st.Center), st.PaddingTop(10), st.PaddingLeft(lead), st.PaddingRight(trail)).Children(func() {
		ui.DynamicOn(s.personal.Get, func(p *personalUI) {
			if p != nil {
				p.tabs()
				return
			}
			ui.Column().Style(st.MinWidth(0), st.MaxWidth(560), st.Align(st.Center), st.Gap(1)).Children(func() {
				ui.Show(func() bool { return layout.collapsed.Get() && s.title() != "" }, func() {
					ui.Text(s.title).Style(st.SingleLine(true), st.MaxWidth(st.Fill), kit.Font(kit.SizeBody), st.FontWeight(st.Medium), st.LineHeight(1.38))
				})
				s.contextBar()
			})
		})
		s.connectionStatus()
	})
}

var contextTrigger = st.Of(
	st.Direction(st.Horizontal), st.Height(24), st.MaxWidth(220), st.Align(st.Center), st.Gap(4), st.Padding(0, 6), st.Radius(7), kit.Font(kit.SizeSmall), st.TextColor(kit.Secondary),
	st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.97)), kit.Interactive(kit.Quick), kit.FocusRing,
)

func (s *Store) contextBar() {
	dot := func() {
		ui.Text("·").AccessHidden(true).Style(kit.Font(12), st.TextColor(kit.Tertiary), st.Opacity(0.6))
	}
	target := ui.NewMemo(func() desk.Project { project, _ := s.composerProject(); return project })
	ui.Watch(func() string { return target.Get().ID }, func(id, _ string) { s.branches.load(id) })
	ui.Show(func() bool { return target.Get().ID != "" }, func() {
		ui.Row().Style(st.Align(st.Center), st.MinWidth(0), st.MaxWidth(st.Fill)).Children(func() {
			open := ui.NewSignal(false)
			lit := func(open *ui.Signal[bool]) st.Attr {
				return st.When(open, st.TextColor(kit.Text), st.Background(kit.Hover))
			}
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
			}).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(contextTrigger, lit(open)).Children(func() {
				kit.Icon("folder", 12).Style(st.Opacity(0.8))
				ui.Text(name).Style(st.SingleLine(true), st.MinWidth(0))
			})
			kit.Popover(trigger, open, "选择项目", 300, ui.Placement{}, func(ui.Element) { s.projectPicker(target.Peek().ID, func() { open.Set(false) }) })
			ui.Show(func() bool { return target.Get().Branch != "" }, func() {
				dot()
				choosing := ui.NewSignal(false)
				branch := ui.ButtonBase().Label(func() string { return target.Get().Branch }).Tooltip("选择分支").FocusRing(false).OnClick(func() {
					choosing.Set(!choosing.Peek())
					s.branches.load(target.Peek().ID)
				}).Style(contextTrigger, lit(choosing)).Children(func() {
					kit.Icon("branch", 12).Style(st.Opacity(0.8))
					ui.Text(func() string { return target.Get().Branch }).Style(st.SingleLine(true), st.MinWidth(0))
					ui.Show(func() bool { return target.Get().Dirty }, func() {
						ui.Text("*").Label("有未提交更改").Style(st.MarginLeft(-2), st.TextColor(kit.Tertiary))
					})
				})
				kit.Popover(branch, choosing, "选择 Git 分支", 300, ui.Placement{}, func(ui.Element) { s.branchPicker(target.Peek(), func() { choosing.Set(false) }) })
			})
		})
	})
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
	ui.Show(func() bool { return s.phase.Get() == bridge.Restarting }, func() {
		ui.Row().Role(ui.RoleStatus).Style(st.Position(st.Absolute), st.Top(10), st.Right(60), st.Height(titlebarHeight-10), st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary), kit.FadeRise(kit.Base, -4)).Children(func() {
			kit.Orb(kit.OrbConnecting, 14)
			kit.Shimmer(func() string { return "连接中断，正在重新连接…" }, kit.Font(12), st.NoWrap(true))
		})
	})
}
