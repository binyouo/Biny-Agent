package app

import (
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// gitChanges 是会话所在目录还没有交付的改动。
type gitChanges struct {
	Branch                                   string
	Files, Added, Removed, Unpushed, Commits int
	HasRemote, OnDefault                     bool
}

type pullCheck struct {
	Name, State, URL string
	Seconds          int
}

type pullRequest struct {
	Number                                                     int
	URL, Repository, State, Mergeable, Gate, Review, CI, Title string
	Draft                                                      bool
	Checks                                                     []pullCheck
}

// passed 是已经得出结论且没有失败的检查数，跳过的也算完成。
func (p pullRequest) passed() int {
	count := 0
	for _, check := range p.Checks {
		if check.State == "passed" || check.State == "skipped" {
			count++
		}
	}
	return count
}

func (p pullRequest) mergeable() bool {
	return p.State == "open" && !p.Draft && p.Mergeable == "yes" && p.Gate == "open" && p.Review == "" && (p.CI == "passed" || p.CI == "none")
}

type pullLookup struct {
	Status, Reason, Message string
	Pull                    pullRequest
}

type deliveryOptions struct {
	FixCI            bool   `json:"fixCi"`
	ResolveConflicts bool   `json:"resolveConflicts"`
	Merge            bool   `json:"merge"`
	Method           string `json:"method"`
}

type deliveryStep struct {
	Step, State string
	Attempt     int
	At          int64
}

// autoDelivery 是后台正在推进的自动交付。
type autoDelivery struct {
	Options deliveryOptions
	Status  struct {
		State, Step, For, Reason, Message string
		Attempt                           int
	}
	Pull  int
	Steps []deliveryStep
}

func (a *autoDelivery) stalled() bool { return a != nil && a.Status.State == "stalled" }
func (a *autoDelivery) working() bool { return a != nil && a.Status.State != "stalled" }

const (
	deliveryPoll     = time.Minute
	deliveryPollFast = 20 * time.Second
)

// deliverySnapshot 是一个会话最近一次读到的内容，切回会话时先显示它再更新。
type deliverySnapshot struct {
	changes *gitChanges
	pull    pullLookup
	auto    *autoDelivery
}

// deliveryView 是输入框上方的改动、PR 和自动交付。只跟随正在看的会话。
type deliveryView struct {
	s       *Store
	changes *ui.Signal[*gitChanges]
	pull    *ui.Signal[pullLookup]
	auto    *ui.Signal[*autoDelivery]
	open    *ui.Signal[bool]
	busy    *ui.Signal[bool]
	editing *ui.Signal[bool]
	failure *ui.Signal[string]
	options *ui.Signal[deliveryOptions]
	known   map[desk.SessionRef]deliverySnapshot
	seq     int
	// cancel 取消下一次定时读取，只在界面显示期间有值。
	cancel func()
	after  func(time.Duration, func()) func()
	active func() bool
}

func newDeliveryView(s *Store) *deliveryView {
	return &deliveryView{
		s: s, changes: ui.NewSignal[*gitChanges](nil), pull: ui.NewSignalFunc(pullLookup{}, nil), auto: ui.NewSignal[*autoDelivery](nil),
		open: ui.NewSignal(false), busy: ui.NewSignal(false), editing: ui.NewSignal(false), failure: ui.NewSignal(""),
		options: ui.NewSignal(deliveryOptions{FixCI: true, ResolveConflicts: true, Merge: true, Method: "auto"}),
		known:   map[desk.SessionRef]deliverySnapshot{},
	}
}

// mount 在会话切换、回合结束、窗口回到前台和定时到点时重新读取。
func (d *deliveryView) mount() {
	s, c := d.s, ui.Current()
	d.after, d.active = c.After, func() bool { return ui.Untrack(c.WindowActive().Get) }
	ui.OnCleanup(func() {
		d.seq++
		if d.cancel != nil {
			d.cancel()
		}
		d.cancel, d.after = nil, nil
	})
	type place struct {
		desk.SessionRef
		draft string
	}
	ui.Watch(func() place {
		return place{desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()}, s.draftProject.Get()}
	}, func(now, _ place) {
		known := d.known[now.SessionRef]
		d.changes.Set(known.changes)
		d.pull.Set(known.pull)
		d.auto.Set(known.auto)
		d.open.Set(false)
		d.refresh()
	})
	ui.Watch(func() bool { return s.state.Get().Busy }, func(busy, before bool) {
		if before && !busy {
			d.refresh()
		}
	})
	ui.Watch(func() string { return s.workspace.Get().Project.Branch }, func(branch, before string) {
		// 改动统计自己读到的新分支不必再读一次。
		if changes := d.changes.Peek(); before != "" && branch != before && (changes == nil || changes.Branch != branch) {
			d.pull.Set(pullLookup{})
			d.refresh()
		}
	})
	ui.Watch(c.WindowActive().Get, func(active, before bool) {
		if active && !before {
			d.refresh()
		}
	})
}

