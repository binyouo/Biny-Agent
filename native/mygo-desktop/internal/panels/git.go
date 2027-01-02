package panels

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type gitFile struct {
	Path   string `json:"path"`
	Status string `json:"status"`
}

type gitStatus struct {
	Branch   string    `json:"branch"`
	Revision string    `json:"revision"`
	Files    []gitFile `json:"files"`
}

type gitBranch struct {
	Name    string `json:"name"`
	Current bool   `json:"current"`
}

type commit struct {
	p               *Panels
	at              checkout
	status          *ui.Signal[*gitStatus]
	branches        *ui.Signal[[]gitBranch]
	selected        *ui.Set[string]
	selectablePaths []string
	message         *ui.Signal[string]
	loading         *ui.Signal[bool]
	busy            *ui.Signal[bool]
	failure         *ui.Signal[string]
	notice          *ui.Signal[string]
	notRepo         *ui.Signal[bool]
	menu            *ui.Signal[bool]
	seq             int
}

func newCommit(p *Panels, at checkout) *commit {
	return &commit{
		p: p, at: at,
		status: ui.NewSignal[*gitStatus](nil), branches: ui.NewSignalFunc[[]gitBranch](nil, slices.Equal),
		selected: ui.NewSet[string](), message: ui.NewSignal(""),
		loading: ui.NewSignal(false), busy: ui.NewSignal(false), failure: ui.NewSignal(""), notice: ui.NewSignal(""),
		notRepo: ui.NewSignal(false), menu: ui.NewSignal(false),
	}
}

// current 表示面板正针对这份目录。切走后结果照常写进自己的状态，回来时直接可用。
func (c *commit) current() bool { return c.p.scope.Peek().commit == c }

// BranchChanged 让已打开过的提交面板丢弃切换分支前的查询结果。
// 面板自己发起的切换由完成回调刷新。
func (p *Panels) BranchChanged(project string) {
	c := p.scope.Peek().commit
	if c.at == (checkout{project: project}) && !c.busy.Peek() && (c.loading.Peek() || c.status.Peek() != nil || c.notRepo.Peek()) {
		c.load()
	}
}

func (c *commit) load() {
	c.seq++
	seq := c.seq
	c.loading.Set(true)
	c.failure.Set("")
	c.p.shell.Client.Invoke(func(status gitStatus, err error) {
		if seq != c.seq {
			return
		}
		c.loading.Set(false)
		if err != nil {
			if strings.Contains(err.Error(), "当前项目不是 Git 仓库") {
				c.status.Set(nil)
				c.branches.Set(nil)
				c.notRepo.Set(true)
				c.selected.Clear()
				c.selectablePaths = nil
				c.publishStatus("", 0)
				return
			}
			c.failure.Set(err.Error())
			return
		}
		c.adopt(status)
		c.loadBranches(seq)
	}, "projectGitStatus", c.at.args()...)
}

func (c *commit) loadBranches(seq int) {
	// 工作树固定在自己的分支上，不提供切换。
	if c.at.session != "" {
		return
	}
	c.p.shell.Client.Invoke(func(branches []gitBranch, err error) {
		if seq == c.seq && err == nil {
			c.branches.Set(branches)
		}
	}, "listProjectBranches", c.at.project)
}

// reload 在操作失败后重读状态：钩子可能改了文件，推送也可能已经成功一半。失败原因一直留到下次操作。
func (c *commit) reload(cause error) {
	c.load()
	c.failure.Set(cause.Error())
}

func (c *commit) publishStatus(branch string, count int) {
	if c.current() {
		c.p.gitCount.Set(count)
	}
	if c.p.GitStatusChanged != nil && c.at.session == "" {
		c.p.GitStatusChanged(c.at.project, branch, count > 0)
	}
}

func (c *commit) adopt(status gitStatus) {
	if previous := c.status.Peek(); previous != nil && previous.Branch != status.Branch {
		c.selected.Clear()
	}
	c.status.Set(&status)
	c.notRepo.Set(false)
	c.publishStatus(status.Branch, len(status.Files))
	c.selectablePaths = nil
	kept := map[string]bool{}
	for _, file := range status.Files {
		if gitSelectable(file) {
			c.selectablePaths = append(c.selectablePaths, file.Path)
			kept[file.Path] = true
		}
	}
	for _, path := range c.selected.PeekKeys() {
		if !kept[path] {
			c.selected.Delete(path)
		}
	}
}

