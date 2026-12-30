package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

// 与 runtime/personalOverview.ts 一致，沿用桌面端汇总和权限检查。
type personalOverview struct {
	Approvals []personalApproval
	Runs      []personalRun
	Routines  []personalRoutine
	Sessions  []struct {
		ProjectID, SessionID, Title string
		StartedAt                   time.Time
	}
}

type personalApproval struct {
	ProjectID, SessionID, RequestID, Title, Detail, Preview, Source string
	NeedsConfirmation                                               bool
}

type personalRun struct {
	ID, Kind, Title, Status, Summary, ProjectID, SessionID string
	Quiet, Told                                            bool
	StartedAt, EndedAt                                     time.Time
	CostUSD                                                *float64
}

type personalRoutine struct {
	ProjectID, AutomationID, Name, ScheduleText, EndText, Status, Prompt string
	NextFireAt, LastFireAt                                               time.Time
	CheckIn, Once                                                        bool
	Source                                                               *struct {
		CreatedAt       time.Time
		SessionID, Text string
	}
	Runs []personalRun
}

type routineKey struct{ project, id string }

func (r personalRoutine) key() routineKey { return routineKey{r.ProjectID, r.AutomationID} }

// personalView 是右侧那一栏正在显示的内容：空值是今天的安排，runs 是全部后台运行，routine 是一项的详情。
type personalView struct {
	kind    string
	routine routineKey
}

type personalUI struct {
	s        *Store
	c        *ui.Context
	ref      desk.SessionRef
	view     *ui.Signal[personalView]
	over     *ui.Signal[bool]
	data     *ui.Signal[*personalOverview]
	failure  *ui.Signal[string]
	busy     *ui.Signal[bool]
	notes    *personalNotes
	crossing *crossing
	seq      int
	schedule func()
}

func (s *Store) viewingMain() bool {
	main := s.personalMain.Get()
	return main.SessionID != "" && main.ProjectID == s.project.Get() && main.SessionID == s.session.Get()
}

func (s *Store) mountPersonal() {
	c := ui.Current()
	ui.Watch(func() desk.SessionRef {
		if s.viewingMain() {
			return s.personalMain.Get()
		}
		return desk.SessionRef{}
	}, func(ref, _ desk.SessionRef) {
		if ref.SessionID == "" {
			return
		}
		p := &personalUI{s: s, c: c, ref: ref, view: ui.NewSignal(personalView{}), over: ui.NewSignal(false), notes: newPersonalNotes(), data: ui.NewSignal[*personalOverview](nil), failure: ui.NewSignal(""), busy: ui.NewSignal(false)}
		p.crossing = newCrossing(p)
		s.personal.Set(p)
		// 侧栏推送包含后台回合开始、结束和授权变化。连续推送只读一次。
		var settle, cancel func()
		p.schedule = func() {
			if settle != nil {
				settle()
			}
			settle = c.After(800*time.Millisecond, p.refresh)
		}
		var poll func()
		poll = func() { p.refresh(); cancel = c.After(30*time.Second, poll) }
		poll()
		ui.OnCleanup(func() {
			cancel()
			if settle != nil {
				settle()
			}
			p.crossing.flush()
			s.personal.Set(nil)
		})
	})
}

func (p *personalUI) current() bool {
	return p.s.personal.Peek() == p && p.s.here() == p.ref && p.s.personalMain.Peek() == p.ref
}

func (p *personalUI) refresh() { p.load("") }

func (p *personalUI) load(actionError string) {
	if !p.current() || p.busy.Peek() {
		return
	}
	p.seq++
	seq := p.seq
	p.s.client.Invoke(func(data personalOverview, err error) {
		if !p.current() || seq != p.seq {
			return
		}
		if err != nil {
			p.failure.Set(err.Error())
			return
		}
		p.data.Set(&data)
		p.failure.Set(actionError)
	}, "personalOverview")
}

func (p *personalUI) act(action params, done func()) {
	if !p.current() || p.busy.Peek() {
		return
	}
	p.seq++
	p.busy.Set(true)
	p.failure.Set("")
	p.s.client.Invoke(func(_ any, err error) {
		if !p.current() {
			return
		}
		p.busy.Set(false)
		if err != nil {
			p.failure.Set(err.Error())
			p.load(err.Error())
			return
		}
		if done != nil {
			done()
		}
		p.refresh()
	}, "personalAction", action)
}

// openSource 从对话里的一条后台结论打开右侧的详情：例行任务显示它自己，后台运行和已删除的例行任务显示全部运行。
func (p *personalUI) openSource(source, id string) {
	if o := p.data.Peek(); o != nil && source == "routine" {
		for _, r := range o.Routines {
			if r.AutomationID == id {
				p.show(personalView{kind: "routine", routine: r.key()})
				return
			}
		}
	}
	p.show(personalView{kind: "runs"})
}