// refresh 先读本地改动，再读 PR。离开会话后到达的结果直接丢弃。
func (d *deliveryView) refresh() {
	d.seq++
	seq, ref := d.seq, d.s.here()
	if d.cancel != nil {
		d.cancel()
		d.cancel = nil
	}
	if d.after == nil || ref.ProjectID == "" {
		return
	}
	if ref.SessionID == "" {
		d.refreshDraft(seq, ref)
		return
	}
	in := params{"projectId": ref.ProjectID, "sessionId": ref.SessionID}
	stale := func() bool { return seq != d.seq || ref != d.s.here() }
	var auto struct{ Delivery *autoDelivery }
	d.s.call("delivery.read", in, &auto, func(err error) {
		if err == nil && !stale() {
			d.setAuto(ref, auto.Delivery)
		}
	})
	var local struct{ Changes *gitChanges }
	d.s.call("git.changes", in, &local, func(err error) {
		if stale() {
			return
		}
		if err != nil {
			d.schedule()
			return
		}
		d.changes.Set(local.Changes)
		d.remember(ref)
		if changes := local.Changes; changes != nil && !ui.Untrack(d.s.inWorktree) {
			d.s.gitStatusChanged(ref.ProjectID, changes.Branch, changes.Files > 0)
		}
		// 默认分支上没有要交付的 PR，不必联网。
		if changes := local.Changes; changes == nil || changes.Branch == "" || !changes.HasRemote || changes.OnDefault {
			d.pull.Set(pullLookup{})
			d.remember(ref)
			d.schedule()
			return
		}
		var pull pullLookup
		d.s.call("git.pull", in, &pull, func(err error) {
			if stale() {
				return
			}
			// 一时读不到时保留上次的 PR，避免网络抖动让信息条来回变化。
			if err == nil && (pull.Reason != "failed" || d.pull.Peek().Status == "") {
				d.pull.Set(pull)
				d.remember(ref)
			}
			d.schedule()
		})
	})
}

// refreshDraft 更新新任务页所选项目的分支。还没有会话，不读 PR。
func (d *deliveryView) refreshDraft(seq int, ref desk.SessionRef) {
	project := firstOf(d.s.draftProject.Peek(), ref.ProjectID)
	var local struct{ Changes *gitChanges }
	d.s.call("git.changes", params{"projectId": project}, &local, func(err error) {
		if seq != d.seq || ref != d.s.here() {
			return
		}
		if err == nil && local.Changes != nil {
			d.s.gitStatusChanged(project, local.Changes.Branch, local.Changes.Files > 0)
		}
		d.schedule()
	})
}

func (d *deliveryView) remember(ref desk.SessionRef) {
	d.known[ref] = deliverySnapshot{changes: d.changes.Peek(), pull: d.pull.Peek(), auto: d.auto.Peek()}
}

func (d *deliveryView) schedule() {
	if d.after == nil {
		return
	}
	delay := deliveryPoll
	if d.pull.Peek().Pull.CI == "running" || d.auto.Peek().working() {
		delay = deliveryPollFast
	}
	d.cancel = d.after(delay, func() {
		d.cancel = nil
		if d.active() {
			d.refresh()
		}
	})
}

func (d *deliveryView) setAuto(ref desk.SessionRef, auto *autoDelivery) {
	d.auto.Set(auto)
	if auto != nil {
		if !d.editing.Peek() {
			d.options.Set(auto.Options)
		}
	} else {
		d.editing.Set(false)
	}
	d.remember(ref)
}

// receive 处理后台推送的自动交付进展。
func (d *deliveryView) receive(ref desk.SessionRef, body json.RawMessage) {
	var event struct{ Delivery *autoDelivery }
	if json.Unmarshal(body, &event) != nil {
		return
	}
	if ref != d.s.here() {
		known := d.known[ref]
		known.auto = event.Delivery
		d.known[ref] = known
		return
	}
	d.setAuto(ref, event.Delivery)
	d.refresh()
}

// mutate 开启、修改或关闭自动交付。
func (d *deliveryView) mutate(op string, options *deliveryOptions) {
	if d.busy.Peek() {
		return
	}
	ref := d.s.here()
	in := params{"projectId": ref.ProjectID, "sessionId": ref.SessionID}
	if options != nil {
		in["options"] = *options
	}
	d.busy.Set(true)
	d.failure.Set("")
	d.s.call(op, in, nil, func(err error) {
		d.busy.Set(false)
		if err != nil {
			if ref == d.s.here() {
				d.failure.Set(err.Error())
			}
			return
		}
		if ref == d.s.here() {
			d.editing.Set(false)
			d.open.Set(false)
			d.refresh()
		}
	})
}

func (d *deliveryView) show() {
	d.failure.Set("")
	d.editing.Set(false)
	if auto := d.auto.Peek(); auto != nil {
		d.options.Set(auto.Options)
	}
	d.open.Set(true)
}

const (
	promptCommit = "提交未提交的改动，并推送当前分支。"
	promptCreate = "提交未提交的改动，推送当前分支，并为它创建 PR（非草稿）。"
)

// deliveryAction 是信息条右侧的主按钮。prompt 作为用户的消息发给 Biny，由它完成并沿用会话的权限。
type deliveryAction struct{ label, tip, prompt string }