func (c *commit) initialize() {
	if c.busy.Peek() || c.loading.Peek() {
		return
	}
	c.busy.Set(true)
	c.failure.Set("")
	c.notice.Set("")
	c.seq++
	seq := c.seq
	c.p.shell.Client.Invoke(func(status gitStatus, err error) {
		c.busy.Set(false)
		if seq != c.seq {
			return
		}
		if err != nil {
			c.failure.Set(err.Error())
			return
		}
		c.adopt(status)
		c.loadBranches(seq)
	}, "initializeProjectGit", c.at.project)
}

func gitSelectable(file gitFile) bool {
	return !strings.Contains(file.Status, "U") && !strings.Contains(file.Status, "AA") && !strings.Contains(file.Status, "DD")
}

func (c *commit) allSelected() bool {
	count := c.selected.Len()
	return count > 0 && count == len(c.selectablePaths)
}

func (c *commit) toggleAll() {
	if c.allSelected() {
		c.selected.Clear()
		return
	}
	c.selected.Replace(c.selectablePaths...)
}

func (c *commit) refresh() {
	if c.busy.Peek() || c.loading.Peek() {
		return
	}
	c.load()
}

// run 执行提交、拉取、推送、切换或新建分支，成功后用返回的状态刷新面板。
func (c *commit) run(action, branch string) {
	if c.busy.Peek() || c.loading.Peek() {
		return
	}
	status := c.status.Peek()
	if status == nil || !c.current() {
		return
	}
	if create := action == "create-branch"; create || action == "branch" {
		c.menu.Set(false)
		if branch == "" || branch == status.Branch {
			return
		}
		c.busy.Set(true)
		c.failure.Set("")
		c.notice.Set("")
		method, message := "switchProjectBranch", "已切换到分支 "
		if create {
			method, message = "createProjectBranch", "已创建并检出分支 "
		}
		done := func(err error) {
			c.busy.Set(false)
			if err != nil {
				c.reload(err)
				return
			}
			c.notice.Set(message + branch)
			c.load()
		}
		if c.p.SwitchBranch != nil {
			c.p.SwitchBranch(c.at.project, branch, create, done)
			return
		}
		c.p.shell.Client.Invoke(func(_ json.RawMessage, err error) {
			done(err)
		}, method, c.at.project, branch)
		return
	}
	message := strings.TrimSpace(c.message.Peek())
	paths := c.selected.PeekKeys()
	slices.Sort(paths)
	if action == "commit" && (message == "" || len(paths) == 0) {
		return
	}
	c.busy.Set(true)
	c.failure.Set("")
	c.notice.Set("")
	adopt := func(next gitStatus, err error) {
		c.busy.Set(false)
		if err != nil {
			c.reload(err)
			return
		}
		c.adopt(next)
		var msg string
		switch action {
		case "commit":
			c.selected.Clear()
			if strings.TrimSpace(c.message.Peek()) == message {
				c.message.Set("")
			}
			msg = "所选文件已提交"
		case "pull":
			msg = "已完成快进拉取"
		case "push":
			msg = "已推送"
		}
		if msg != "" {
			c.notice.Set(msg)
			time.AfterFunc(4*time.Second, func() {
				c.p.shell.Client.Post(func() {
					if c.notice.Peek() == msg {
						c.notice.Set("")
					}
				})
			})
		}
	}
	switch action {
	case "commit":
		c.p.shell.Client.Invoke(adopt, "commitProjectFiles", c.at.args(map[string]any{
			"message": message, "paths": paths, "revision": status.Revision,
		})...)
	case "pull", "push":
		c.p.shell.Client.Invoke(adopt, "projectGitRemote", c.at.args(action)...)
	}
}

