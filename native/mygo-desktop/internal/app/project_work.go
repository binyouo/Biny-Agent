package app

import (
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

const (
	workPollActive = 2 * time.Second
	workPollIdle   = 30 * time.Second
	workSettle     = 400 * time.Millisecond
)

// projectSummary 是侧栏里一个项目那一行的内容，与 DesktopProjectWork.ts 一致。
//
// Name 是手动新建项目时起的名字；为空说明它只是一个目录，没有项目对话。
type projectSummary struct {
	ProjectID, Name, MainSessionID, Line string
	Pinned                               bool
	Working, Attention                   int
	Needs                                []workNeed
	// Open 是还没了结的事，列在侧栏的项目下面。
	Open []workNeed
}

// workNeed 是停在你这里的一件事；Key 不变就是同一次，只提醒一回。
//
// PR 是 PR 上要你定的那一类，没有时为空。
type workNeed struct{ Key, WorkID, Title, Status, PR string }

// workItem 是项目里的一件事，字段含义见 runtime/projectWork.ts。
type workItem struct {
	WorkID, Title, Mode, Status, SessionID, Branch, Progress, Result, Reason string
	Requests                                                                 []workRequest
	CreatedAt, UpdatedAt, EndedAt, MergedAt                                  time.Time
	// Model 是派出时指定的模型别名，跟随当前选的时为空。
	Model string
	// Then 是做完以后你还要做的事。
	Then string
	// Key 是这一次停在你这里的编号，不等你时为空。
	Key string
	// Approval 和 Question 是正在等的请求。
	Approval *Permission
	Question *workQuestion
	// PR 是它开的 PR；Fixing 表示正在自己修它的检查。
	PR     *workPR
	Fixing *struct{ Status string }
}

// workPR 的字段含义见 runtime/projectPullRequest.ts。
type workPR struct {
	URL, State, Checks   string
	Number               int
	Conflict, Unreadable bool
	Note                 *struct{ Kind, Text string }
}

var prNotes = map[string]string{"checks": "检查没过", "conflict": "有冲突", "comments": "有新评论"}

func (p workPR) name() string { return "PR #" + strconv.Itoa(p.Number) }

// status 是 PR 现在的样子；没有检查的只写开着。
func (p workPR) status() string {
	switch {
	case p.State == "merged":
		return "已合并"
	case p.State == "closed":
		return "已关闭"
	case p.Unreadable:
		return "读不到状态"
	case p.Conflict:
		return "有冲突"
	}
	return firstOf(map[string]string{"pending": "检查中", "passed": "检查通过", "failed": "检查没过"}[p.Checks], "开着")
}

// note 是 PR 上等你定的那件事，没有时为空。
func (w workItem) note() string {
	if w.Status != "review" || w.PR == nil || w.PR.Note == nil {
		return ""
	}
	return w.PR.Note.Text
}

type workQuestion struct {
	RunID, ToolCallID string
	Input             struct{ Questions []QuestionItem }
}

type workRequest struct {
	Text  string
	At    time.Time
	Files []string
}

func (w workItem) active() bool {
	return slices.Contains([]string{"queued", "running", "waiting"}, w.Status)
}

// needsYou 表示这件事停在你这里。
func (w workItem) needsYou() bool {
	return slices.Contains([]string{"waiting", "failed", "interrupted", "review"}, w.Status)
}

// state 是卡片右侧的状态。
func (w workItem) state() string {
	switch w.Status {
	case "queued":
		return "排队"
	case "running":
		if w.Fixing != nil {
			return "在修检查"
		}
		return "在做"
	case "waiting":
		switch {
		case w.Approval != nil:
			return "等你同意"
		case w.Question != nil:
			return "等你选"
		}
		return "等你定"
	case "review":
		if w.note() != "" {
			return "PR " + prNotes[w.PR.Note.Kind]
		}
		return "等你看"
	case "failed":
		return "没做完"
	case "interrupted":
		return "中断了"
	case "cancelled":
		return "停下了"
	}
	if !w.MergedAt.IsZero() {
		return "已合并"
	}
	return "做完了"
}

// now 是卡片上的一句话：正在做什么、在等什么，或者结果的第一句。
func (w workItem) now() string {
	switch w.Status {
	case "queued":
		return "前面的做完就开始"
	case "running":
		return firstOf(w.Progress, "刚开始")
	case "waiting":
		return firstOf(w.Progress, "有一步要你同意")
	case "failed", "interrupted":
		return firstLine(firstOf(w.Reason, w.Result))
	}
	if note := w.note(); note != "" {
		return strings.ReplaceAll(note, "\n", " ")
	}
	return firstLine(w.Result)
}

func firstLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return strings.TrimSpace(strings.NewReplacer("**", "", "`", "").Replace(strings.TrimLeft(line, "#>-* ")))
}

