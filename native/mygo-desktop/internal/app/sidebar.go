package app

import (
	"cmp"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	projectSessionLimit  = 5
	dialogueSessionLimit = 10
	// reflowWindow 内的列表变化播放位移动画，其余刷新直接到位。
	reflowWindow   = 1500 * time.Millisecond
	sortPreference = "biny:sidebar:project-sort"
	// openWorkPreference 记住展开了哪些项目，foldedPreference 记住收起了哪些分区。
	openWorkPreference = "biny:sidebar:open-work"
	foldedPreference   = "biny:sidebar:folded"
	// listSettleTime 略长于 kit.Collapse 的展开动画。列表高度稳定后再滚动，否则只能滚到旧的底部。
	listSettleTime = 260 * time.Millisecond
)

// deletion 是一条会话被删除时的显示阶段。
type deletion int

const (
	deleteWaiting deletion = iota + 1
	deleteExiting
	deleteHidden
)

// draggedProject 是正在拖动的项目，只能在原来的分区里换位置。
type draggedProject struct{ ID, Section string }

type dropMark struct {
	ID    string
	After bool
}

// sidebar 是侧栏的界面状态。窗口关闭后保留，重开时展开、选择和排序都还在。
type sidebar struct {
	s      *Store
	layout sidebarLayout

	sort *ui.Signal[string]
	// folded 是收起的分区，键见 sections；openProjects 是展开的目录。
	folded       *ui.Set[string]
	openProjects *ui.Set[string]
	// openWorks 是手动展开了的项目，下面列着没了结的事；平时收着，展开后记住。
	openWorks    *ui.Set[string]
	openSessions *ui.Set[desk.SessionRef]
	showAll      *ui.Set[string]
	selecting    *ui.Signal[bool]
	selected     *ui.Set[desk.SessionRef]
	pressed      *ui.Signal[desk.SessionRef]
	deletions    *ui.Signal[map[desk.SessionRef]deletion]
	deleteError  *ui.Signal[string]
	dragging     *ui.Signal[string]
	drop         *ui.Signal[dropMark]
	armed        *ui.Signal[bool]
	disarm       func()
	tree         *ui.Memo[*sideTree]
	// revealed 是标题栏要求滚到可见处的行，会话为空时指项目。
	revealed *ui.Signal[desk.SessionRef]
	unreveal func()
}

func newSidebar(s *Store) *sidebar {
	sort := s.prefs.Get(sortPreference)
	if sort != "recent" {
		sort = "manual"
	}
	saved := func(preference string) *ui.Set[string] { return ui.NewSet(strings.Fields(s.prefs.Get(preference))...) }
	return &sidebar{
		s: s, layout: newSidebarLayout(), sort: ui.NewSignal(sort),
		folded: saved(foldedPreference), openProjects: ui.NewSet[string](), openWorks: saved(openWorkPreference), openSessions: ui.NewSet[desk.SessionRef](), showAll: ui.NewSet[string](),
		selecting: ui.NewSignal(false), selected: ui.NewSet[desk.SessionRef](), pressed: ui.NewSignal(desk.SessionRef{}),
		deletions: ui.NewSignalFunc(map[desk.SessionRef]deletion{}, nil), deleteError: ui.NewSignal(""),
		dragging: ui.NewSignal(""), drop: ui.NewSignal(dropMark{}), armed: ui.NewSignal(false), revealed: ui.NewSignal(desk.SessionRef{}),
	}
}

func (d *sidebar) setSort(sort string) {
	if sort != d.sort.Peek() {
		d.arm()
	}
	d.sort.Set(sort)
	d.s.prefs.Set(sortPreference, sort)
}

// arm 让接下来的列表变化平移到位，用于删除、置顶和排序。
func (d *sidebar) arm() {
	if d.layout.after == nil {
		return
	}
	stop(&d.disarm)
	d.armed.Set(true)
	d.disarm = d.layout.after(reflowWindow, func() { d.disarm = nil; d.armed.Set(false) })
}

// sideTree 把会话目录整理成侧栏的层级。
type sideTree struct {
	projects map[string]desk.Project
	order    []string
	sessions map[desk.SessionRef]desk.Session
	roots    map[string][]desk.SessionRef
	children map[desk.SessionRef][]desk.SessionRef
	pinned   []desk.SessionRef
	// loose 是项目已不在列表里的会话。
	loose []desk.SessionRef
}

