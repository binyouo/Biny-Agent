package app

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// runtimeTask 是一条持久任务。一个任务可以由另一个任务的某次执行派出。
type runtimeTask struct {
	TaskRunID, SessionID, ParentRunID, Status string
	Task                                      json.RawMessage
	Attempts                                  []struct{ RunID string }
}

func (t runtimeTask) title() string {
	var intent struct{ Description, Title, Name, Prompt string }
	_ = json.Unmarshal(t.Task, &intent)
	first, _, _ := strings.Cut(strings.TrimSpace(intent.Prompt), "\n")
	return firstOf(intent.Description, intent.Title, intent.Name, first, "未命名任务")
}

func (t runtimeTask) cancellable() bool {
	return slices.Contains([]string{"queued", "created", "running", "verifying"}, t.Status)
}

type runtimeGraph struct {
	GraphID, Status, SupervisorSessionID string
	Nodes                                []struct {
		Status string
		Intent json.RawMessage
	}
}

func (g runtimeGraph) title() string {
	for _, node := range g.Nodes {
		var intent struct{ Title string }
		if json.Unmarshal(node.Intent, &intent) == nil && intent.Title != "" {
			if len(g.Nodes) > 1 {
				return fmt.Sprintf("%s 等 %d 步", intent.Title, len(g.Nodes))
			}
			return intent.Title
		}
	}
	return "任务流 · " + g.GraphID[:min(8, len(g.GraphID))]
}

func (g runtimeGraph) progress() string {
	done := 0
	for _, node := range g.Nodes {
		if node.Status == "completed" {
			done++
		}
	}
	return fmt.Sprintf("%s · %d/%d", runtimeStatus(g.Status), done, len(g.Nodes))
}

type worktreeStatus struct {
	SessionID, Status             string
	Exists, Dirty, MergedIntoBase bool
	// Unchanged 表示分支还停在创建时的提交，没有内容合并过。
	Unchanged bool
	// Problem 说明目录还在却不能合并或清理的原因：unreadable 是 Git 读不了，off-branch 是切到了别的分支。
	Problem string
}

type runtimeProjection struct {
	Tasks struct {
		Tasks []runtimeTask
		// HasMore 表示还有更早的任务没有列出。
		HasMore bool
	}
	Graphs       []runtimeGraph
	Capabilities []json.RawMessage
	Worktrees    []worktreeStatus
}

var runtimeStatuses = map[string]string{
	"created": "待调度", "queued": "排队中", "running": "执行中", "verifying": "验证中", "completed": "已完成", "failed": "失败",
	"incomplete": "未完成", "blocked": "受阻", "policy_denied": "策略拒绝", "budget_exhausted": "额度用尽", "needs_approval": "等待确认",
	"aborted": "已停止", "cancelled": "已停止", "draft": "草稿", "paused": "已暂停",
}

func runtimeStatus(status string) string { return firstOf(runtimeStatuses[status], "状态待确认") }

// taskNode 是任务树里的一行。
type taskNode struct {
	runtimeTask
	depth int
}

// taskTree 把子任务排在派出它的任务下面，顺序沿用列表。上级不在这一页里的任务当作顶层。
func taskTree(tasks []runtimeTask) []taskNode {
	owner := map[string]string{}
	for _, task := range tasks {
		for _, attempt := range task.Attempts {
			owner[attempt.RunID] = task.TaskRunID
		}
	}
	children, roots := map[string][]runtimeTask{}, []runtimeTask{}
	for _, task := range tasks {
		if parent := owner[task.ParentRunID]; parent != "" && parent != task.TaskRunID {
			children[parent] = append(children[parent], task)
		} else {
			roots = append(roots, task)
		}
	}
	var rows []taskNode
	var add func(tasks []runtimeTask, depth int)
	add = func(tasks []runtimeTask, depth int) {
		for _, task := range tasks {
			rows = append(rows, taskNode{task, depth})
			below := children[task.TaskRunID]
			delete(children, task.TaskRunID)
			add(below, depth+1)
		}
	}
	add(roots, 0)
	return rows
}

// worktreeView 说明隔离工作树现在能做什么。只有能证明安全时才给出操作。
type worktreeView struct {
	label, detail                   string
	color                           st.Color
	merge, remove, removeWithBranch bool
}