func (c *commit) view() {
	ui.Dynamic(func() {
		if c.notRepo.Get() {
			emptyState("branch", "不是 Git 仓库", "初始化后即可在此查看变更、提交和同步分支。", func() {
				boxButton("branch", "初始化仓库", 12, st.Pad(6, 14), c.initialize)
			})
			ui.Show(func() bool { return c.failure.Get() != "" }, func() { errorBox(c.failure.Get, "", nil) })
			return
		}
		c.toolbar()
		c.form()
		ui.Show(func() bool { return c.failure.Get() != "" }, func() { errorBox(c.failure.Get, "", nil) })
		ui.Show(func() bool { return c.notice.Get() != "" }, func() {
			ui.Text(c.notice).Role(ui.RoleStatus).Style(text12, st.Padding(6, 12), st.TextColor(kit.Secondary))
		})
		status := c.status.Get()
		if status == nil {
			if c.loading.Get() {
				progress("正在读取 Git 状态…")
			} else {
				emptyState("branch", "读取 Git 状态", "查看当前分支的未提交变更。", func() {
					textButton("refresh", "重新读取", 30, c.refresh)
				})
			}
			return
		}
		c.list(status)
	})
}

func (c *commit) toolbar() {
	branch := func() string {
		if status := c.status.Get(); status != nil && status.Branch != "" {
			return status.Branch
		}
		return "读取分支…"
	}
	busy := func() bool { return c.busy.Get() || c.loading.Get() || c.status.Get() == nil }
	tooltip := "选择 Git 分支"
	if c.at.session != "" {
		tooltip = "这个会话的独立工作树固定在这个分支"
	}
	toolbar(func() {
		trigger := ui.ButtonBase().Label(func() string { return "当前分支 " + branch() }).Tooltip(tooltip).Disabled(func() bool { return busy() || c.at.session != "" }).FocusRing(false).OnClick(func() {
			c.menu.Set(!c.menu.Peek())
		}).Style(
			st.Direction(st.Horizontal), st.Height(24), st.MaxWidth(190), st.NoShrink(true), st.Align(st.Center), st.Gap(5), st.Padding(0, 7), st.Radius(8),
			st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Colors(kit.Quick),
		).Children(func() {
			kit.Icon("branch", 13)
			ui.Text(branch).Style(st.SingleLine(true), st.MinWidth(0))
		})
		kit.Popover(trigger, c.menu, "选择 Git 分支", 280, ui.Placement{}, func(ui.Element) { c.branchPicker() })
		ui.Spacer()
		toolButton("refresh", 26, 15, "刷新 Git 状态", c.refresh).Disabled(busy)
		toolButton("arrow-down", 26, 15, "拉取（仅快进）", func() { c.run("pull", "") }).Disabled(busy)
		toolButton("arrow-up", 26, 15, "推送", func() { c.run("push", "") }).Disabled(busy)
	})
}

// branchPicker 切换本地分支，搜索的名称不存在时可以直接新建。
func (c *commit) branchPicker() {
	query, list := ui.NewSignal(""), &kit.PickList{}
	name := func() string { return strings.TrimSpace(query.Get()) }
	matches := func() []gitBranch {
		text := strings.ToLower(name())
		return slices.DeleteFunc(slices.Clone(c.branches.Get()), func(b gitBranch) bool { return !strings.Contains(strings.ToLower(b.Name), text) })
	}
	creatable := func() bool {
		return name() != "" && !slices.ContainsFunc(c.branches.Get(), func(b gitBranch) bool { return b.Name == name() })
	}
	create := func() { c.run("create-branch", ui.Untrack(name)) }
	list.Search(query, "搜索或新建分支", func() {
		found, text := ui.Untrack(matches), ui.Untrack(name)
		switch {
		case slices.ContainsFunc(found, func(b gitBranch) bool { return b.Name == text }):
			c.run("branch", text)
		case len(found) > 0:
			c.run("branch", found[0].Name)
		case text != "":
			create()
		}
	})
	list.Options("本地分支", 280, func() {
		found := matches()
		for _, item := range found {
			selected := item.Name == c.branchName()
			list.Option(item.Name, 32, func() { c.run("branch", item.Name) }, func() {
				kit.Icon("branch", 14).Style(st.TextColor(kit.Tertiary))
				ui.Text(item.Name).Style(kit.Grow, st.SingleLine(true))
				if selected {
					kit.Icon("check", 14).Style(st.TextColor(kit.Accent))
				}
			}).AccessSelected(selected)
		}
		if len(found) == 0 && !creatable() {
			kit.PickEmpty("没有本地分支")
		}
	})
	ui.Show(creatable, func() {
		kit.PickFooter(func() {
			list.Option("创建并检出分支", 32, create, func() {
				kit.Icon("add", 14).Style(st.TextColor(kit.Tertiary))
				ui.Text(func() string { return "创建并检出「" + name() + "」" }).Style(st.SingleLine(true), st.MinWidth(0))
			}).Style(st.TextColor(kit.Secondary))
		})
	})
}