func (d *sidebar) buildTree() *sideTree {
	c, deletions := d.s.catalog, d.deletions.Get()
	tree := &sideTree{projects: map[string]desk.Project{}, sessions: map[desk.SessionRef]desk.Session{}, roots: map[string][]desk.SessionRef{}, children: map[desk.SessionRef][]desk.SessionRef{}}
	projects, personal := slices.Clone(c.projects.Get()), ""
	if d.sort.Get() == "recent" {
		slices.SortStableFunc(projects, func(a, b desk.Project) int {
			return cmp.Or(cmp.Compare(b.LastOpenedAt, a.LastOpenedAt), cmp.Compare(a.Name, b.Name))
		})
	}
	for _, project := range projects {
		if project.Path == d.s.personalPath && project.Path != "" {
			personal = project.ID
			continue
		}
		tree.projects[project.ID] = project
		tree.order = append(tree.order, project.ID)
	}
	var shown []desk.Session
	for _, session := range c.sessions.Get() {
		// 项目对话由项目那一行打开，不列进目录。
		if session.ProjectID == personal && personal != "" || d.s.isProjectMain(session.Ref()) || session.IsBackground() && !session.Pinned || deletions[session.Ref()] == deleteHidden {
			continue
		}
		shown = append(shown, session)
		tree.sessions[session.Ref()] = session
	}
	for _, session := range shown {
		ref := session.Ref()
		if session.Pinned {
			tree.pinned = append(tree.pinned, ref)
		}
		parent := desk.SessionRef{ProjectID: session.ProjectID, SessionID: session.ParentSessionID}
		_, known := tree.projects[session.ProjectID]
		switch _, loaded := tree.sessions[parent]; {
		case session.ParentSessionID != "" && loaded:
			tree.children[parent] = append(tree.children[parent], ref)
		case known:
			tree.roots[session.ProjectID] = append(tree.roots[session.ProjectID], ref)
		default:
			tree.loose = append(tree.loose, ref)
		}
	}
	return tree
}

// currentDirectory 是要自动展开的目录：正在看里面的会话，或在它的新任务页。
// 项目和它的目录是同一个编号，看项目对话和它派出的事时不展开目录。
func (d *sidebar) currentDirectory() string {
	at := d.s.active()
	if at.SessionID == "" {
		return at.ProjectID
	}
	// 读到项目之前分不清是不是项目对话，先不展开。
	if _, listed := d.tree.Get().sessions[at]; !listed || !d.s.work.known.Get() {
		return ""
	}
	return at.ProjectID
}

// projectRow 是侧栏里项目那一行的定位标记，与同一个目录的行区分开。
const projectRow = "@project"

// workProjects 是手动新建的项目，pinned 区分是否置顶。
func (d *sidebar) workProjects(pinned bool) []string {
	overview := d.s.work.overview.Get()
	return slices.DeleteFunc(slices.Clone(d.tree.Get().order), func(id string) bool {
		return overview[id].Name == "" || overview[id].Pinned != pinned
	})
}

// section 是一个分区里的目录。
func (d *sidebar) section(pinned bool) []string {
	tree := d.tree.Get()
	var ids []string
	for _, id := range tree.order {
		if tree.projects[id].Pinned == pinned {
			ids = append(ids, id)
		}
	}
	return ids
}

// canLoadRoots 表示项目还有没读到的一级会话。
func (d *sidebar) canLoadRoots(projectID string) bool {
	tree := d.tree.Get()
	root := d.s.catalog.root(projectID).Get()
	if tree.projects[projectID].Missing {
		return false
	}
	if root.Initialized || root.Loading || root.Failed {
		return !root.Initialized || root.Cursor != ""
	}
	// 首页也包含侧栏不显示的后台会话，按读到的总数判断还有没有下一页。
	count := 0
	for _, session := range d.s.catalog.sessions.Get() {
		if session.ProjectID == projectID {
			count++
		}
	}
	return count >= sessionPageSize
}