// projectWork 是各项目的概况和当前项目里的事。记录由后台写，这里只读取和转交动作。
type projectWork struct {
	s        *Store
	overview *ui.Signal[map[string]projectSummary]
	// known 表示已经读过一次 overview，读取失败也算。
	known *ui.Signal[bool]
	items *ui.Signal[[]workItem]
	// scope 是 items 所属的项目。
	scope string
	// selected 是右侧展开的那件事，输入框里的话直接交给它。
	selected *ui.Signal[string]
	// panel 表示右侧列出项目里的事；选中一件时不看它。
	panel *ui.Signal[bool]
	// wanted 是从侧栏点进另一个项目时要展开的那件事。
	wanted   desk.SessionRef
	failure  *ui.Signal[string]
	acting   *ui.Signal[bool]
	needs    *workNeeds
	loading  bool
	again    bool
	schedule func()
}

func newProjectWork(s *Store) *projectWork {
	w := &projectWork{
		s:        s,
		known:    ui.NewSignal(false),
		overview: ui.NewSignalFunc(map[string]projectSummary{}, func(a, b map[string]projectSummary) bool { return reflect.DeepEqual(a, b) }),
		items:    ui.NewSignalFunc[[]workItem](nil, func(a, b []workItem) bool { return reflect.DeepEqual(a, b) }),
		selected: ui.NewSignal(""), panel: ui.NewSignal(false), failure: ui.NewSignal(""), acting: ui.NewSignal(false), schedule: func() {},
	}
	w.needs = newWorkNeeds(w)
	return w
}

// mount 随主窗口读取进展：有事在做时每两秒一次，平时靠侧栏推送，外加较慢的兜底。
func (w *projectWork) mount() {
	c := ui.Current()
	var settle, poll func()
	var tick func(wait time.Duration)
	tick = func(wait time.Duration) {
		stop(&poll)
		poll = c.After(wait, func() { w.refresh(); tick(wait) })
	}
	ui.Watch(w.busy, func(busy, _ bool) {
		if busy {
			tick(workPollActive)
		} else {
			tick(workPollIdle)
		}
	})
	// 侧栏推送包含后台回合的开始和结束，连续推送只读一次。
	w.schedule = func() {
		stop(&settle)
		settle = c.After(workSettle, func() { settle = nil; w.refresh() })
	}
	ui.Watch(w.s.project.Get, func(project, _ string) {
		if project != w.scope {
			w.scope = project
			w.items.Set(nil)
			w.selected.Set("")
			if w.wanted.ProjectID == project {
				w.selected.Set(w.wanted.SessionID)
			}
			w.wanted = desk.SessionRef{}
			w.failure.Set("")
		}
		w.refresh()
	})
	w.needs.mount()
	ui.OnCleanup(func() {
		stop(&settle)
		stop(&poll)
		w.schedule = func() {}
	})
}

func (w *projectWork) busy() bool {
	for _, project := range w.overview.Get() {
		if project.Working > 0 {
			return true
		}
	}
	return slices.ContainsFunc(w.items.Get(), workItem.active)
}

