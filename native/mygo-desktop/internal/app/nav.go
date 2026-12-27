package app

import (
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// navigation 是进行中的一次切换。内容到齐前继续显示原来的会话，侧栏先高亮目标。
type navigation struct {
	target    desk.SessionRef
	afterOpen func()
	// workspace 在切换项目时与会话一起到达。
	workspace     *desk.Workspace
	needWorkspace bool
	frames        []TimelineFrame
	state         *SessionState
}

// active 是侧栏应当高亮的位置。
func (s *Store) active() desk.SessionRef {
	if pending := s.pending.Get(); pending.ProjectID != "" {
		return pending
	}
	return desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()}
}

// begin 开始一次导航，途中的旧导航作废。
func (s *Store) begin(target desk.SessionRef) int {
	s.nav++
	s.referenceTarget.Set(sourceLocation{})
	s.going = nil
	s.pending.Set(target)
	return s.nav
}

func (s *Store) finish(nav int) {
	if nav == s.nav {
		s.going = nil
		s.pending.Set(desk.SessionRef{})
		s.loading.Set(false)
	}
}

// cancelNavigation 留在当前会话。途中的切换可能已让适配器关掉它的视图，需要重新打开。
func (s *Store) cancelNavigation() {
	interrupted := s.going != nil
	s.nav++
	s.referenceTarget.Set(sourceLocation{})
	s.finish(s.nav)
	if interrupted && s.session.Peek() != "" {
		s.reopen()
	}
}

// OpenSession 打开一条会话，需要时连同项目一起切换。
func (s *Store) OpenSession(target desk.SessionRef) {
	if target.ProjectID == s.project.Peek() && target.SessionID == s.session.Peek() {
		s.cancelNavigation()
		return
	}
	nav := s.begin(target)
	going := &navigation{target: target, needWorkspace: target.ProjectID != s.project.Peek()}
	s.going = going
	// 旧会话仍在画面上时只高亮侧栏目标，不闪出恢复中的提示；内容到齐后一次换上新会话。
	s.loading.Set(len(s.rows.Peek()) == 0)
	if going.needWorkspace {
		s.client.Invoke(func(workspace desk.Workspace, err error) {
			if nav != s.nav {
				return
			}
			if err != nil {
				s.navigationFailed(nav, err)
				return
			}
			going.workspace = &workspace
			s.arrive(going)
		}, "selectProject", target.ProjectID)
	}
	s.client.Op("session.open", s.sessionOpenParams(target), nil, func(err error) {
		if err != nil && nav == s.nav {
			s.navigationFailed(nav, err)
		}
	})
}

// arrive 在项目和时间线都到齐后一次换上新会话。
func (s *Store) arrive(going *navigation) {
	if s.going != going || len(going.frames) == 0 || going.needWorkspace && going.workspace == nil {
		return
	}
	if going.workspace != nil {
		s.useWorkspace(*going.workspace)
	}
	s.resetTimeline()
	s.session.Set(going.target.SessionID)
	s.claimStray()
	// openSession 已排队写入已读状态。等首帧到达再更新侧栏，避免失败或取消时误清。
	if session, ok := s.catalog.session(going.target); ok && session.Unread {
		s.catalog.update(going.target, func(item desk.Session) desk.Session {
			item.Unread = false
			return item
		})
	}
	s.heroStart.Set(false)
	s.setDraftProject("")
	s.finish(s.nav)
	if going.state != nil {
		s.state.Set(*going.state)
	}
	s.restoreRecipes()
	s.schedulePlan()
	for _, frame := range going.frames {
		s.applyTimeline(frame)
	}
	if going.afterOpen != nil {
		going.afterOpen()
	}
}

func (s *Store) navigationFailed(nav int, err error) {
	s.finish(nav)
	if s.session.Peek() != "" {
		s.reopen()
	}
	s.claimStray()
	s.fail(err)
}

// reopen 重新订阅当前会话，已显示的内容保留到新快照到达。
func (s *Store) reopen() {
	nav := s.nav
	s.loading.Set(len(s.rows.Peek()) == 0)
	s.client.Op("session.open", s.sessionOpenParams(s.here()), nil, func(err error) {
		if nav != s.nav {
			return
		}
		s.loading.Set(false)
		if err != nil {
			s.fail(err)
		}
	})
}

// here 是当前显示的会话。
func (s *Store) here() desk.SessionRef {
	return desk.SessionRef{ProjectID: s.project.Peek(), SessionID: s.session.Peek()}
}

// useWorkspace 换上项目快照，不改变选中的会话。
func (s *Store) useWorkspace(workspace desk.Workspace) {
	s.catalog.adopt(workspace)
	changed := s.project.Peek() != workspace.Project.ID
	s.project.Set(workspace.Project.ID)
	s.workspace.Set(workspace)
	if changed {
		s.tools.Set(composerCatalog{})
		s.loadTools()
	}
}

