package app

import (
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// renameTarget 是正在改名的项目或会话。
type renameTarget struct {
	Kind, Title, Revision string
	Ref                   desk.SessionRef
}

// dialogs 是主窗口里项目和会话的弹窗。
type dialogs struct {
	sources, date       *ui.Signal[reference]
	rename              *ui.Signal[renameTarget]
	preferences         *ui.Signal[projectTarget]
	newProject, project *ui.Signal[bool]
	// createProject 是顶部「项目」打开的新建窗口；newProject 只是新建一个空目录。
	createProject *ui.Signal[bool]
}

func newDialogs() *dialogs {
	return &dialogs{date: ui.NewSignal(reference{}), sources: ui.NewSignal(reference{}), rename: ui.NewSignal(renameTarget{}), preferences: ui.NewSignal(projectTarget{}), newProject: ui.NewSignal(false), project: ui.NewSignal(false), createProject: ui.NewSignal(false)}
}

func (d *dialogs) showNewProject()    { d.newProject.Set(true) }
func (d *dialogs) showRemoteProject() { d.project.Set(true) }
func (d *dialogs) showCreateProject() { d.createProject.Set(true) }

func (s *Store) dialogViews() {
	s.projects.dialog()
	s.runtime.dialog()
	kit.DialogFor(s.dialogs.date, 600, func(reference) string { return "日期详情" }, s.dateDialog)
	kit.DialogFor(s.dialogs.sources, 520, func(reference) string { return "引用来源" }, s.referenceSourcesDialog)
	kit.DialogFor(s.dialogs.rename, 440, renameTitle, s.renameDialog)
	kit.DialogFor(s.dialogs.preferences, 520, projectTarget.title, s.projectPreferencesDialog)
	creating, opening := ui.NewSignal(false), ui.NewSignal(false)
	kit.Dialog(s.dialogs.newProject, 440, "新建空目录", creating.Get, func() { s.newProjectDialog(creating) })
	saving := ui.NewSignal(false)
	kit.Dialog(s.dialogs.createProject, 440, "新建项目", saving.Get, func() { s.createProjectDialog(saving) })
	kit.Dialog(s.dialogs.project, 520, "打开远程文件夹", opening.Get, func() { s.remoteProjectDialog(opening) })
}

func renameTitle(target renameTarget) string {
	switch target.Kind {
	case "work":
		return "重命名项目"
	case "project":
		return "重命名目录"
	}
	return "重命名会话"
}

func (s *Store) renameDialog(target renameTarget, dismiss func()) {
	value, failure, saving := ui.NewSignal(target.Title), ui.NewSignal(""), ui.NewSignal(false)
	blank := func() bool { return strings.TrimSpace(value.Get()) == "" }
	done := func(err error) {
		saving.Set(false)
		if err != nil {
			failure.Set(err.Error())
			return
		}
		dismiss()
	}
	save := func() {
		name := strings.TrimSpace(value.Peek())
		if name == "" || saving.Peek() {
			return
		}
		saving.Set(true)
		failure.Set("")
		if target.Kind == "work" {
			s.work.update(target.Ref.ProjectID, params{"name": name}, done)
			return
		}
		if target.Kind == "project" {
			s.client.Invoke(func(project desk.Project, err error) {
				if err == nil {
					s.projectSaved(func(p *desk.Project, saved desk.Project) { p.Name = saved.Name })(project, nil)
				}
				done(err)
			}, "renameProject", target.Ref.ProjectID, name)
			return
		}
		s.client.Invoke(func(receipt desk.MetadataReceipt, err error) {
			if err == nil {
				s.saved(target.Ref, "名称已保存，但会话列表刷新失败：")(receipt, nil)
			}
			done(err)
		}, "renameSession", target.Ref.ProjectID, target.Ref.SessionID, name, revision(desk.Session{MetadataRevision: target.Revision}))
	}
	kit.Header(renameTitle(target), dismiss)
	ui.Column().Style(st.Padding(16), st.Gap(16)).Children(func() {
		input := kit.Field(value, renameTitle(target), "输入新名称…").MaxLength(120).OnSubmit(save)
		input.AutoFocus().Disabled(saving)
		ui.Current().After(0, func() { input.SetTextSelection(0, len(value.Peek())) })
		kit.ErrorText(failure)
		kit.Actions(func() {
			kit.GhostButton("取消", dismiss).Disabled(saving)
			kit.PrimaryButton("保存", save).Disabled(func() bool { return saving.Get() || blank() }).Busy(saving)
		})
	})
}

// projectHeader 是新建项目和远程项目弹窗共用的标题。
func projectHeader(icon, title, text string) {
	ui.Row().Style(st.Align(st.Center), st.Gap(12)).Children(func() {
		ui.Box().Style(st.Size(36), st.NoShrink(true), st.Radius(12), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Accent), st.Background(kit.Hover)).Children(func() { kit.Icon(icon, 18) })
		ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
			ui.Text(title).Role(ui.RoleHeading).Style(kit.Font(18), st.FontWeight(st.Semibold))
			ui.Text(text).Style(kit.Font(12), st.TextColor(kit.Secondary))
		})
	})
}