func (d *deliveryView) target(pull pullRequest) string {
	return fmt.Sprintf("%s PR #%d", pull.Repository, pull.Number)
}

func (d *deliveryView) commitAction() deliveryAction {
	if changes := d.changes.Get(); changes != nil && !changes.HasRemote {
		return deliveryAction{"提交", "让 Biny 提交未提交的改动", "提交未提交的改动。"}
	}
	return deliveryAction{"提交并推送", "让 Biny 提交改动并推送当前分支", promptCommit}
}

func (d *deliveryView) mergeAction() deliveryAction {
	pull := d.pull.Get().Pull
	return deliveryAction{"合入 PR", "让 Biny 合入这个 PR", fmt.Sprintf("合入 %s：%s\n使用仓库默认方式。检查未通过或需要审查时不要合入，不要绕过保护规则。", d.target(pull), pull.URL)}
}

// pending 表示有还没提交或推送的改动。
func (d *deliveryView) pending() bool {
	changes := d.changes.Get()
	return changes != nil && (changes.Files > 0 || changes.Unpushed > 0)
}

// creatable 表示当前分支有改动，还没有打开的 PR，可以创建一个。
func (d *deliveryView) creatable() bool {
	changes, lookup := d.changes.Get(), d.pull.Get()
	return changes != nil && changes.Branch != "" && changes.HasRemote && !changes.OnDefault && (changes.Files > 0 || changes.Commits > 0) &&
		(lookup.Status == "none" || lookup.Status == "found" && lookup.Pull.State != "open")
}

// action 选出现在最该做的一件事，没有时返回空。自动交付期间由后台推进，不再给出按钮。
func (d *deliveryView) action() deliveryAction {
	if d.auto.Get().working() {
		return deliveryAction{}
	}
	if d.pending() {
		return d.commitAction()
	}
	if d.creatable() {
		return deliveryAction{"创建 PR", "让 Biny 为当前分支创建 PR", promptCreate}
	}
	lookup := d.pull.Get()
	pull := lookup.Pull
	switch {
	case lookup.Status != "found" || pull.State != "open":
	case pull.Draft:
		return deliveryAction{"标记可审阅", "让 Biny 把草稿 PR 标记为可审阅", fmt.Sprintf("把 %s 标记为可审阅：%s", d.target(pull), pull.URL)}
	case pull.Mergeable == "conflict":
		return deliveryAction{"解决冲突", "让 Biny 解决合并冲突", fmt.Sprintf("解决 %s 的合并冲突，并推送当前分支：%s", d.target(pull), pull.URL)}
	case pull.CI == "failed":
		return deliveryAction{"修复 CI", "让 Biny 修复未通过的检查", fmt.Sprintf("修复 %s 未通过的 CI 检查，并推送当前分支：%s", d.target(pull), pull.URL)}
	case pull.mergeable():
		return d.mergeAction()
	}
	return deliveryAction{}
}

// ask 把固定文字作为消息发出，输入框里的草稿保持不变。
func (d *deliveryView) ask(prompt string) { d.s.currentComposer().submit("", &prompt) }

// blocked 是暂时不能让 Biny 处理的原因。
func (d *deliveryView) blocked() string {
	state := d.s.state.Get()
	switch {
	case state.Busy:
		return "Biny 正在运行，结束后再操作"
	case state.Conflict != nil:
		return "会话已在另一个应用中打开"
	}
	return ""
}

func (a *autoDelivery) text(pull pullRequest) string {
	switch a.Status.State {
	case "stalled":
		return "等你处理"
	case "ready":
		return "可以合入"
	case "working":
		return stepLabel(a.Status.Step, a.Status.Attempt)
	}
	switch a.Status.For {
	case "ci":
		if len(pull.Checks) > 0 {
			return fmt.Sprintf("等待 CI %d/%d", pull.passed(), len(pull.Checks))
		}
		return "等待 CI"
	case "session":
		return "等当前回合结束"
	}
	return "等待 GitHub"
}

func stepLabel(step string, attempt int) string {
	label := map[string]string{"create": "创建 PR", "commit": "提交并推送", "ready": "标记可审阅", "conflicts": "解决冲突", "ci": "修复 CI", "merge": "合入"}[step]
	if step == "conflicts" || step == "ci" {
		return fmt.Sprintf("%s，第 %d 次", label, attempt)
	}
	return label
}

// checkDuration 是检查耗时，数字和单位之间不留空格。
func checkDuration(seconds int) string {
	switch {
	case seconds <= 0:
		return ""
	case seconds < 60:
		return fmt.Sprintf("%d秒", seconds)
	case seconds < 3600:
		return fmt.Sprintf("%d分%d秒", seconds/60, seconds%60)
	}
	return fmt.Sprintf("%d小时%d分", seconds/3600, seconds%3600/60)
}

func grouped(value int) string {
	text := strconv.Itoa(value)
	for at := len(text) - 3; at > 0; at -= 3 {
		text = text[:at] + "," + text[at:]
	}
	return text
}
