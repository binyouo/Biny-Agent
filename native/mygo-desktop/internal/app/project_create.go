package app

import (
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// createProjectDialog 新建项目：起个名字，选它在哪个目录里做事。一个目录最多一个项目，已经有的不再列出。
func (s *Store) createProjectDialog(saving *ui.Signal[bool]) {
	name, failure := ui.NewSignal(""), ui.NewSignal("")
	free := func() []desk.Project {
		overview := s.work.overview.Get()
		return slices.DeleteFunc(slices.Clone(s.catalog.projects.Get()), func(project desk.Project) bool {
			return project.Missing || s.isPersonalProject(project.ID) || overview[project.ID].Name != ""
		})
	}
	// 默认选当前目录，它已经有项目时选第一个。
	initial := ""
	for _, project := range ui.Untrack(free) {
		if initial == "" || project.ID == s.project.Peek() {
			initial = project.ID
		}
	}
	directory := ui.NewSignal(initial)
	chosen := func() (desk.Project, bool) {
		projects := free()
		at := slices.IndexFunc(projects, func(project desk.Project) bool { return project.ID == directory.Get() })
		if at < 0 {
			return desk.Project{}, false
		}
		return projects[at], true
	}
	ready := func() bool { _, ok := chosen(); return ok && !saving.Get() }
	dismiss := func() { s.dialogs.createProject.Set(false) }
	submit := func() {
		project := ui.Untrack(func() desk.Project { project, _ := chosen(); return project })
		if project.ID == "" || saving.Peek() {
			return
		}
		saving.Set(true)
		failure.Set("")
		s.work.create(project.ID, firstOf(strings.TrimSpace(name.Peek()), project.Name), func(err error) {
			saving.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			dismiss()
		})
	}
	// browse 选一个还不在列表里的文件夹，只加进目录，不离开现在的会话。
	browse := func() {
		saving.Set(true)
		failure.Set("")
		s.client.Invoke(func(workspace *desk.Workspace, err error) {
			saving.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			if workspace == nil {
				return
			}
			project := workspace.Project
			if _, known := s.catalog.project(project.ID); !known {
				s.catalog.putProject(project)
			}
			if existing := s.work.overview.Peek()[project.ID].Name; existing != "" {
				failure.Set("这个目录已经有项目「" + existing + "」了。")
				return
			}
			directory.Set(project.ID)
		}, "openProject")
	}
	ui.Column().Style(st.Padding(22, 24, 18, 24), st.Gap(16)).Children(func() {
		projectHeader("layers", "新建项目", "说要做的事，Biny 分开去做，每件一张卡片")
		labelled("名称", func() {
			placeholder := func() string { project, _ := chosen(); return firstOf(project.Name, "给项目起个名字") }
			field := kit.Field(name, "项目名称", "").Placeholder(placeholder).MaxLength(120).OnSubmit(submit)
			field.AutoFocus().Style(projectField).Disabled(saving)
		})
		labelled("目录", func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
				ui.Box().Style(kit.Grow).Children(func() {
					kit.Select("目录", func() []kit.SelectOption {
						var options []kit.SelectOption
						for _, project := range free() {
							options = append(options, kit.SelectOption{Value: project.ID, Label: project.Name})
						}
						return options
					}, directory.Get, directory.Set).Style(projectField).Disabled(func() bool { return saving.Get() || len(free()) == 0 })
				})
				kit.Button("选择文件夹…", browse).Disabled(saving)
			})
		})
		hintText("新建后默认置顶。目录里原来的会话不受影响。").Style(st.MarginTop(-8))
		kit.ErrorText(failure)
		kit.Actions(func() {
			kit.Button("取消", dismiss).Disabled(saving)
			kit.PrimaryButton("新建", submit).Disabled(func() bool { return !ready() }).Busy(saving)
		})
	})
}