func (w *worktreeStatus) view() worktreeView {
	switch {
	case w == nil:
		return worktreeView{label: "没有登记", detail: "后台没有这个会话的工作树记录。", color: kit.Tertiary}
	case !w.Exists:
		return worktreeView{label: "工作树不可用", detail: "目录不存在，Biny 未自动删除登记。", color: kit.Amber}
	case w.Problem == "unreadable":
		return worktreeView{label: "读不了状态", detail: "Git 现在读不了这个目录，Biny 没有改动它。", color: kit.Amber}
	case w.Dirty:
		return worktreeView{label: "有未提交改动", detail: "工作树已保留；提交或手动处理后再合并。", color: kit.Amber}
	case w.Problem != "":
		return worktreeView{label: "不在原来的分支", detail: "工作树已经切到别的分支或提交，切回原来的分支后才能合并或清理。", color: kit.Amber}
	case w.Status == "conflicted":
		return worktreeView{label: "有合并冲突", detail: "隔离工作树已保留，请手动处理冲突。", color: kit.Red}
	case w.Status == "orphaned":
		return worktreeView{label: "待人工处理", detail: "无法证明可以安全回收，Biny 不会自动删除。", color: kit.Amber}
	case w.Status == "kept":
		return worktreeView{label: "已保留", detail: "此前清理未执行，用户改动仍在。", color: kit.Amber}
	case w.Unchanged:
		return worktreeView{label: "还没有提交", detail: "工作树里没有可合并的内容。不再需要时可以清理。", color: kit.Secondary, remove: true, removeWithBranch: true}
	case w.MergedIntoBase:
		return worktreeView{label: "已合并", detail: "改动已进入项目主分支，可以清理隔离环境。", color: kit.Green, remove: true, removeWithBranch: true}
	}
	return worktreeView{label: "可合并", detail: "当前工作树干净，可以合并到项目主分支。", color: kit.Secondary, merge: true, remove: true}
}

func worktreeFailure(err error) string {
	switch text := err.Error(); {
	case strings.Contains(text, "target checkout has uncommitted"):
		return "项目目录有未提交改动，没有开始合并；请先提交或处理项目目录里的改动。"
	case strings.Contains(text, "main checkout is now on"):
		return "项目目录已切换到别的分支，没有开始合并；请先切回创建工作树时所在的分支。"
	case strings.Contains(text, "uncommitted") || strings.Contains(text, "未提交"):
		return "隔离工作树有未提交改动，已保留；请先手动处理后再试。"
	case strings.Contains(text, "merge") || strings.Contains(text, "合并"):
		return "隔离工作树合并未完成，工作树已保留；请手动处理冲突后再试。"
	}
	return "隔离工作树操作未完成，已保留；请刷新状态后重试。"
}

// runtimeView 是「后台运行」弹窗：当前项目的持久任务、任务流和当前会话的隔离工作树。
type runtimeView struct {
	s                   *Store
	open, loading, busy *ui.Signal[bool]
	loaded              *ui.Signal[bool]
	data                *ui.Signal[runtimeProjection]
	failure, confirm    *ui.Signal[string]
	seq                 int
	// worktrees 是各会话隔离工作树上次读到的状态，切换会话时先用它显示。
	worktrees *ui.Signal[map[string]worktreeStatus]
}

func newRuntimeView(s *Store) *runtimeView {
	return &runtimeView{s: s, open: ui.NewSignal(false), loading: ui.NewSignal(false), busy: ui.NewSignal(false), loaded: ui.NewSignal(false), data: ui.NewSignalFunc(runtimeProjection{}, nil), failure: ui.NewSignal(""), confirm: ui.NewSignal(""), worktrees: ui.NewSignalFunc(map[string]worktreeStatus(nil), nil)}
}

// worktreeMoment 变化时重读当前会话的工作树：换了会话，或任务刚结束。
type worktreeMoment struct {
	desk.SessionRef
	busy bool
}

func (v *runtimeView) remember(found ...worktreeStatus) {
	next := maps.Clone(v.worktrees.Peek())
	if next == nil {
		next = map[string]worktreeStatus{}
	}
	for _, status := range found {
		next[status.SessionID] = status
	}
	v.worktrees.Set(next)
}

// worktreeLabel 是输入框上方的说明。工作树一切正常时只写名称，冲突、缺失等需要处理时直接写明。
func (v *runtimeView) worktreeLabel() {
	s := v.s
	ui.Watch(func() worktreeMoment {
		return worktreeMoment{desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()}, s.state.Get().Busy}
	}, func(now, _ worktreeMoment) {
		if now.busy || now.SessionID == "" {
			return
		}
		var out struct{ Status *worktreeStatus }
		s.call("worktree.read", params{"projectId": now.ProjectID, "sessionId": now.SessionID}, &out, func(err error) {
			// 读不到时保留上次的状态，单击可以在后台运行里看到原因。
			if err == nil && out.Status != nil {
				v.remember(*out.Status)
			}
		})
	})
	view := func() worktreeView {
		if status, ok := v.worktrees.Get()[s.session.Get()]; ok && (!status.Exists || status.Problem != "" || status.Status != "active" || status.MergedIntoBase && !status.Unchanged) {
			return status.view()
		}
		return worktreeView{label: "独立工作树", detail: "这个会话在独立的 Git 工作树中修改文件，不受项目当前分支影响。", color: kit.Tertiary}
	}
	ui.ButtonBase().Tooltip(func() string { return view().detail + "单击查看状态、合并或清理" }).FocusRing(false).OnClick(s.OpenRuntime).Style(contextTrigger).Children(func() {
		kit.Icon("folder-git", 12).Style(st.TextColor(func() st.Color { return view().color }))
		ui.Text(func() string { return view().label }).Style(st.SingleLine(true), st.MinWidth(0))
	})
}

