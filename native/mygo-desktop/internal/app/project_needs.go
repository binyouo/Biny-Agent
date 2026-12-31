package app

import (
	"slices"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// needSettle 是换上一件新的事之后数字键不起作用的时间，免得连按时顺手处理了下一件。
const needSettle = 600 * time.Millisecond

// workNeeds 把停在你这里的事放在输入框上方，一次一件：处理完自动换下一件，拿不准的可以先放一放。
type workNeeds struct {
	w *projectWork
	// current 是正在显示的那一件的 Key。显示期间不因为来了更急的事而换掉，免得按错。
	current *ui.Signal[string]
	// settled 是后台已经收下你的决定、记录还没更新的；later 是你先放着的。
	settled, later *ui.Set[string]
	// first 是从通知点进来、要先显示的那件事。
	first string
	// told 是提醒过的；第一次读到的只记下，不提醒。
	told   map[string]bool
	primed bool
	// active 是正在显示的那张卡片接受的数字键。
	active *needKeys
}

// needKeys 按数字键的顺序排列动作；刚换上来时 armed 为假。
type needKeys struct {
	run   []func()
	armed bool
}

func newWorkNeeds(w *projectWork) *workNeeds {
	return &workNeeds{w: w, current: ui.NewSignal(""), settled: ui.NewSet[string](), later: ui.NewSet[string](), told: map[string]bool{}}
}

var needOrder = []string{"waiting", "failed", "interrupted", "review"}

// open 是还等着你的事，先是卡住没法往下做的，同一类里先来的在前。
func (n *workNeeds) open() []workItem {
	var items []workItem
	for _, item := range n.w.items.Get() {
		if item.Key != "" && item.needsYou() && !n.settled.Has(item.Key) {
			items = append(items, item)
		}
	}
	slices.SortStableFunc(items, func(a, b workItem) int {
		if by := slices.Index(needOrder, a.Status) - slices.Index(needOrder, b.Status); by != 0 {
			return by
		}
		return a.UpdatedAt.Compare(b.UpdatedAt)
	})
	return items
}

// queue 去掉你先放着的。
func (n *workNeeds) queue() []workItem {
	return slices.DeleteFunc(n.open(), func(item workItem) bool { return n.later.Has(item.Key) })
}

func (n *workNeeds) mount() {
	ui.Watch(func() string {
		var keys []string
		for _, item := range n.queue() {
			keys = append(keys, item.Key)
		}
		return strings.Join(keys, "\n")
	}, func(_, _ string) { n.advance() })
}

func (n *workNeeds) advance() {
	queue := ui.Untrack(n.queue)
	if at := slices.IndexFunc(queue, func(item workItem) bool { return item.WorkID == n.first }); at >= 0 {
		n.first = ""
		n.current.Set(queue[at].Key)
		return
	}
	if slices.ContainsFunc(queue, func(item workItem) bool { return item.Key == n.current.Peek() }) {
		return
	}
	next := ""
	if len(queue) > 0 {
		next = queue[0].Key
	}
	n.w.failure.Set("")
	n.current.Set(next)
}

// settle 记下这一次已经处理，马上换下一件，不等记录更新。
func (n *workNeeds) settle(key string) {
	if key != "" {
		n.settled.Add(key)
	}
}

// show 从通知点进来：到那个项目的对话，把这件事放到最前面。
func (n *workNeeds) show(project, workID string) {
	n.first = workID
	n.later.Clear()
	n.w.selected.Set("")
	if n.w.s.project.Peek() == project && ui.Untrack(n.w.s.viewingProjectMain) {
		n.advance()
		return
	}
	n.w.s.OpenProjectMain(project, false)
}

// remind 对新停在你这里的事发系统通知：同一次只发一回，同时来的几件合成一条。
func (n *workNeeds) remind(projects []projectSummary) {
	for _, project := range projects {
		var fresh []workNeed
		for _, need := range project.Needs {
			if !n.told[need.Key] {
				n.told[need.Key] = true
				fresh = append(fresh, need)
			}
		}
		if !n.primed || len(fresh) == 0 {
			continue
		}
		known, _ := n.w.s.catalog.project(project.ProjectID)
		n.w.s.alert(firstOf(known.Name, "Biny"), needText(fresh), func() { n.show(project.ProjectID, fresh[0].WorkID) })
	}
	n.primed = true
}

func needText(needs []workNeed) string {
	if len(needs) == 1 {
		if note := prNotes[needs[0].PR]; note != "" && needs[0].Status == "review" {
			return "PR " + note + "：" + needs[0].Title
		}
		return map[string]string{"waiting": "等你定：", "failed": "没做完：", "interrupted": "中断了：", "review": "做完了，等你看："}[needs[0].Status] + needs[0].Title
	}
	titles := make([]string, len(needs))
	for i, need := range needs {
		titles[i] = need.Title
	}
	return strconv.Itoa(len(needs)) + " 件事等你处理：" + strings.Join(titles, "、")
}

// press 处理数字键；没有对应的动作时返回 false，让数字照常输入。
func (n *workNeeds) press(key int) bool {
	if n.active == nil || key > len(n.active.run) {
		return false
	}
	if n.active.armed && !n.w.acting.Peek() {
		n.active.run[key-1]()
	}
	return true
}

// asking 表示请求的内容已经读到，可以就地处理。
func (w workItem) asking() bool { return w.ask() != "" }

func (w workItem) ask() string {
	switch {
	case w.Status != "waiting":
		return ""
	case w.Approval != nil:
		return w.Approval.RequestID
	case w.Question != nil:
		return w.Question.ToolCallID
	}
	return ""
}

func (q workQuestion) card() Question {
	return Question{RunID: q.RunID, ToolCallID: q.ToolCallID, State: "pending", Questions: q.Input.Questions}
}

// ask 显示一件事在等你同意或回答的内容，和它自己会话里的卡片是同一份输入。返回数字键对应的动作。
func (w *projectWork) ask(item workItem, quick bool) []func() {
	at := desk.SessionRef{ProjectID: w.scope, SessionID: item.SessionID}
	settled := func() { w.needs.settle(item.Key); w.refresh() }
	// 两个都在等时先处理授权，和记录里的 waitingFor 一致。
	if item.Approval == nil {
		question := item.Question.card()
		w.s.questionForm(at, question).settled = settled
		w.s.questionBody(at, question, quick)
		if !quick || !question.singleChoice() {
			return nil
		}
		var keys []func()
		for i := range question.Questions[0].Options {
			keys = append(keys, func() { w.s.answerWith(at, question, i) })
		}
		return keys
	}
	permission := *item.Approval
	form := w.s.approvalForm(permission.RequestID)
	form.project, form.session, form.settled = at.ProjectID, at.SessionID, settled
	// 高风险的和要输入 yes 的只能点按钮，不给数字键。
	quick = quick && !permission.Critical && !permission.RequireFullYes
	w.s.permissionBody(permission, quick)
	if !quick {
		return nil
	}
	return []func(){func() { w.s.Resolve(permission, "once") }, func() { w.s.Resolve(permission, "deny") }}
}

// dock 只在项目对话里出现；右边展开了某件事时让给它，同样的按钮不出现两次。
func (n *workNeeds) dock() {
	w := n.w
	ui.DynamicOn(func() string {
		if !w.s.viewingProjectMain() || w.target() != nil {
			return "-"
		}
		return n.current.Get()
	}, func(key string) {
		if key == "-" {
			return
		}
		at := slices.IndexFunc(w.items.Peek(), func(item workItem) bool { return item.Key == key })
		if key == "" || at < 0 {
			n.waiting()
			return
		}
		n.card(w.items.Peek()[at].WorkID)
	})
}

// waiting 是你先放着的那些，全部放着时只留一行。
func (n *workNeeds) waiting() {
	count := func() int { return len(n.open()) }
	ui.Show(func() bool { return count() > 0 }, func() {
		label := func() string { return "还有 " + strconv.Itoa(count()) + " 件事等你" }
		ui.ButtonBase().Label(label).FocusRing(false).OnClick(func() { n.later.Clear() }).Style(
			st.Direction(st.Horizontal), st.AlignSelf(st.Start), st.Align(st.Center), st.Gap(6), st.Height(26), st.Padding(0, 8), st.Radius(8), kit.Font(12), st.TextColor(kit.Tertiary),
			st.Hover(st.Background(kit.HoverTint), st.TextColor(kit.Text)), kit.FocusRing, hoverFade,
		).Children(func() {
			ui.Box().AccessHidden(true).Style(st.Size(6), st.Radius(3), st.Background(kit.Amber))
			ui.Text(label).Style(st.NoWrap(true))
		})
	})
}

func (n *workNeeds) card(id string) {
	w, item := n.w, n.w.live(id)
	keys := &needKeys{}
	n.active = keys
	stop := ui.Current().After(needSettle, func() { keys.armed = true })
	ui.OnCleanup(func() {
		stop()
		if n.active == keys {
			n.active = nil
		}
	})
	ui.Column().Role(ui.RoleGroup).Label("等你处理").Style(cardStyle, st.Gap(10)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			workMark(item)
			ui.ButtonBase().Label(func() string { return "展开 " + item().Title }).Tooltip("看经过和完整结果").FocusRing(false).OnClick(func() { w.toggle(id) }).Style(
				kit.Grow, st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Height(26), st.Padding(0, 6), st.Margin(0, -6), st.Radius(7), st.Hover(st.Background(kit.HoverTint)), kit.FocusRing, hoverFade,
			).Children(func() {
				w.s.markTitle(ui.Text(func() string { return item().Title }).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(kit.SizeBody), st.FontWeight(st.Medium)))
				workState(item)
			})
			ui.Show(func() bool { return len(n.queue()) > 1 }, func() {
				ui.Text(func() string { return "还有 " + strconv.Itoa(len(n.queue())-1) + " 件" }).Style(kit.Font(12), st.TextColor(kit.Tertiary), st.NoWrap(true), st.NoShrink(true))
			})
			kit.GhostButton("稍后", func() { n.later.Add(ui.Untrack(item).Key) }).Tooltip("先放着，不影响它们等你")
		})
		type shape struct {
			workShape
			ask string
		}
		ui.DynamicOn(func() shape { return shape{item().shape(), item().ask()} }, func(now shape) {
			if now.asking {
				keys.run = w.ask(ui.Untrack(item), true)
				return
			}
			n.outcome(item)
			ui.Show(func() bool { return w.failure.Get() != "" }, func() {
				ui.Text(w.failure).Role(ui.RoleAlert).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Red))
			})
			ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Gap(8), st.Align(st.Center)).Children(func() {
				keys.run = nil
				for i, choice := range w.choices(now.workShape) {
					run := func() { choice.run(ui.Untrack(item)) }
					keys.run = append(keys.run, run)
					kit.KeyButton(choice.label, i+1, i == 0, run).Disabled(w.acting)
				}
				// 不选现成的，直接说：展开这件事，下一句话交给它。
				kit.GhostButton("还要改", func() { w.toggle(id) })
			})
		})
	})
}

// outcome 是结果或停下的原因，长的在里面滚动。
func (n *workNeeds) outcome(item func() workItem) {
	// PR 评论是别人写的，按纯文字显示，不解析里面的图片和链接。
	ui.Show(func() bool { return item().note() != "" }, func() {
		ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(200)).Children(func() {
			ui.Text(func() string { return item().note() }).Selectable().Style(kit.Font(13), st.LineHeight(1.55), st.TextColor(kit.Text))
		})
	})
	ui.DynamicOn(func() string {
		if now := item(); now.note() != "" {
			return "-"
		} else if now.Status == "review" {
			return now.Result
		}
		return ""
	}, func(result string) {
		if result == "-" {
			return
		}
		if result == "" {
			ui.Text(func() string { return item().now() }).Selectable().Style(kit.Font(13), st.LineHeight(1.55), st.TextColor(kit.Secondary))
			return
		}
		ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(200)).Children(func() { n.w.s.markdownView(result, n.w.s.markdownOptions(13)) })
	})
}