func hintText(text string) ui.Element {
	return ui.Text(text).Style(kit.Font(12), st.TextColor(kit.Secondary))
}

var projectField = st.Of(st.Padding(9, 10), st.Background(kit.Surface))

func labelled(label string, content func()) {
	ui.Column().Style(st.Gap(7), kit.Font(12)).Children(func() {
		ui.Text(label)
		content()
	})
}

func (s *Store) newProjectDialog(creating *ui.Signal[bool]) {
	site, failure, more := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal(false)
	creating.Set(false)
	submit := func() {
		if creating.Peek() {
			return
		}
		creating.Set(true)
		failure.Set("")
		var url any
		if text := strings.TrimSpace(site.Peek()); text != "" {
			url = text
		}
		s.openWorkspace(func(err error) {
			creating.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			s.dialogs.newProject.Set(false)
		}, "createEmptyProject", url)
	}
	ui.Column().Style(st.Padding(22, 24, 18, 24), st.Gap(16)).Children(func() {
		projectHeader("folder", "新建空目录", "在本地创建一个新的文件夹作为 Biny 工作区")
		hintText("点击下方按钮选择保存位置并输入文件夹名称即可创建。").Style(st.MarginTop(-10))
		ui.Column().Children(func() {
			ui.ButtonBase().Label("可选：关联项目网站图标").Expanded(more).FocusRing(false).OnClick(func() { more.Set(!more.Peek()) }).Style(st.Gap(6), st.Align(st.Center), st.AlignSelf(st.Start), kit.FocusRing).Children(func() {
				kit.Disclosure(more)
				ui.Text("可选：关联项目网站图标")
			})
			ui.Show(more, func() {
				ui.Column().Style(st.Gap(16), st.PaddingTop(8)).Children(func() {
					labelled("项目网址（可选）", func() {
						kit.Field(site, "项目网址（可选）", "https://example.com").OnSubmit(submit).Style(projectField).Disabled(creating)
					})
					hintText("填写网址后会尝试读取网站图标；读取失败时项目仍会正常创建。").Style(st.MarginTop(-10))
				})
			})
		})
		kit.ErrorText(failure)
		kit.Actions(func() {
			kit.Button("取消", func() { s.dialogs.newProject.Set(false) }).Disabled(creating)
			kit.PrimaryButton("选择文件夹并创建", submit).Disabled(creating).Busy(creating)
		})
	})
}

type remoteHost struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	SSHTarget string `json:"sshTarget"`
}

func (h remoteHost) label() string {
	if h.Name != h.SSHTarget {
		return h.Name + "（" + h.SSHTarget + "）"
	}
	return h.Name
}

type remoteDirectory struct {
	Path    string `json:"path"`
	Parent  string `json:"parent"`
	Entries []struct {
		Name      string `json:"name"`
		Directory bool   `json:"isDirectory"`
	} `json:"entries"`
}