// reveal 展开侧栏、分区和目录，把当前会话滚到可见处。新任务还没有会话，滚到目录；项目对话和它派出的事滚到项目。
func (d *sidebar) reveal(ref desk.SessionRef) {
	tree, id := ui.Untrack(d.tree.Get), ref.ProjectID
	project, ok := tree.projects[id]
	if !ok {
		return
	}
	if l := &d.layout; l.collapsed.Peek() && l.phase.Peek() != peekPinning {
		l.toggle()
	}
	if ui.Untrack(func() bool { return d.s.inProject(ref) }) {
		section := "created"
		if d.s.work.overview.Peek()[id].Pinned {
			section = "pinned"
		}
		d.point(desk.SessionRef{ProjectID: id, SessionID: projectRow}, d.unfold(section))
		return
	}
	section := "projects"
	if project.Pinned {
		section = "pinned"
	}
	wait := d.unfold(section)
	if !d.openProjects.Has(id) {
		wait = listSettleTime
	}
	d.openProjects.Add(id)
	// 子会话要逐级展开父会话，排在后面的一级会话要先显示全部。
	root := ref
	for depth := 0; depth < len(tree.sessions); depth++ {
		parent := desk.SessionRef{ProjectID: id, SessionID: tree.sessions[root].ParentSessionID}
		if _, loaded := tree.sessions[parent]; !loaded {
			break
		}
		if !ui.Untrack(func() bool { return d.sessionOpen(parent) }) {
			d.toggleSession(parent)
			wait = listSettleTime
		}
		root = parent
	}
	switch at := slices.Index(tree.roots[id], root); {
	case at < 0:
		ref.SessionID = ""
	case at >= projectSessionLimit && !d.showAll.Has(id):
		d.showAll.Add(id)
		wait = listSettleTime
	}
	d.point(ref, wait)
}

// unfold 展开一个分区，返回要等它撑开多久。
func (d *sidebar) unfold(section string) time.Duration {
	if !ui.Untrack(func() bool { return d.folded.Has(section) }) {
		return 0
	}
	d.remember(d.folded, foldedPreference, section)
	return listSettleTime
}

// point 等列表高度稳定后指向一行，由 scrollTo 滚过去。
func (d *sidebar) point(ref desk.SessionRef, wait time.Duration) {
	stop(&d.unreveal)
	d.revealed.Set(desk.SessionRef{})
	d.unreveal = d.layout.after(wait, func() {
		d.revealed.Set(ref)
		// 留一点时间给刚加载出来的行，之后重建的行不再滚动。
		d.unreveal = d.layout.after(time.Second, func() {
			d.unreveal = nil
			d.revealed.Set(desk.SessionRef{})
		})
	})
}

// scrollTo 在 reveal 指向这一行时把它滚到可见处。
func (d *sidebar) scrollTo(row ui.Element, ref desk.SessionRef) {
	// 挂载时就已指向它，说明这一行刚加载出来，列表还在长高。
	wait := listSettleTime
	ui.Watch(func() bool { return d.revealed.Get() == ref }, func(on, _ bool) {
		delay := wait
		wait = 0
		if !on {
			return
		}
		d.layout.after(delay, func() {
			if row.Valid() {
				row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true, Animation: &ui.Animation{Duration: kit.Base, Ease: kit.EaseStandard}})
			}
		})
	})
}

func countLabel(count int, more bool) string {
	switch {
	case count <= 0:
		return ""
	case more:
		return fmt.Sprintf("%d+", count)
	}
	return fmt.Sprint(count)
}

func (d *sidebar) toggleSession(ref desk.SessionRef) {
	if d.sessionOpen(ref) {
		d.openSessions.Delete(ref)
		return
	}
	d.openSessions.Add(ref)
	if !d.s.catalog.child(ref).Peek().Initialized {
		d.s.catalog.LoadChildren(ref)
	}
}

// sessionOpen 在子会话已作废时视为收起，再次展开会重新读取。
func (d *sidebar) sessionOpen(ref desk.SessionRef) bool {
	state := d.s.catalog.child(ref).Get()
	return d.openSessions.Has(ref) && (state.Initialized || state.Loading || state.Failed)
}

func (d *sidebar) startSelecting(ref desk.SessionRef) {
	d.selected.Replace(ref)
	d.selecting.Set(true)
}

func (d *sidebar) stopSelecting() {
	d.selecting.Set(false)
	d.selected.Clear()
}

// chosen 是多选中仍可删除的会话。
func (d *sidebar) chosen() []desk.Session {
	deletions := d.deletions.Get()
	var chosen []desk.Session
	for _, session := range d.s.catalog.sessions.Get() {
		if d.selected.Has(session.Ref()) && deletions[session.Ref()] == 0 {
			chosen = append(chosen, session)
		}
	}
	return chosen
}

func (d *sidebar) markDeletion(refs []desk.SessionRef, phase deletion) {
	next := map[desk.SessionRef]deletion{}
	for ref, known := range d.deletions.Peek() {
		next[ref] = known
	}
	for _, ref := range refs {
		if phase == 0 {
			delete(next, ref)
		} else {
			next[ref] = phase
		}
	}
	d.deletions.Set(next)
}