// OpenRuntime 打开「后台运行」。
func (s *Store) OpenRuntime() {
	v := s.runtime
	if s.project.Peek() == "" {
		s.warn("请先打开一个项目。")
		return
	}
	v.data.Set(runtimeProjection{})
	v.loaded.Set(false)
	v.confirm.Set("")
	v.open.Set(true)
	v.load()
}

func (v *runtimeView) load() {
	v.seq++
	seq, project := v.seq, v.s.project.Peek()
	v.loading.Set(true)
	v.failure.Set("")
	v.s.client.Invoke(func(data runtimeProjection, err error) {
		if seq != v.seq {
			return
		}
		v.loading.Set(false)
		if err != nil {
			v.failure.Set(err.Error())
			return
		}
		v.loaded.Set(true)
		v.data.Set(data)
		v.remember(data.Worktrees...)
	}, "runtimeProjection", project)
}

func (v *runtimeView) mutate(operation string, payload params, describe func(error) string) {
	if v.busy.Peek() {
		return
	}
	v.busy.Set(true)
	v.failure.Set("")
	v.s.client.Invoke(func(_ json.RawMessage, err error) {
		v.busy.Set(false)
		v.confirm.Set("")
		v.load()
		if err != nil {
			v.failure.Set(describe(err))
		}
	}, "runtimeMutation", v.s.project.Peek(), operation, payload)
}

func (v *runtimeView) dialog() {
	kit.Dialog(v.open, 580, "后台运行", v.busy.Get, func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(6), st.Padding(12, 12, 12, 16), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border), st.NoShrink(true)).Children(func() {
			ui.Text("后台运行").Role(ui.RoleHeading).Style(kit.Font(kit.SizeTitle), st.FontWeight(st.Semibold))
			ui.Text(func() string {
				if !v.loaded.Get() {
					return ""
				}
				data := v.data.Get()
				count := fmt.Sprint(len(data.Tasks.Tasks))
				if data.Tasks.HasMore {
					count = "最近 " + count
				}
				return fmt.Sprintf("任务 %s · 任务流 %d", count, len(data.Graphs))
			}).Style(kit.Grow, st.PaddingLeft(4), kit.Font(12), st.TextColor(kit.Tertiary))
			kit.IconButton("refresh", 28, 15, "刷新后台运行状态", v.load).Disabled(func() bool { return v.loading.Get() || v.busy.Get() })
			kit.IconButton("close", 28, 16, "关闭", func() { v.open.Set(false) })
		})
		ui.ScrollView().Style(st.MaxHeight(520), st.Shrink(1)).Children(func() {
			ui.Column().Style(st.Padding(16), st.Gap(16)).Children(func() {
				ui.Show(func() bool { return v.failure.Get() != "" }, func() { kit.ErrorText(v.failure) })
				ui.Show(func() bool { return v.loaded.Get() }, func() {
					ui.Dynamic(func() {
						data := v.data.Get()
						if v.s.inWorktree() {
							v.worktree(data)
						}
						v.section("任务", "暂无持久任务", len(data.Tasks.Tasks), func() {
							for _, task := range taskTree(data.Tasks.Tasks) {
								v.taskRow(task)
							}
						})
						v.section("任务流", "暂无任务流", len(data.Graphs), func() {
							for _, graph := range slices.Backward(data.Graphs) {
								v.graphRow(graph)
							}
						})
						hintText(fmt.Sprintf("已就绪能力 %d · 进度已保存在本机，重新连接后自动恢复", len(data.Capabilities)))
					})
				}, func() {
					ui.Show(v.loading.Get, func() { hintText("正在读取后台运行状态…") })
				})
			})
		})
	})
}

