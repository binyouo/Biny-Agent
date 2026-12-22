package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

func deliveryRig(t *testing.T, width float32, changes params, pull params) *rig {
	t.Helper()
	r := newRig(t, width, 760)
	r.ready(sessionOne, sessionTwo)
	r.backend.set("git.changes", params{"changes": changes})
	r.backend.set("git.pull", pull)
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	r.settle()
	return r
}

func samplePull(over params) params {
	pull := params{"number": 822, "title": "示例改动", "url": "https://github.com/o/r/pull/822", "repository": "o/r", "state": "open", "mergeable": "yes", "gate": "open", "ci": "passed", "checks": []params{
		{"name": "unit (macos)", "state": "passed", "seconds": 319, "url": "https://github.com/o/r/runs/1"}, {"name": "docs", "state": "skipped"},
	}}
	for key, value := range over {
		pull[key] = value
	}
	return params{"status": "found", "pull": pull}
}

func branchChanges(over params) params {
	changes := params{"branch": "feature", "files": 0, "added": 0, "removed": 0, "unpushed": 0, "commits": 2, "hasRemote": true, "onDefault": false}
	for key, value := range over {
		changes[key] = value
	}
	return changes
}

func TestStripShowsPullRequestAndSendsCommitPrompt(t *testing.T) {
	r := deliveryRig(t, 1100, branchChanges(params{"files": 71, "added": 2069, "removed": 850}), samplePull(nil))
	r.want("+2,069")
	r.want("−850")
	r.shot("delivery-strip")
	r.click("PR #822，打开")
	r.want("关联的拉取请求")
	r.shot("delivery-pull")
	r.click("PR 操作")
	r.want("复制链接")
	r.shot("delivery-pull-menu")
	r.click("在 GitHub 打开")
	r.click("CI 已通过 2/2")
	r.want("5分19秒")
	r.shot("delivery-checks")
	r.click("unit (macos)，已通过，5分19秒")
	if len(r.opened) != 2 || r.opened[0] != "https://github.com/o/r/pull/822" || r.opened[1] != "https://github.com/o/r/runs/1" {
		t.Fatalf("应打开 PR 和对应的检查：%q", r.opened)
	}
	r.Key(0, ui.KeyEscape)
	r.settle()

	r.typeMessage("还没写完")
	r.click("提交并推送")
	sent := r.backend.named("send")
	if len(sent) != 1 || sent[0].Params["text"] != promptCommit || r.input() != "还没写完" {
		t.Fatalf("应发送固定消息并保留草稿：%+v %q", sent, r.input())
	}
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run" })
	for _, name := range []string{"提交并推送", "分支 feature，有未提交更改"} {
		if info, ok := r.AccessNamed(name); !ok || !info.Disabled {
			t.Fatalf("运行中「%s」应不可用：%+v", name, info)
		}
	}
	r.shot("delivery-running")
}

func TestDeliveryActionFollowsPullRequest(t *testing.T) {
	for label, test := range map[string]struct{ changes, pull params }{
		"创建 PR": {branchChanges(nil), params{"status": "none"}},
		"标记可审阅": {branchChanges(nil), samplePull(params{"draft": true})},
		"解决冲突":  {branchChanges(nil), samplePull(params{"mergeable": "conflict"})},
		"修复 CI": {branchChanges(nil), samplePull(params{"ci": "failed"})},
		"合入 PR": {branchChanges(nil), samplePull(nil)},
		"提交并推送": {branchChanges(params{"unpushed": 1}), samplePull(params{"ci": "failed"})},
		"提交":    {branchChanges(params{"files": 1, "hasRemote": false}), nil},
		"":      {branchChanges(nil), samplePull(params{"review": "required"})},
	} {
		r := deliveryRig(t, 1000, test.changes, test.pull)
		if got := ui.Untrack(r.store.delivery.action).label; got != label {
			t.Errorf("主按钮应为「%s」，实际「%s」", label, got)
		}
	}
	r := deliveryRig(t, 1000, params{"branch": "main", "files": 0, "hasRemote": true, "onDefault": true}, samplePull(nil))
	if len(r.backend.named("git.pull")) != 0 {
		t.Fatal("默认分支不需要读取 PR")
	}
	r.click("交付菜单")
	r.click("自动交付…")
	r.want("当前在默认分支 main，请先切换到功能分支。")
	if info, _ := r.AccessByRole(ui.RoleButton, "开始"); !info.Disabled {
		t.Fatal("默认分支不能开始自动交付")
	}
}