func (w *projectWork) refresh() {
	s := w.s
	if s.phase.Peek() != bridge.Ready {
		return
	}
	if w.loading {
		w.again = true
		return
	}
	w.loading = true
	waiting := 1
	done := func() {
		if waiting--; waiting > 0 {
			return
		}
		w.loading = false
		if w.again {
			w.again = false
			w.refresh()
		}
	}
	project := w.scope
	if project != "" {
		waiting++
		s.client.Invoke(func(result struct {
			MainSessionID string
			Items         []workItem
		}, err error) {
			if err == nil && project == w.scope {
				w.items.Set(result.Items)
			}
			done()
		}, "projectWork", project)
	}
	s.client.Invoke(func(list []projectSummary, err error) {
		// 读不到时保留上次的内容，下一次轮询再试。
		if err == nil {
			next := map[string]projectSummary{}
			for _, project := range list {
				next[project.ProjectID] = project
			}
			w.overview.Set(next)
			w.needs.remind(list)
		}
		w.known.Set(true)
		done()
	}, "projectWorkOverview")
}

func (w *projectWork) item(id string) *workItem {
	return w.find(func(item workItem) bool { return id != "" && item.WorkID == id })
}

// ofSession 是当前项目里在这个会话中做的事。
func (w *projectWork) ofSession(session string) *workItem {
	return w.find(func(item workItem) bool { return session != "" && item.SessionID == session })
}

func (w *projectWork) find(match func(workItem) bool) *workItem {
	items := w.items.Get()
	if at := slices.IndexFunc(items, match); at >= 0 {
		return &items[at]
	}
	return nil
}

// target 是项目对话里的话要直接交给的那件事。
func (w *projectWork) target() *workItem {
	if !w.s.viewingProjectMain() {
		return nil
	}
	return w.item(w.selected.Get())
}

func (w *projectWork) toggle(id string) {
	w.failure.Set("")
	if w.selected.Peek() == id {
		w.selected.Set("")
		return
	}
	w.selected.Set(id)
	w.s.panels.Close()
	w.s.focusComposer()
}

// act 停下、收下、合并一件事，或让它处理 PR 上等你定的。
func (w *projectWork) act(item workItem, action string) {
	w.run(item, func(done func(any, error)) { w.s.client.Invoke(done, "projectWorkAct", w.scope, item.WorkID, action) })
}

// resume 让停下来的事接着做。
func (w *projectWork) resume(item workItem) {
	w.run(item, func(done func(any, error)) {
		w.s.client.Invoke(done, "projectWorkMessage", w.scope, item.WorkID, "接着做。", []Attachment{})
	})
}

func (w *projectWork) run(item workItem, call func(done func(any, error))) {
	if w.acting.Peek() {
		return
	}
	selected := w.selected.Peek()
	w.acting.Set(true)
	w.failure.Set("")
	call(func(_ any, err error) {
		w.acting.Set(false)
		if err != nil {
			if w.selected.Peek() == selected {
				w.failure.Set(err.Error())
			} else {
				w.s.fail(err)
			}
		} else {
			w.needs.settle(item.Key)
		}
		w.refresh()
	})
}

// open 打开做这件事的完整对话。
func (w *projectWork) open(item workItem) {
	if item.SessionID != "" {
		w.s.OpenSession(desk.SessionRef{ProjectID: w.scope, SessionID: item.SessionID})
	}
}

// isProjectMain 表示这个会话是某个项目的固定对话。
func (s *Store) isProjectMain(ref desk.SessionRef) bool {
	return ref.SessionID != "" && s.work.overview.Get()[ref.ProjectID].MainSessionID == ref.SessionID
}

// inProject 表示这个位置在项目里：项目对话，或它派出的一件事。
func (s *Store) inProject(ref desk.SessionRef) bool {
	return s.isProjectMain(ref) || ref.ProjectID == s.project.Get() && s.work.ofSession(ref.SessionID) != nil
}

func (s *Store) viewingProjectMain() bool {
	return s.isProjectMain(desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()})
}

func (s *Store) isPersonalProject(id string) bool {
	project, ok := s.catalog.project(id)
	return ok && project.Path == s.personalPath && project.Path != ""
}

// OpenProjectMain 打开项目的固定对话；fresh 时另起一个，原来的收进目录。没有新建成项目的目录不会因此多出一个。
func (s *Store) OpenProjectMain(id string, fresh bool) {
	if s.isPersonalProject(id) {
		s.OpenPersonal()
		return
	}
	if project, ok := s.catalog.project(id); ok && project.Missing {
		s.selectProject(id, nil)
		return
	}
	s.openMain(id, "projectMain", id, fresh)
}

