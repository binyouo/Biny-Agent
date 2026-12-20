package app

import (
	"cmp"
	"slices"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

const (
	sessionPageSize    = 32
	catalogRefreshWait = 80 * time.Millisecond
)

// page 是一级会话列表的分页进度。
type page struct {
	Initialized, Loading, Failed bool
	Cursor, Revision             string
}

// catalog 是项目和会话目录。会话事实来自适配器，变化后按已加载的范围整体重读。
type catalog struct {
	s        *Store
	projects *ui.Signal[[]desk.Project]
	sessions *ui.Signal[[]desk.Session]
	roots    map[string]*ui.Signal[page]
	children map[desk.SessionRef]*ui.Signal[page]
	// epoch 在项目目录整体替换时递增，childEpoch 仅在会话树重置时递增，避免常规刷新打断子会话展开。
	epoch      map[string]int
	childEpoch map[desk.SessionRef]int
	refresh    map[string]*catalogRefresh
}

type catalogRefresh struct {
	extra   map[string]bool
	touch   func()
	running bool
	again   bool
	failed  string
}

func newCatalog(s *Store) *catalog {
	return &catalog{
		s: s, projects: ui.NewSignalFunc[[]desk.Project](nil, slices.Equal), sessions: ui.NewSignalFunc[[]desk.Session](nil, nil),
		roots: map[string]*ui.Signal[page]{}, children: map[desk.SessionRef]*ui.Signal[page]{},
		epoch: map[string]int{}, childEpoch: map[desk.SessionRef]int{}, refresh: map[string]*catalogRefresh{},
	}
}

func (c *catalog) root(projectID string) *ui.Signal[page] {
	if c.roots[projectID] == nil {
		c.roots[projectID] = ui.NewSignal(page{})
	}
	return c.roots[projectID]
}

func (c *catalog) child(parent desk.SessionRef) *ui.Signal[page] {
	if c.children[parent] == nil {
		c.children[parent] = ui.NewSignal(page{})
	}
	return c.children[parent]
}

func (c *catalog) project(id string) (desk.Project, bool) {
	index := slices.IndexFunc(c.projects.Peek(), func(p desk.Project) bool { return p.ID == id })
	if index < 0 {
		return desk.Project{}, false
	}
	return c.projects.Peek()[index], true
}

func (c *catalog) session(ref desk.SessionRef) (desk.Session, bool) {
	index := slices.IndexFunc(c.sessions.Peek(), func(s desk.Session) bool { return s.Ref() == ref })
	if index < 0 {
		return desk.Session{}, false
	}
	return c.sessions.Peek()[index], true
}

// putProject 更新已有项目，新项目排在最前。
func (c *catalog) putProject(project desk.Project) {
	next := slices.Clone(c.projects.Peek())
	if index := slices.IndexFunc(next, func(p desk.Project) bool { return p.ID == project.ID }); index >= 0 {
		next[index] = project
	} else {
		next = slices.Insert(next, 0, project)
	}
	c.projects.Set(next)
}

func (c *catalog) removeProject(id string) {
	c.projects.Set(slices.DeleteFunc(slices.Clone(c.projects.Peek()), func(p desk.Project) bool { return p.ID == id }))
	c.replace(id, nil)
	delete(c.roots, id)
	delete(c.refresh, id)
	for parent := range c.children {
		if parent.ProjectID == id {
			c.childEpoch[parent]++
			delete(c.children, parent)
		}
	}
}

func (c *catalog) start(boot desk.Bootstrap) {
	c.projects.Set(boot.Projects)
	for id := range c.roots {
		c.epoch[id]++
		c.roots[id].Set(page{})
	}
	for parent, state := range c.children {
		c.childEpoch[parent]++
		state.Set(page{})
	}
	c.sessions.Set(sortedSessions(boot.SidebarSessions))
	if boot.Workspace != nil {
		c.adopt(*boot.Workspace)
	}
}

// adopt 用项目快照替换该项目的目录。
func (c *catalog) adopt(workspace desk.Workspace) {
	c.putProject(workspace.Project)
	sessions := workspace.Sessions
	if workspace.SessionPage != nil {
		c.accept(workspace.Project.ID, *workspace.SessionPage, sessions)
		return
	}
	c.replace(workspace.Project.ID, sessions)
	c.root(workspace.Project.ID).Set(page{Initialized: true})
}

func (c *catalog) accept(projectID string, result desk.SessionPage, sessions []desk.Session) {
	root := c.root(projectID)
	next := page{Initialized: true, Cursor: result.NextCursor, Revision: result.Revision}
	if before := root.Peek(); before.Initialized && before.Revision == result.Revision {
		next.Cursor = before.Cursor
	}
	c.replace(projectID, sessions)
	root.Set(next)
}

// replace 整体换掉一个项目的会话。运行摘要没有带回的字段沿用已知值。
func (c *catalog) replace(projectID string, sessions []desk.Session) {
	c.epoch[projectID]++
	c.merge(projectID, sessions, true)
}

func (c *catalog) merge(projectID string, sessions []desk.Session, only bool) {
	known := map[string]desk.Session{}
	var next []desk.Session
	incoming := map[string]bool{}
	for _, session := range sessions {
		incoming[session.ID] = true
	}
	for _, session := range c.sessions.Peek() {
		if session.ProjectID != projectID {
			next = append(next, session)
			continue
		}
		known[session.ID] = session
		if !only && !incoming[session.ID] {
			next = append(next, session)
		}
	}
	added := map[string]bool{}
	for _, session := range sessions {
		if added[session.ID] {
			continue
		}
		added[session.ID] = true
		session.ProjectID = projectID
		if c.s.isCurrent(projectID, session.ID) {
			session.Unread = false
		}
		if session.HasChildren == nil {
			session.HasChildren = known[session.ID].HasChildren
		}
		next = append(next, session)
	}
	c.sessions.Set(sortedSessions(next))
}

func (c *catalog) update(ref desk.SessionRef, change func(desk.Session) desk.Session) {
	next := slices.Clone(c.sessions.Peek())
	for i := range next {
		if next[i].Ref() == ref {
			next[i] = change(next[i])
		}
	}
	c.sessions.Set(sortedSessions(next))
}

func (c *catalog) drop(refs []desk.SessionRef) {
	c.sessions.Set(slices.DeleteFunc(slices.Clone(c.sessions.Peek()), func(s desk.Session) bool { return slices.Contains(refs, s.Ref()) }))
}

// sortedSessions 置顶在前，其余按更新时间倒序。
func sortedSessions(sessions []desk.Session) []desk.Session {
	sorted := slices.Clone(sessions)
	slices.SortStableFunc(sorted, func(a, b desk.Session) int {
		if a.Pinned != b.Pinned {
			if a.Pinned {
				return -1
			}
			return 1
		}
		return cmp.Compare(b.UpdatedAt, a.UpdatedAt)
	})
	return sorted
}

func (c *catalog) loadedIDs(projectID string) []string {
	var ids []string
	for _, session := range c.sessions.Peek() {
		if session.ProjectID == projectID {
			ids = append(ids, session.ID)
		}
	}
	return ids
}

// Refresh 在会话有变化后重读目录，短时间内的多次变化合成一次。failed 是失败提示的开头。
func (c *catalog) Refresh(projectID, failed string, sessionIDs ...string) {
	entry := c.refresh[projectID]
	if entry == nil {
		entry = &catalogRefresh{extra: map[string]bool{}}
		entry.touch, _ = c.s.debounce(catalogRefreshWait, func() { c.read(projectID, entry) })
		c.refresh[projectID] = entry
	}
	for _, id := range sessionIDs {
		entry.extra[id] = true
	}
	if failed != "" {
		entry.failed = failed
	}
	if entry.running {
		entry.again = true
		return
	}
	entry.touch()
}

func (c *catalog) read(projectID string, entry *catalogRefresh) {
	if c.refresh[projectID] != entry {
		return
	}
	entry.running, entry.again = true, false
	ids := c.loadedIDs(projectID)
	for id := range entry.extra {
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	epoch := c.epoch[projectID]
	options := desk.PageOptions{Limit: sessionPageSize, IncludeArchived: true, IncludePinnedSessions: true, SessionIDs: ids}
	c.s.client.Invoke(func(result desk.SessionPage, err error) {
		entry.running = false
		if c.refresh[projectID] != entry {
			return
		}
		if entry.again || epoch != c.epoch[projectID] {
			entry.touch()
			return
		}
		failed := entry.failed
		entry.failed, entry.extra = "", map[string]bool{}
		if err != nil {
			c.s.warn(failed + err.Error())
			return
		}
		c.accept(projectID, result, slices.Concat(result.Sessions, result.PinnedSessions, result.SupplementalSessions))
	}, "listSessionTreePage", projectID, options)
}

// LoadMore 读取下一页根会话，跳过没有带来新内容的页。
func (c *catalog) LoadMore(projectID string) {
	root := c.root(projectID)
	if before := root.Peek(); before.Loading || before.Initialized && before.Cursor == "" {
		return
	}
	c.load(projectID, root, desk.PageOptions{Limit: sessionPageSize, IncludeArchived: true}, map[string]bool{})
}

// LoadChildren 读取一条会话派生出的下一页会话。
func (c *catalog) LoadChildren(parent desk.SessionRef) {
	state := c.child(parent)
	if before := state.Peek(); before.Loading || before.Initialized && before.Cursor == "" {
		return
	}
	c.load(parent.ProjectID, state, desk.PageOptions{ParentSessionID: parent.SessionID, Limit: sessionPageSize, IncludeArchived: true}, map[string]bool{})
}

func (c *catalog) load(projectID string, state *ui.Signal[page], options desk.PageOptions, visited map[string]bool) {
	before := state.Peek()
	options.Cursor = before.Cursor
	fail := func() {
		state.Set(page{Initialized: before.Initialized, Cursor: before.Cursor, Revision: before.Revision, Failed: true})
	}
	if visited[options.Cursor] && options.Cursor != "" {
		fail()
		return
	}
	visited[options.Cursor] = true
	state.Set(page{Initialized: before.Initialized, Cursor: before.Cursor, Revision: before.Revision, Loading: true})
	isChild := options.ParentSessionID != ""
	parent := desk.SessionRef{ProjectID: projectID, SessionID: options.ParentSessionID}
	epoch := c.epoch[projectID]
	if isChild {
		epoch = c.childEpoch[parent]
	}
	c.s.client.Invoke(func(result desk.SessionPage, err error) {
		stale := (!isChild && epoch != c.epoch[projectID]) || (isChild && epoch != c.childEpoch[parent])
		switch {
		case stale:
			if isChild {
				if state.Peek().Loading {
					state.Set(page{Initialized: before.Initialized, Cursor: before.Cursor, Revision: before.Revision})
				}
				return
			}
			// 根列表在翻页途中被常规刷新更新：如果有新的游标就接着重发，不再让用户的「加载更早会话」白点。
			latest := state.Peek()
			if latest.Initialized && latest.Cursor != "" && !visited[latest.Cursor] {
				c.load(projectID, state, options, visited)
				return
			}
			if latest.Loading {
				state.Set(page{Initialized: latest.Initialized, Cursor: latest.Cursor, Revision: latest.Revision})
			}
		case err != nil:
			fail()
		case result.RevisionChanged:
			c.restart(projectID)
		default:
			known := c.loadedIDs(projectID)
			fresh := slices.ContainsFunc(result.Sessions, func(s desk.Session) bool { return !slices.Contains(known, s.ID) })
			c.merge(projectID, result.Sessions, false)
			state.Set(page{Initialized: true, Cursor: result.NextCursor, Revision: result.Revision})
			if !fresh && result.NextCursor != "" && !isChild {
				c.load(projectID, state, options, visited)
			}
		}
	}, "listSessionTreePage", projectID, options)
}

// restart 在翻页途中目录换代时，从第一页重新开始。
func (c *catalog) restart(projectID string) {
	root := c.root(projectID)
	root.Set(page{Loading: true})
	for parent, state := range c.children {
		if parent.ProjectID == projectID {
			c.childEpoch[parent]++
			state.Set(page{})
		}
	}
	epoch := c.epoch[projectID]
	c.s.client.Invoke(func(result desk.SessionPage, err error) {
		if epoch != c.epoch[projectID] {
			return
		}
		if err != nil || result.RevisionChanged {
			root.Set(page{Failed: true})
			return
		}
		c.accept(projectID, result, slices.Concat(result.Sessions, result.PinnedSessions))
	}, "listSessionTreePage", projectID, desk.PageOptions{Limit: sessionPageSize, IncludeArchived: true, IncludePinnedSessions: true})
}