func TestAutoDeliveryStartsAndReportsProgress(t *testing.T) {
	r := deliveryRig(t, 1100, branchChanges(nil), samplePull(params{"ci": "running", "checks": []params{{"name": "unit", "state": "running"}, {"name": "lint", "state": "passed", "seconds": 20}}}))
	r.click("交付菜单")
	r.shot("delivery-menu")
	r.click("自动交付…")
	r.shot("delivery-setup")
	r.click("解冲突")
	r.click("合入方式：仓库默认")
	r.click("Squash")
	r.click("开始")
	calls := r.backend.named("delivery.start")
	if len(calls) != 1 {
		t.Fatalf("应开始一次：%d", len(calls))
	}
	options, _ := calls[0].Params["options"].(map[string]any)
	if options["fixCi"] != true || options["resolveConflicts"] != false || options["merge"] != true || options["method"] != "squash" {
		t.Fatalf("选项没有原样送达：%+v", options)
	}

	delivery := func(session string, status params) params {
		return params{"type": "delivery", "projectId": "p1", "sessionId": session, "delivery": params{"options": options, "status": status, "steps": []params{{"step": "commit", "attempt": 1, "state": "settled", "at": 1}, {"step": "ci", "attempt": 2, "state": "settled", "at": 60_000}}}}
	}
	push := func(session string, status params) {
		event := delivery(session, status)
		if session == "s1" {
			r.backend.set("delivery.read", params{"delivery": event["delivery"]})
		}
		r.event(event)
		r.settle()
	}
	push("s2", params{"state": "stalled", "message": "别的会话"})
	r.wantNo("自动交付 · 等你处理")
	push("s1", params{"state": "waiting", "for": "ci"})
	r.click("自动交付 · 等待 CI 1/2")
	r.want("修复 CI，第 2 次")
	r.shot("delivery-progress")
	r.click("修改选项")
	r.want("保存")
	r.click("取消")
	push("s1", params{"state": "stalled", "reason": "ci_limit", "message": "修了 3 次 CI 仍未通过"})
	r.want("修了 3 次 CI 仍未通过。")
	r.shot("delivery-stalled")
	r.click("重新开始")
	if len(r.backend.named("delivery.start")) != 2 {
		t.Fatal("重新开始应再次开启")
	}
}

func TestStripFollowsBranchChangedOutside(t *testing.T) {
	r := deliveryRig(t, 1100, branchChanges(params{"files": 2, "added": 9}), samplePull(nil))
	r.bounds("分支 feature，有未提交更改")
	if calls := len(r.backend.named("git.pull")); calls != 1 {
		t.Fatalf("同步分支名不应重复读取 PR：%d", calls)
	}
	r.store.theme.Set("dark")
	r.store.FocusInput()
	r.settle()
	r.shot("refine-dark")
	r.store.theme.Set("light")
	r.shot("refine-light")

	r.backend.set("git.changes", params{"changes": branchChanges(params{"branch": "other"})})
	r.store.NewTopLevelTask()
	r.settle()
	r.bounds("分支 other")
	r.store.theme.Set("dark")
	r.shot("refine-hero")
}

func TestDeliveryStripKeepsKnownStateAndFitsNarrowWindow(t *testing.T) {
	r := deliveryRig(t, 720, branchChanges(params{"files": 3, "added": 120, "removed": 4, "branch": "feature/一个非常长的分支名称用来确认窄窗口里优先截断分支而不是挤掉右侧按钮和改动行数统计"}), samplePull(nil))
	r.store.side.layout.toggle()
	r.Advance(time.Second)
	strip, _ := r.AccessByRole(ui.RoleGroup, "执行位置")
	menu := r.bounds("交付菜单")
	if right := strip.Bounds.X + strip.Bounds.W; menu.X+menu.W > right || menu.W < 18 {
		t.Fatalf("按钮超出信息条：%+v %+v", strip.Bounds, menu)
	}
	r.shot("delivery-narrow")

	r.backend.holdOp("git.changes")
	r.open("s2", 2, userRow("u2", "另一个"))
	r.wantNo("+120")
	r.open("s1", 3, userRow("u", "测试"))
	r.want("+120")
	r.click("交付菜单")
	r.click("选择文件提交…")
	if !r.store.panels.Showing(panels.Commit) {
		t.Fatal("没有打开提交面板")
	}
}