// openMain 向后台要项目对话，再打开它。
func (s *Store) openMain(id, method string, args ...any) {
	// 切换期间继续显示原来的内容；没有内容可显示时提示正在恢复。
	nav := s.begin(desk.SessionRef{ProjectID: id, SessionID: s.work.overview.Peek()[id].MainSessionID})
	s.loading.Set(len(s.rows.Peek()) == 0)
	s.client.Invoke(func(main desk.SessionRef, err error) {
		if nav != s.nav {
			return
		}
		if err != nil || main.SessionID == "" {
			s.finish(nav)
			if err != nil {
				s.fail(err)
			}
			return
		}
		// 先指向要打开的对话再记下它，中间不退回原来的会话，侧栏不会因此展开目录。
		s.pending.Set(main)
		s.work.patch(id, func(summary *projectSummary) { summary.MainSessionID = main.SessionID })
		s.OpenSession(main)
		s.work.refresh()
		s.catalog.Refresh(id, "", main.SessionID)
		s.FocusInput()
	}, method, args...)
}

// create 把一个目录新建成项目并打开它的对话。
func (w *projectWork) create(id, name string, done func(error)) {
	s := w.s
	s.client.Invoke(func(main desk.SessionRef, err error) {
		if err == nil {
			w.patch(id, func(summary *projectSummary) {
				if summary.Name == "" {
					summary.Name, summary.Pinned = name, true
				}
				summary.MainSessionID = main.SessionID
			})
			s.side.unfold("pinned")
			s.OpenProjectMain(id, false)
			w.refresh()
		}
		done(err)
	}, "projectMainCreate", id, name)
}

// update 改项目的名字或置顶，成功后先更新这一行。
func (w *projectWork) update(id string, change params, done func(error)) {
	w.s.client.Invoke(func(_ any, err error) {
		if err == nil {
			w.patch(id, func(summary *projectSummary) {
				if name, ok := change["name"].(string); ok {
					summary.Name = name
				}
				if pinned, ok := change["pinned"].(bool); ok {
					summary.Pinned = pinned
				}
			})
		}
		if err != nil || change["name"] != nil {
			done(err)
		}
	}, "projectMainUpdate", id, change)
}

// remove 只移除项目，目录和会话都留着。正看着它时回到这个目录的新任务页。
func (w *projectWork) remove(id string) {
	s := w.s
	s.client.Invoke(func(_ any, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		inside := ui.Untrack(func() bool { return s.inProject(s.active()) }) && s.active().ProjectID == id
		w.patch(id, func(summary *projectSummary) { *summary = projectSummary{ProjectID: id} })
		if inside {
			s.NewTask(id, true, false)
		}
		s.catalog.Refresh(id, "")
		w.refresh()
	}, "projectMainRemove", id)
}

func (w *projectWork) patch(id string, change func(*projectSummary)) {
	next := maps.Clone(w.overview.Peek())
	summary := next[id]
	summary.ProjectID = id
	change(&summary)
	next[id] = summary
	w.overview.Set(next)
}

// sendToWork 把项目对话里的话直接交给选中的那件事，它回到自己的会话里接着做。
func (c *Composer) sendToWork(work workItem, item outgoing) {
	s := c.s
	switch {
	case s.phase.Peek() != bridge.Ready:
		s.warn("后台尚未就绪，内容已保留。")
		return
	case item.Text == "" || c.working.Peek() || len(c.uploads.Peek()) > 0:
		return
	}
	c.working.Set(true)
	c.failure.Set("")
	c.draft.reset(draftText{})
	c.files.Set(nil)
	s.client.Invoke(func(_ any, err error) {
		c.working.Set(false)
		if err != nil {
			c.reject(item)
			c.fail(err)
		}
		s.work.refresh()
		s.refocus()
	}, "projectWorkMessage", c.projectID, work.WorkID, item.Text, append([]Attachment{}, item.Attachments...))
}
