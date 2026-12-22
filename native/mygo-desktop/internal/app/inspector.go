package app

import (
	"path"
	"slices"
	"strings"

	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

func (s *Store) inspectorMessage(text string) {
	ui.Text(text).Style(st.Padding(12, 14), st.TextColor(kit.Tertiary))
}

type panelSource[T any] func() T

func (f panelSource[T]) Get() T  { return f() }
func (f panelSource[T]) Peek() T { return ui.Untrack(f) }

// gitStatusChanged 用刚读到的分支和改动状态更新项目，在外部切换分支后界面也能跟上。
func (s *Store) gitStatusChanged(projectID, branch string, dirty bool) {
	workspace := s.workspace.Peek()
	projects := s.catalog.projects.Peek()
	index := slices.IndexFunc(projects, func(p desk.Project) bool { return p.ID == projectID })
	project := workspace.Project
	if project.ID != projectID {
		if index < 0 {
			return
		}
		project = projects[index]
	}
	if project.Branch == branch && project.Dirty == dirty {
		return
	}
	project.Branch, project.Dirty = branch, dirty
	if workspace.Project.ID == projectID {
		workspace.Project = project
		s.workspace.Set(workspace)
	}
	s.catalog.putProject(project)
}

func (s *Store) newPanels() *panels.Panels {
	project := panelSource[desk.Project](func() desk.Project { return s.workspace.Get().Project })
	session := panelSource[desk.SessionRef](func() desk.SessionRef { return desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()} })
	p := panels.New(s.shell, project, session)
	p.SidebarWidth = func() float32 { return s.side.layout.flow.Get() }
	p.SidebarResizing = s.side.layout.resizing.Get
	p.NewPage, p.WindowOrigin = s.platform.NewPage, s.platform.WindowOrigin
	p.MarkWeb = func(el ui.Element, page *mygo.WebView) { s.markWeb(el, page) }
	p.Draft = func(text string) { s.currentComposer().AppendText(text) }
	p.AttachImage = func(data []byte) { s.currentComposer().addPNG(data, "capture.png") }
	p.Document = s.document
	p.ChangeCount = func() int { return len(s.changedFiles()) }
	p.ChangesView = s.changedFilesView
	p.ToolsView = s.toolsView
	p.GitStatusChanged = s.gitStatusChanged
	p.SwitchBranch = func(projectID, branch string, done func(error)) {
		s.branches.change("switchProjectBranch", projectID, branch, "已切换到分支", done)
	}
	p.SearchZone = localTimeZone
	p.OpenSource = s.openResolvedReference
	p.Backlinks = func(ref panels.Reference) {
		s.dialogs.sources.Set(reference{URI: ref.URI, ProjectID: ref.ProjectID, Kind: ref.Kind, Label: ref.Label})
	}
	p.AttachReference = func(ref panels.Reference) {
		s.currentComposer().AppendReference(reference{URI: ref.URI, ProjectID: ref.ProjectID, Kind: ref.Kind, Label: ref.Label, Content: ref.Content})
	}
	s.inspectReference = func(uri, project string) { p.PreviewReference(panels.Reference{URI: uri, ProjectID: project}) }
	return p
}

func (s *Store) document(name, content string, render bool) {
	ui.DynamicOn(kit.FontSize.Get, func(size float32) {
		if !render {
			s.codeBlock(content, false, name, 1e6).Style(st.Height(st.Auto), st.Grow(1), st.MinHeight(0), st.Radius(0), st.BorderWidth(0))
			return
		}
		options := s.documentOptions(size)
		resolve := func(target string) string {
			if isWebLink(target) || strings.HasPrefix(target, "/") || strings.HasPrefix(target, "#") || strings.Contains(target, ":") {
				return target
			}
			return path.Join(path.Dir(name), target)
		}
		options.OnLink = func(target string) { s.openLink(resolve(target)) }
		options.LinkMenu = func(menu *ui.Menu, target string) { s.linkMenu(menu, resolve(target)) }
		ui.ScrollView().Style(st.Grow(1), st.MinHeight(0), st.Padding(12, 18, 24, 18)).Children(func() { s.withMath(options, func(o *markdown.Options) { markdown.View(groupHTML(content), o) }) })
	})
}

func (s *Store) toolsView() {
	type call struct {
		row *Row
		id  string
	}
	view := &timelineView{s: s, md: s.markdownOptions(kit.FontSize.Peek())}
	calls := func() []call {
		var active, other []call
		rows := s.rows.Get()
		for i := len(rows) - 1; i >= 0; i-- {
			row := rows[i]
			if row.Kind != "activity" {
				continue
			}
			items := row.data.Get().Items
			for j := len(items) - 1; j >= 0; j-- {
				item := items[j]
				if item.Type == "reasoning" {
					continue
				}
				entry := call{row, item.ID}
				if item.Running {
					active = append(active, entry)
				} else {
					other = append(other, entry)
				}
			}
		}
		return append(active, other...)
	}
	ui.Text("工具运行").Style(kit.Font(14), st.FontWeight(st.Medium), st.Padding(12, 14))
	ui.ScrollView().Style(st.Grow(1), st.MinHeight(0), st.Padding(0, 8, 16, 8), st.Gap(6)).Children(func() {
		ui.Show(func() bool { return len(calls()) == 0 }, func() { s.inspectorMessage("还没有工具调用") })
		ui.For(calls, func(c call) call { return c }, func(c call) {
			ui.Column().Style(st.Width(st.Fill), st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Padding(6)).Children(func() { view.activityItem(c.row, c.id) })
		})
	})
}