func (c *commit) branchName() string {
	if status := c.status.Peek(); status != nil {
		return status.Branch
	}
	return ""
}

func (c *commit) form() {
	ui.Column().Style(st.Width(st.Fill), st.Padding(10, 10, 6, 10), st.Gap(8)).Children(func() {
		ui.TextAreaBase(c.message).Lines(2, 6).Placeholder("提交说明…").OnSubmit(func() { c.run("commit", "") }).Label("提交说明").FocusRing(false).Style(
			st.Width(st.Fill), st.Padding(8, 10), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Surface), st.TextColor(kit.Text),
			text12, st.LineHeight(1.5), st.PlaceholderColor(kit.Tertiary), st.Focused(st.Shadow(st.BoxShadow{Inset: true, Spread: 1, Color: kit.FieldFocusRing})),
		)
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8)).Children(func() {
			ui.Text("提交勾选文件的当前完整内容，其他暂存文件保留。").Style(text11, st.TextColor(kit.Tertiary), kit.Grow, st.SingleLine(true))
			ui.ButtonBase().Label(func() string {
				if count := c.selected.Len(); count > 0 {
					return fmt.Sprintf("提交 %d 个文件", count)
				}
				return "提交"
			}).FocusRing(false).OnClick(func() { c.run("commit", "") }).Style(
				st.Direction(st.Horizontal), st.NoShrink(true), st.Height(30), st.Padding(0, 14), st.Radius(8), st.Align(st.Center), st.Justify(st.Center), text12,
				st.FontWeight(st.Medium), kit.PrimaryFill, st.Pressed(st.Scale(0.97)),
				st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Interactive(kit.Quick),
			).Disabled(func() bool {
				return c.busy.Get() || c.loading.Get() || strings.TrimSpace(c.message.Get()) == "" || c.selected.Len() == 0
			}).Children(func() {
				ui.Show(c.busy, func() { miniSpinner() })
				ui.Text(func() string {
					if count := c.selected.Len(); count > 0 {
						return fmt.Sprintf("提交 %d 个文件", count)
					}
					return "提交"
				})
			})
		})
	})
}

func (c *commit) list(status *gitStatus) {
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8), st.Padding(8, 12, 4, 12), text12, st.TextColor(kit.Secondary)).Children(func() {
		ui.Text(fmt.Sprintf("变更（%d）", len(status.Files)))
		ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
			kit.CheckBox(c.allSelected, "选择所有变更", c.toggleAll).Disabled(func() bool { return c.busy.Get() || c.loading.Get() || len(c.selectablePaths) == 0 })
			ui.Text("全选").Style(text12)
		})
	})
	if len(status.Files) == 0 {
		emptyState("check", "工作区没有未提交变更", "", nil)
		return
	}
	scroll(func() {
		for _, file := range status.Files {
			file := file
			selectable := gitSelectable(file)
			ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(5, 12), text12).Children(func() {
				ui.Show(func() bool { return selectable }, func() {
					kit.CheckBox(func() bool { return c.selected.Has(file.Path) }, "选择 "+file.Path, func() { c.selected.Toggle(file.Path) }).Disabled(func() bool { return c.busy.Get() || c.loading.Get() })
				}, func() {
					ui.Box().Style(st.Size(14), st.NoShrink(true))
				})
				ui.Text(file.Status).Style(mono, st.Width(30), st.NoShrink(true), st.TextColor(kit.Tertiary), st.SingleLine(true))
				ui.ButtonBase().Label(file.Path).Tooltip(file.Path).FocusRing(false).OnClick(func() { c.p.PreviewFile(file.Path) }).Style(
					kit.Grow, st.Height(26), st.Align(st.Center), st.Padding(0, 4), st.Radius(6), st.TextColor(kit.Text), st.Hover(st.Background(kit.Hover)), kit.FocusRing, kit.Colors(kit.Quick),
				).Children(func() {
					ui.Text(file.Path).TruncateStart().Style(st.SingleLine(true), st.Width(st.Fill))
				})
			})
		}
	})
}