// show 把右侧换成 view，收着的也打开；工具面板占着位置时让它收起。
func (p *personalUI) show(view personalView) {
	p.view.Set(view)
	p.s.panels.Close()
	p.showRail(true)
}

func (p *personalUI) open(project, session string) {
	if project != "" && session != "" {
		p.s.OpenSession(desk.SessionRef{ProjectID: project, SessionID: session})
	}
}

func (s *Store) sessionOpenParams(ref desk.SessionRef) params {
	in := params{"projectId": ref.ProjectID, "sessionId": ref.SessionID}
	if ref.SessionID != "" && ref == s.personalMain.Peek() || ui.Untrack(func() bool { return s.isProjectMain(ref) }) {
		in["paged"] = true
	}
	if s.quick != nil {
		in["window"] = "quick"
	}
	return in
}

func personalDay(at, now time.Time) string {
	day := at.In(now.Location()).Format(time.DateOnly)
	switch day {
	case now.Format(time.DateOnly):
		return "今天"
	case now.AddDate(0, 0, -1).Format(time.DateOnly):
		return "昨天"
	}
	return "更早"
}

func personalClock(at time.Time) string {
	if at.IsZero() {
		return ""
	}
	t := at.Local()
	return fmt.Sprintf("%d:%02d", t.Hour(), t.Minute())
}

func personalWhen(at, now time.Time) string {
	if at.IsZero() {
		return ""
	}
	day := personalDay(at, now)
	if day == "更早" {
		day = at.Local().Format("1/2")
	}
	return day + " " + personalClock(at)
}

func personalCost(cost *float64) string {
	if cost == nil {
		return ""
	}
	if *cost < 0.1 {
		return fmt.Sprintf("$%.3f", *cost)
	}
	return fmt.Sprintf("$%.2f", *cost)
}

func personalJoin(parts ...string) string {
	var out []string
	for _, part := range parts {
		if part != "" {
			out = append(out, part)
		}
	}
	return strings.Join(out, " · ")
}

func (r personalRun) active() bool { return r.Status == "running" || r.Status == "waiting" }
func (r personalRun) when() time.Time {
	if !r.active() && !r.EndedAt.IsZero() {
		return r.EndedAt
	}
	return r.StartedAt
}

func (r personalRun) ago(now time.Time) string {
	minutes := max(0, int(now.Sub(r.when()).Round(time.Minute)/time.Minute))
	text := "不到 1 分钟"
	switch {
	case minutes >= 1440:
		text = fmt.Sprintf("%d 天", (minutes+720)/1440)
	case minutes >= 60:
		text = fmt.Sprintf("%d 小时", (minutes+30)/60)
	case minutes > 0:
		text = fmt.Sprintf("%d 分钟", minutes)
	}
	if !r.active() {
		text += "前"
	}
	return text
}

func (r personalRoutine) next(now time.Time) string {
	if r.Status == "paused" {
		return "已暂停"
	}
	if r.Status != "active" {
		return "已结束"
	}
	if r.NextFireAt.IsZero() {
		return ""
	}
	next := r.NextFireAt.Local()
	switch next.Format(time.DateOnly) {
	case now.Format(time.DateOnly):
		return "下次 " + personalClock(next)
	case now.AddDate(0, 0, 1).Format(time.DateOnly):
		return "下次明天 " + personalClock(next)
	}
	return next.Format("下次 1 月 2 日 ") + personalClock(next)
}

// failed 是今天没做成的后台运行，要你看一眼。
func (o *personalOverview) failed(now time.Time) []personalRun {
	var runs []personalRun
	for _, r := range o.Runs {
		if r.Status == "failed" && personalDay(r.when(), now) == "今天" {
			runs = append(runs, r)
		}
	}
	return runs
}

func (o *personalOverview) attention(now time.Time) int {
	return len(o.Approvals) + len(o.failed(now))
}

func (r personalRoutine) running() bool { return r.Status == "active" || r.Status == "paused" }

// due 是只做一次的提醒的时间，「今天 18:00」「明天 9:00」「1 月 7 日 9:00」。
func (r personalRoutine) due(now time.Time) string {
	if r.NextFireAt.IsZero() {
		return r.ScheduleText
	}
	at := r.NextFireAt.Local()
	switch at.Format(time.DateOnly) {
	case now.Format(time.DateOnly):
		return "今天 " + personalClock(at)
	case now.AddDate(0, 0, 1).Format(time.DateOnly):
		return "明天 " + personalClock(at)
	}
	return at.Format("1 月 2 日 ") + personalClock(at)
}