// mergeWorkspace 更新一个项目的快照，只有它是当前项目时才影响主区域。
func (s *Store) mergeWorkspace(workspace desk.Workspace) {
	s.catalog.adopt(workspace)
	if workspace.Project.ID == s.project.Peek() {
		s.workspace.Set(workspace)
	}
}

// adoptWorkspace 切到项目的新任务页。
func (s *Store) adoptWorkspace(workspace desk.Workspace) {
	// 先按原来的项目关掉会话，再换项目；反过来后台对不上要关的是哪一个。
	s.showDraft()
	s.useWorkspace(workspace)
	s.claimStray()
	s.commitSelection()
}

// openAdopted 换到刚打开的项目，再进入它的对话。
func (s *Store) openAdopted(workspace desk.Workspace) {
	s.adoptWorkspace(workspace)
	s.OpenProjectMain(workspace.Project.ID, false)
}

func (s *Store) showDraft() {
	if session := s.session.Peek(); session != "" {
		s.client.Op("session.close", s.sessionOpenParams(s.here()), nil, nil)
	}
	s.resetTimeline()
	s.session.Set("")
	s.setDraftProject("")
	s.loading.Set(false)
}

func (s *Store) commitSelection() {
	here := s.here()
	var session any
	if here.SessionID != "" {
		session = here.SessionID
	}
	s.client.Run(s.fail, "commitSelection", here.ProjectID, session, "chat")
}

// NewTask 进入新任务页。hero 为真时显示居中的欢迎页；没有项目时先让用户选择文件夹。
// isolated 为真时预选独立工作树，发送时才创建。
func (s *Store) NewTask(projectID string, hero, isolated bool) {
	s.heroStart.Set(hero)
	if projectID == "" {
		s.OpenProject()
		return
	}
	s.composer(draftKey(projectID, "")).isolated.Set(isolated)
	nav := s.begin(desk.SessionRef{ProjectID: projectID})
	reuse := projectID == s.project.Peek()
	if reuse {
		s.showDraft()
	} else {
		s.loading.Set(true)
	}
	var same any
	if reuse {
		same = true
	}
	s.client.Invoke(func(workspace *desk.Workspace, err error) {
		if nav != s.nav {
			return
		}
		s.finish(nav)
		switch {
		case err != nil:
			s.fail(err)
			return
		case workspace == nil:
			current := s.workspace.Peek()
			current.RuntimeError = nil
			s.workspace.Set(current)
			s.commitSelection()
		default:
			s.adoptWorkspace(*workspace)
		}
		s.FocusInput()
	}, "startDraft", projectID, nil, same)
}

// NewTopLevelTask 是菜单、快捷键和侧栏顶部的「新建任务」：回到当前项目的对话，说新的事。
func (s *Store) NewTopLevelTask() {
	if s.project.Peek() == "" {
		s.NewTask("", true, false)
		return
	}
	s.work.selected.Set("")
	s.SelectProject(s.project.Peek())
}

// SelectProject 打开项目的对话。
func (s *Store) SelectProject(projectID string) { s.OpenProjectMain(projectID, false) }

// selectProject 切换项目，then 在切换完成后执行。没有切换成功时执行 failed，中途改去别处时错误为空。
func (s *Store) selectProject(projectID string, then func(), failed func(error)) {
	nav := s.begin(desk.SessionRef{ProjectID: projectID})
	s.loading.Set(s.project.Peek() == "")
	s.client.Invoke(func(workspace desk.Workspace, err error) {
		if nav != s.nav {
			if failed != nil {
				failed(nil)
			}
			return
		}
		s.finish(nav)
		if err != nil {
			if failed == nil {
				failed = s.fail
			}
			failed(err)
			return
		}
		s.adoptWorkspace(workspace)
		if then != nil {
			then()
		}
	}, "selectProject", projectID)
}

// openWorkspace 打开用户刚选择的项目。用户取消时返回空，期间又点了别处则只加入列表。
func (s *Store) openWorkspace(failed func(error), method string, args ...any) {
	s.cancelNavigation()
	nav := s.nav
	s.client.Invoke(func(workspace *desk.Workspace, err error) {
		if err != nil {
			if failed != nil {
				failed(err)
			} else if nav == s.nav {
				s.fail(err)
			}
			return
		}
		if failed != nil {
			failed(nil)
		}
		if workspace == nil {
			return
		}
		if _, known := s.catalog.project(workspace.Project.ID); !known {
			s.catalog.putProject(workspace.Project)
		}
		if nav == s.nav {
			s.openAdopted(*workspace)
			s.FocusInput()
		}
	}, method, args...)
}

// OpenProject 让用户选择文件夹并打开。
func (s *Store) OpenProject() {
	if q := s.quick; q != nil {
		q.raise(q.main.OpenProject)
		return
	}
	s.openWorkspace(nil, "openProject")
}