func (v *runtimeView) section(title, empty string, count int, rows func()) {
	ui.Column().Role(ui.RoleGroup).Label(title).Style(st.Gap(6)).Children(func() {
		ui.Text(title).Style(kit.Font(12), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
		if count == 0 {
			hintText(empty)
			return
		}
		ui.Column().Style(st.Gap(2)).Children(rows)
	})
}

func (v *runtimeView) row(depth int, title, detail, sessionID string, actions func()) {
	ui.Row().Style(st.Align(st.Center), st.Gap(8), st.MinHeight(40), st.Padding(5, 6, 5, 10+float32(min(depth, 6))*18), st.Radius(8), st.Background(kit.Surface)).Children(func() {
		if depth > 0 {
			kit.Icon("corner-down-right", 12).Style(st.NoShrink(true), st.TextColor(kit.Tertiary))
		}
		ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(2)).Children(func() {
			ui.Text(title).Tooltip(title).Style(kit.Font(13), st.SingleLine(true))
			ui.Text(detail).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true))
		})
		actions()
		if ref := (desk.SessionRef{ProjectID: v.s.project.Peek(), SessionID: sessionID}); sessionID != "" && ref != v.s.here() {
			kit.IconButton("external", 26, 13, "打开所在会话："+title, func() {
				v.open.Set(false)
				v.s.OpenSession(ref)
			}).Disabled(v.busy)
		}
	})
}

func (v *runtimeView) taskRow(task taskNode) {
	v.row(task.depth, task.title(), runtimeStatus(task.Status), task.SessionID, func() {
		if task.cancellable() {
			kit.GhostButton("取消", func() {
				v.mutate("task.cancel", params{"taskRunId": task.TaskRunID}, error.Error)
			}).Label("取消任务：" + task.title()).Disabled(v.busy)
		}
	})
}

func (v *runtimeView) graphRow(graph runtimeGraph) {
	v.row(0, graph.title(), graph.progress(), graph.SupervisorSessionID, func() {
		label, operation := "暂停", "graph.pause"
		switch graph.Status {
		case "running":
		case "paused":
			label, operation = "恢复", "graph.resume"
		default:
			return
		}
		kit.GhostButton(label, func() {
			v.mutate(operation, params{"graphId": graph.GraphID}, error.Error)
		}).Label(label + "任务流：" + graph.title()).Disabled(v.busy)
	})
}

func (v *runtimeView) worktree(data runtimeProjection) {
	session := v.s.session.Peek()
	var status *worktreeStatus
	if i := slices.IndexFunc(data.Worktrees, func(w worktreeStatus) bool { return w.SessionID == session }); i >= 0 {
		status = &data.Worktrees[i]
	}
	view := status.view()
	ui.Column().Role(ui.RoleGroup).Label("当前会话的隔离工作树").Style(st.Gap(8), st.Padding(10, 12), st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.Border)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			kit.Icon("folder-git", 15).Style(st.NoShrink(true), st.TextColor(view.color))
			ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(2)).Children(func() {
				ui.Text("当前会话的隔离工作树 · "+view.label).Style(kit.Font(13), st.FontWeight(st.Medium))
				ui.Text(view.detail).Style(kit.Font(12), st.TextColor(kit.Secondary))
			})
		})
		if !view.merge && !view.remove {
			return
		}
		// 合并和清理都会改动用户的仓库，先说明后果再执行。
		ui.DynamicOn(v.confirm.Get, func(step string) {
			switch step {
			case "merge":
				v.confirmRow("合并到项目主分支，成功后清理这个工作树。只有工作树和主工作区都干净时才会执行。", "确认合并", func() {
					v.mutate("worktree.merge", params{"sessionId": session, "strategy": "merge", "deleteAfter": true}, worktreeFailure)
				})
			case "remove":
				text := "移除这个工作树。未提交改动会被拦截，Git 分支会保留。"
				if view.removeWithBranch {
					text = "清理已合并的工作树和对应分支。"
				}
				v.confirmRow(text, "确认清理", func() {
					v.mutate("worktree.remove", params{"sessionId": session, "deleteBranch": view.removeWithBranch}, worktreeFailure)
				})
			default:
				kit.Actions(func() {
					if view.remove {
						kit.GhostButton("清理隔离环境", func() { v.confirm.Set("remove") })
					}
					if view.merge {
						kit.Button("合并到项目", func() { v.confirm.Set("merge") })
					}
				})
			}
		})
	})
}

func (v *runtimeView) confirmRow(text, label string, run func()) {
	ui.Text(text).Style(kit.Font(12), st.TextColor(kit.Secondary))
	kit.Actions(func() {
		kit.GhostButton("取消", func() { v.confirm.Set("") }).Disabled(v.busy)
		kit.PrimaryButton(label, run).Busy(v.busy).Disabled(v.busy)
	})
}
