package app

import (
	"slices"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// saved 处理改动会话资料后的结果：先更新这一行，再重读目录。refreshFailed 说明改动本身已经保存。
func (s *Store) saved(ref desk.SessionRef, refreshFailed string) func(desk.MetadataReceipt, error) {
	return func(receipt desk.MetadataReceipt, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		s.catalog.update(ref, receipt.Merge)
		s.catalog.Refresh(ref.ProjectID, refreshFailed, ref.SessionID)
	}
}

func revision(session desk.Session) any {
	if session.MetadataRevision == "" {
		return nil
	}
	return session.MetadataRevision
}

func (s *Store) PinSession(session desk.Session, pinned bool) {
	s.client.Invoke(s.saved(session.Ref(), "置顶状态已保存，但会话列表刷新失败："), "pinSession", session.ProjectID, session.ID, pinned, revision(session))
}

func (s *Store) ArchiveSession(session desk.Session, archived bool) {
	s.client.Invoke(s.saved(session.Ref(), "归档状态已保存，但会话列表刷新失败："), "archiveSession", session.ProjectID, session.ID, archived, revision(session))
}

// SetMainSession 把会话设为个人助手的主对话。
func (s *Store) SetMainSession(ref desk.SessionRef) {
	s.client.Invoke(func(main desk.SessionRef, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		s.personalMain.Set(main)
		s.tell("已设为主对话，之前的主对话在设置的「个人助手」里")
	}, "personalSetMain", ref.ProjectID, ref.SessionID)
}

// OpenPersonal 打开个人助手的主对话，没有时由后台创建。
func (s *Store) OpenPersonal() {
	nav := s.nav
	s.client.Invoke(func(main desk.SessionRef, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		s.personalMain.Set(main)
		if nav == s.nav {
			s.OpenSession(main)
		}
	}, "personalMain")
}

// leaveSession 在当前会话被删除时回到项目的对话。
func (s *Store) leaveSession() {
	s.nav++
	s.finish(s.nav)
	s.heroStart.Set(false)
	s.showDraft()
	if s.quick == nil && !s.remote {
		s.OpenProjectMain(s.project.Peek(), false)
	}
}

func (s *Store) sessionsDeleted(sessions []desk.Session, result desk.DeleteResult) {
	if slices.Contains(result.Deleted, s.here()) {
		s.leaveSession()
	}
	s.catalog.drop(result.Deleted)
	seen := map[string]bool{}
	for _, ref := range result.Deleted {
		key := draftKey(ref.ProjectID, ref.SessionID)
		delete(s.composers, key)
		s.call("draft.save", params{"key": key}, nil, nil)
		if !seen[ref.ProjectID] {
			seen[ref.ProjectID] = true
			s.catalog.Refresh(ref.ProjectID, "")
		}
	}
	var failures []string
	for _, failure := range result.Failures {
		title := failure.SessionID
		for _, session := range sessions {
			if session.Ref() == failure.SessionRef {
				title = session.Title
			}
		}
		failures = append(failures, title+"："+failure.Error)
	}
	if len(failures) > 0 {
		s.warn(strings.Join(failures, "\n"))
	}
}

// projectSaved 把改过名字或置顶状态的项目写回列表。
func (s *Store) projectSaved(change func(current *desk.Project, saved desk.Project)) func(desk.Project, error) {
	return func(saved desk.Project, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		current, known := s.catalog.project(saved.ID)
		if !known {
			return
		}
		change(&current, saved)
		s.catalog.putProject(current)
		if workspace := s.workspace.Peek(); workspace.Project.ID == saved.ID {
			change(&workspace.Project, saved)
			s.workspace.Set(workspace)
		}
	}
}

func (s *Store) PinProject(id string, pinned bool) {
	s.client.Invoke(s.projectSaved(func(p *desk.Project, saved desk.Project) { p.Pinned = saved.Pinned }), "setProjectPinned", id, pinned)
}

func (s *Store) ReorderProjects(ids []string) {
	before := s.catalog.projects.Peek()
	projects := slices.Clone(before)
	slices.SortStableFunc(projects, func(a, b desk.Project) int { return slices.Index(ids, a.ID) - slices.Index(ids, b.ID) })
	s.catalog.projects.Set(projects)
	// 侧栏不含个人助手项目，提交时补上，目录顺序才完整。
	var all []string
	for _, project := range projects {
		all = append(all, project.ID)
	}
	s.client.Invoke(func(saved []desk.Project, err error) {
		if err != nil {
			// 期间又有别的变化时不动它，等下一次读取。
			if slices.EqualFunc(s.catalog.projects.Peek(), projects, func(a, b desk.Project) bool { return a.ID == b.ID }) {
				s.catalog.projects.Set(before)
			}
			s.fail(err)
			return
		}
		s.catalog.projects.Set(saved)
	}, "reorderProjects", all)
}

// RefreshProject 重读项目的分支、改动和会话。
func (s *Store) RefreshProject(id string) {
	s.client.Invoke(func(workspace desk.Workspace, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		s.mergeWorkspace(workspace)
	}, "refreshProject", id)
}

// RemoveProject 把项目移出侧栏。移除当前项目时换到后台给出的下一个项目。
func (s *Store) RemoveProject(id string) {
	nav := s.nav
	s.client.Invoke(func(boot desk.Bootstrap, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		s.catalog.removeProject(id)
		for key, c := range s.composers {
			if c.projectID == id {
				delete(s.composers, key)
			}
		}
		if s.draftProject.Peek() == id {
			s.setDraftProject("")
		}
		if s.pending.Peek().ProjectID == id {
			s.cancelNavigation()
			nav = s.nav
		}
		if s.project.Peek() != id {
			return
		}
		if nav == s.nav {
			s.nav++
			s.finish(s.nav)
		}
		if boot.Workspace != nil && boot.Workspace.Project.ID != id {
			s.openAdopted(*boot.Workspace)
			return
		}
		s.resetTimeline()
		s.session.Set("")
		s.project.Set("")
		s.workspace.Set(desk.Workspace{})
		s.heroStart.Set(true)
	}, "removeProject", id)
}

// ImportSession 只在用户选中文件并成功导入后切换会话。
func (s *Store) ImportSession(projectID string) {
	nav := s.nav
	s.client.Invoke(func(workspace desk.Workspace, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		id := workspace.SelectedSessionID
		if id == "" {
			return
		}
		s.catalog.Refresh(projectID, "", id)
		if nav == s.nav {
			s.OpenSession(desk.SessionRef{ProjectID: projectID, SessionID: id})
		} else {
			s.tell("会话已导入")
		}
	}, "importSession", projectID)
}

// BranchSession 沿用桌面端的历史复制和父子关系。等待期间用户已离开时只刷新目录。
func (s *Store) BranchSession(ref desk.SessionRef) {
	if ref.ProjectID == "" || ref.SessionID == "" || s.branching[ref] || s.here() == ref && s.state.Peek().Busy {
		return
	}
	s.branching[ref] = true
	nav := s.nav
	s.client.Invoke(func(workspace desk.Workspace, err error) {
		delete(s.branching, ref)
		if err != nil {
			s.fail(err)
			return
		}
		id := workspace.SelectedSessionID
		s.catalog.Refresh(ref.ProjectID, "", id)
		if id == "" || id == ref.SessionID {
			s.tell("分支已创建，请在侧栏查看。")
			return
		}
		if nav == s.nav {
			s.OpenSession(desk.SessionRef{ProjectID: ref.ProjectID, SessionID: id})
		} else {
			s.tell("已创建会话分支")
		}
	}, "duplicateSession", ref.ProjectID, ref.SessionID)
}