// remoteProjectDialog 选择远程主机上的目录加为项目：可以逐级浏览，也可以直接输入路径。
func (s *Store) remoteProjectDialog(busy *ui.Signal[bool]) {
	hosts, loaded := ui.NewSignalFunc[[]remoteHost](nil, nil), ui.NewSignal(false)
	host, path, failure := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("")
	listing := ui.NewSignalFunc[*remoteDirectory](nil, nil)
	busy.Set(false)
	browse := func(dir string) {
		id := host.Peek()
		if id == "" {
			return
		}
		var at any
		if dir != "" {
			at = dir
		}
		busy.Set(true)
		failure.Set("")
		s.client.Invoke(func(next remoteDirectory, err error) {
			if id != host.Peek() {
				return
			}
			busy.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			listing.Set(&next)
			path.Set(next.Path)
		}, "remoteHostBrowse", id, at)
	}
	choose := func(id string) {
		host.Set(id)
		listing.Set(nil)
		path.Set("")
		browse("")
	}
	s.client.Invoke(func(result struct {
		Hosts []remoteHost `json:"hosts"`
	}, err error) {
		if err != nil {
			failure.Set(err.Error())
			return
		}
		hosts.Set(result.Hosts)
		loaded.Set(true)
		if len(result.Hosts) > 0 {
			choose(result.Hosts[0].ID)
		}
	}, "remoteHosts")
	ready := func() bool { return !busy.Get() && host.Get() != "" && strings.TrimSpace(path.Get()) != "" }
	submit := func() {
		if !ui.Untrack(ready) {
			return
		}
		busy.Set(true)
		failure.Set("")
		s.openWorkspace(func(err error) {
			busy.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			s.dialogs.project.Set(false)
		}, "remoteHostOpenProject", host.Peek(), strings.TrimSpace(path.Peek()))
	}
	ui.Column().Style(st.Padding(22, 24, 18, 24), st.Gap(16)).Children(func() {
		projectHeader("globe", "打开远程文件夹", "经 SSH 使用主机上的目录，命令和文件改动都在主机上进行")
		ui.Show(func() bool { return loaded.Get() && len(hosts.Get()) == 0 }, func() {
			hintText("还没有远程主机。请先在「设置 → 远程访问 → 远程主机」里添加。").Style(st.MarginTop(-10))
		}, func() {
			labelled("主机", func() {
				kit.Select("主机", func() []kit.SelectOption {
					var options []kit.SelectOption
					for _, item := range hosts.Get() {
						options = append(options, kit.SelectOption{Value: item.ID, Label: item.label()})
					}
					return options
				}, host.Get, choose).Style(projectField).Disabled(func() bool { return busy.Get() || !loaded.Get() })
			})
			labelled("目录", func() {
				kit.Field(path, "目录", "/home/me/project").OnSubmit(submit).Style(projectField).OnFocusLeave(func() {
					if typed := strings.TrimSpace(path.Peek()); typed != "" && (listing.Peek() == nil || typed != listing.Peek().Path) {
						browse(typed)
					}
				}).Disabled(func() bool { return busy.Get() || host.Get() == "" })
			})
			ui.Show(func() bool { return listing.Get() != nil }, func() {
				ui.ScrollView().Role(ui.RoleList).Label("远程目录").Busy(busy).Style(st.MaxHeight(220), st.Width(st.Fill), st.MarginTop(-6), st.Padding(4), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(8)).Children(func() {
					ui.Dynamic(func() {
						at := listing.Get()
						row := func(icon, label, target string) {
							ui.ButtonBase().Label(label).FocusRing(false).Disabled(busy).OnClick(func() { browse(target) }).Style(
								st.Width(st.Fill), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Padding(5, 8), st.Radius(4), st.Hover(st.Background(kit.Surface)), kit.FocusRing,
							).Children(func() {
								kit.Icon(icon, 14)
								ui.Text(label).Style(st.SingleLine(true), st.MinWidth(0))
							})
						}
						if at.Parent != "" {
							row("arrow-up", "上一级", at.Parent)
						}
						for _, entry := range at.Entries {
							if entry.Directory {
								row("folder", entry.Name, strings.TrimSuffix(at.Path, "/")+"/"+entry.Name)
							}
						}
					})
				})
			})
		})
		kit.ErrorText(failure)
		kit.Actions(func() {
			kit.Button("取消", func() { s.dialogs.project.Set(false) }).Disabled(busy)
			kit.PrimaryButton("打开这个目录", submit).Disabled(func() bool { return !ready() }).Busy(busy)
		})
	})
}