// deleteSessions 删除会话。confirm 为真时先由系统弹窗确认；被删的行淡出后其余行再补位，失败的行恢复原样。
func (d *sidebar) deleteSessions(sessions []desk.Session, confirm bool) {
	var targets []desk.Session
	var refs []desk.SessionRef
	for _, session := range sessions {
		if d.deletions.Peek()[session.Ref()] == 0 {
			targets, refs = append(targets, session), append(refs, session.Ref())
		}
	}
	if len(refs) == 0 {
		return
	}
	s := d.s
	d.deleteError.Set("")
	d.markDeletion(refs, deleteWaiting)
	done := func(result desk.DeleteResult, err error) {
		d.arm()
		d.markDeletion(refs, 0)
		if err != nil {
			d.deleteError.Set(err.Error())
			return
		}
		s.sessionsDeleted(targets, result)
		for _, ref := range result.Deleted {
			d.selected.Delete(ref)
		}
		if d.selected.PeekLen() == 0 {
			d.selecting.Set(false)
		}
	}
	s.client.Invoke(func(confirmed bool, err error) {
		if err != nil || !confirmed {
			d.markDeletion(refs, 0)
			if err != nil {
				d.deleteError.Set(err.Error())
			}
			return
		}
		// 动画和删除同时进行，两者都结束后再从列表移除。
		gone, answered := false, func() {}
		finish := func() {
			d.arm()
			d.markDeletion(refs, deleteHidden)
			gone = true
			answered()
		}
		if d.layout.after == nil {
			finish()
		} else {
			d.markDeletion(refs, deleteExiting)
			d.layout.after(160*time.Millisecond, finish)
		}
		s.client.Invoke(func(result desk.DeleteResult, err error) {
			answered = func() { done(result, err) }
			if gone {
				answered()
			}
		}, "deleteSessions", refs)
	}, "confirmSessionDeletion", refs, confirm)
}

// moveProject 把拖动的项目放到目标前后，分区之外的项目位置不变。
func (d *sidebar) moveProject(source draggedProject, target string, after bool) {
	section := ui.Untrack(func() []string { return d.section(source.Section == "pinned") })
	order := ui.Untrack(func() []string { return d.tree.Get().order })
	next := reorder(order, section, source.ID, target, after)
	if slices.Equal(next, order) {
		return
	}
	d.arm()
	d.setSort("manual")
	d.s.ReorderProjects(next)
}

func reorder(all, section []string, source, target string, after bool) []string {
	if source == target || !slices.Contains(section, source) || !slices.Contains(section, target) {
		return all
	}
	moved := slices.DeleteFunc(slices.Clone(section), func(id string) bool { return id == source })
	at := slices.Index(moved, target)
	if after {
		at++
	}
	moved = slices.Insert(moved, at, source)
	next := slices.Clone(all)
	for i, id := range next {
		if slices.Contains(section, id) {
			next[i], moved = moved[0], moved[1:]
		}
	}
	return next
}

// personalActive 在查看个人助手项目或当前主对话时为真。
func (d *sidebar) personalActive() bool {
	at := d.s.active()
	if main := d.s.personalMain.Get(); main.SessionID != "" && main == at {
		return true
	}
	for _, project := range d.s.catalog.projects.Get() {
		if project.ID == at.ProjectID {
			return project.Path == d.s.personalPath && project.Path != ""
		}
	}
	return false
}

func sameSession(a, b desk.Session) bool { return reflect.DeepEqual(a, b) }

// sessionAge 是侧栏右侧的紧凑相对时间。
func sessionAge(updatedAt string, now time.Time) string {
	at, err := time.Parse(time.RFC3339, updatedAt)
	if err != nil {
		return ""
	}
	minutes := int(max(now.Sub(at), 0).Minutes())
	days := minutes / 60 / 24
	switch {
	case minutes < 1:
		return "刚刚"
	case minutes < 60:
		return fmt.Sprintf("%dm", minutes)
	case days < 1:
		return fmt.Sprintf("%dh", minutes/60)
	case days < 7:
		return fmt.Sprintf("%dd", days)
	case days < 30:
		return fmt.Sprintf("%dw", days/7)
	case days < 365:
		return fmt.Sprintf("%dmo", days/30)
	}
	return fmt.Sprintf("%dy", days/365)
}

// fullTime 是悬停时显示的完整时间。
func fullTime(value string) string {
	at, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return "未知时间"
	}
	return at.Local().Format("2006年1月2日 15:04")
}

func sessionTitle(session desk.Session) string {
	return firstOf(session.Title, session.FirstUserMessage, "新对话")
}
