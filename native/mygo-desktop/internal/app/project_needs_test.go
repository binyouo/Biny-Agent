package app

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

const (
	exportNeed = "work-bbbbbbbb:review:1"
	importNeed = "work-dddddddd:waiting:p1"
	themeNeed  = "work-ffffffff:waiting:c1"
)

func exportItem() params {
	return workFixture("b", "导出文件名带上日期", "review", params{"key": exportNeed, "branch": "biny/export-date", "result": "导出的文件名现在带日期，例如 `账本-2026-12-27.csv`。\n\n- 文件名带日期：做到了，中文和空格都试过。\n- 旧的导出链接不变：做到了。\n- 设置里可以关掉：没有做，你没说要不要。"})
}

func importItem(extra params) params {
	approval := params{"requestId": "p1", "title": "推送到远端", "preview": "git push -u origin biny/import-error\n要推送代码或开 PR，先问你。", "canRemember": false}
	for key, value := range extra {
		approval[key] = value
	}
	return workFixture("d", "补上导入失败的提示", "waiting", params{"key": importNeed, "branch": "biny/import-error", "progress": "要推送代码或开 PR，先问你。", "approval": approval})
}

func themeItem() params {
	return workFixture("f", "加深色模式", "waiting", params{"key": themeNeed, "progress": "默认用哪个？", "updatedAt": time.Now(), "question": params{"runId": "r1", "toolCallId": "c1", "input": params{"questions": []params{{
		"id": "q", "question": "深色模式默认用哪个？", "options": []params{{"label": "跟随系统", "description": "白天浅色，晚上深色"}, {"label": "一直深色"}},
	}}}}})
}

func runningItem() params {
	return workFixture("a", "登录按钮改成深蓝", "running", params{"progress": "在对照你的要求检查"})
}

// needsRig 停在项目对话里，几件事等着你；数字键已经可用。
func needsRig(t *testing.T, items ...params) *rig {
	t.Helper()
	r := projectRig(t, 1480, 920)
	r.updateWork(items...)
	return r
}

func (r *rig) updateWork(items ...params) {
	r.setWork(items...)
	r.store.work.refresh()
	r.settle()
	r.Advance(time.Second)
	r.settle()
}

func (r *rig) press(key ui.Key) {
	r.store.FocusInput()
	r.settle()
	r.Key(0, key)
	r.settle()
}

func TestProjectNeedsOneAtATime(t *testing.T) {
	r := needsRig(t, runningItem(), exportItem(), importItem(nil), themeItem())
	// 卡住没法往下做的先来，一次只显示一件。
	r.want("等你处理", "推送到远端", "允许一次", "还有 2 件")
	r.wantNo("深色模式默认用哪个？")
	r.wantNo("合并到项目")
	r.shot("project-needs-approval")

	r.press(ui.Key1)
	calls := r.backend.named("permission.resolve")
	if len(calls) != 1 || calls[0].Params["sessionId"] != "wd" || calls[0].Params["requestId"] != "p1" || calls[0].Params["decision"] != "once" {
		t.Fatalf("应当同意这件事自己的请求 %+v", calls)
	}
	// 不等记录更新就换到下一件；刚换上的一瞬间不接受按键，连按不会误选。
	r.want("深色模式默认用哪个？", "跟随系统", "还有 1 件")
	r.press(ui.Key2)
	if calls := r.backend.named("question.answer"); len(calls) != 0 {
		t.Fatalf("刚换上的提问被连按选中了 %+v", calls)
	}
	r.Advance(time.Second)
	r.shot("project-needs-question")
	r.press(ui.Key2)
	answers := r.backend.named("question.answer")
	if len(answers) != 1 || answers[0].Params["sessionId"] != "wf" || answers[0].Params["toolCallId"] != "c1" {
		t.Fatalf("没有回答这件事的提问 %+v", answers)
	}
	if picked := fmt.Sprint(answers[0].Params["response"]); !strings.Contains(picked, "selected:[一直深色]") {
		t.Fatalf("选错了 %v", picked)
	}

	r.want("文件名带日期", "合并到项目", "没问题")
	r.wantNo("还有 1 件")
	r.Advance(time.Second)
	r.shot("project-needs-review")
	r.press(ui.Key1)
	if calls := r.backend.named("projectWorkAct"); len(calls) != 1 || calls[0].Args[1] != "work-bbbbbbbb" || calls[0].Args[2] != "merge" {
		t.Fatalf("没有合并这件事 %+v", calls)
	}
	r.wantNo("稍后")
	// 没有事等你时，数字照常输入。
	r.Advance(time.Second)
	if r.store.work.needs.press(1) {
		t.Fatal("没有事等你时不该占用数字键")
	}
}

func TestProjectNeedsKeepTypingAndRiskyRequestsSafe(t *testing.T) {
	r := needsRig(t, importItem(nil))
	r.typeMessage("再加")
	r.press(ui.Key1)
	if calls := r.backend.named("permission.resolve"); len(calls) != 0 {
		t.Fatalf("正在写字时按数字不该同意 %+v", calls)
	}

	r = needsRig(t, importItem(params{"critical": true}))
	r.want("高风险操作，请核对以下内容。")
	r.press(ui.Key1)
	if calls := r.backend.named("permission.resolve"); len(calls) != 0 {
		t.Fatalf("高风险的请求不该接受数字键 %+v", calls)
	}
	r.click("允许一次")
	if calls := r.backend.named("permission.resolve"); len(calls) != 1 {
		t.Fatalf("按钮应当照常可用 %+v", calls)
	}
}

func TestProjectNeedsLaterAndFailures(t *testing.T) {
	r := needsRig(t, exportItem(), workFixture("g", "升级依赖", "failed", params{"key": "g1", "reason": "测试没有通过。"}))
	r.want("升级依赖", "测试没有通过。", "接着做", "不用做了")
	r.shot("project-needs-failed")
	r.click("稍后")
	r.want("合并到项目")
	// 正在看的这件不因为来了更急的事而换掉。
	r.updateWork(exportItem(), importItem(nil), workFixture("g", "升级依赖", "failed", params{"key": "g1", "reason": "测试没有通过。"}))
	r.want("合并到项目", "还有 1 件")

	r.backend.set("projectWorkAct", errors.New("项目目录里有没提交的改动，没有合并。先提交或收起来再试。"))
	r.click("合并到项目")
	r.want("项目目录里有没提交的改动", "合并到项目")
	r.shot("project-needs-merge-failed")

	r.click("稍后")
	r.want("推送到远端")
	r.click("稍后")
	// 全部先放着，概况里仍写着几件等你，从右侧一栏里处理。
	r.wantNo("稍后")
	r.wantNo("推送到远端")
	r.click("项目里的事：3 件事 · 3 件等你")

	// 直接说别的：展开这件事，下一句话交给它，同样的按钮不出现两次。
	r.click("查看 补上导入失败的提示")
	r.want("交给「补上导入失败的提示」", "允许一次")
	r.wantNo("稍后")
	r.Advance(time.Second)
	r.shot("project-needs-detail")
}

func TestProjectNeedsRemindOnce(t *testing.T) {
	r := projectRig(t, 1480, 920)
	var sent []string
	var open func()
	r.store.platform.Notify = func(title, body string, _ bool, fn func()) { sent, open = append(sent, title+"｜"+body), fn }
	needs := func(list ...params) {
		r.backend.set("projectWorkOverview", []params{{"projectId": "p1", "mainSessionId": "main", "attention": len(list), "needs": list}})
		r.store.work.refresh()
		r.settle()
	}
	need := func(key, id, title, status string) params {
		return params{"key": key, "workId": id, "title": title, "status": status}
	}
	export := need(exportNeed, "work-bbbbbbbb", "导出文件名带上日期", "review")
	needs(export)
	needs(export)
	if len(sent) != 1 || sent[0] != "示例项目｜做完了，等你看：导出文件名带上日期" {
		t.Fatalf("同一次只提醒一回：%q", sent)
	}
	needs(export, need(importNeed, "work-dddddddd", "补上导入失败的提示", "waiting"), need("g1", "work-gggggggg", "升级依赖", "failed"))
	if len(sent) != 2 || sent[1] != "示例项目｜2 件事等你处理：补上导入失败的提示、升级依赖" {
		t.Fatalf("同时来的几件合成一条：%q", sent)
	}

	commented := need("work-bbbbbbbb:review:2", "work-bbbbbbbb", "导出文件名带上日期", "review")
	commented["pr"] = "comments"
	last := open
	needs(commented)
	if len(sent) != 3 || sent[2] != "示例项目｜PR 有新评论：导出文件名带上日期" {
		t.Fatalf("PR 上的事要说清楚：%q", sent)
	}
	open = last

	// 从通知点进来，直接看到那件事。
	r.updateWork(exportItem(), importItem(nil))
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.settle()
	open()
	r.settle()
	r.Advance(time.Second)
	if here := r.store.here(); here != projectMainRef {
		t.Fatalf("没有回到项目对话：%v", here)
	}
	r.want("推送到远端")

	// 启动时已经在等的不再提醒。
	fresh := projectRig(t, 1000, 700)
	fresh.store.work.needs = newWorkNeeds(fresh.store.work)
	fresh.store.platform.Notify = func(string, string, bool, func()) { t.Fatal("启动时不该提醒") }
	fresh.store.work.needs.remind([]projectSummary{{ProjectID: "p1", Needs: []workNeed{{Key: "k", WorkID: "w", Title: "旧的", Status: "review"}}}})
}

// 在 macOS 上关掉主窗口后任务还在跑，新停下来的事照样提醒；重新打开窗口不重复提醒。
func TestProjectNeedsNotifyWithWindowClosed(t *testing.T) {
	r := projectRig(t, 1180, 820)
	var sent []string
	r.store.platform.Notify = func(title, body string, _ bool, _ func()) { sent = append(sent, title+"｜"+body) }
	r.Tester.Close()
	r.store.WindowClosed()
	r.backend.set("projectWorkOverview", []params{{"projectId": "p1", "mainSessionId": "main", "attention": 1, "needs": []params{{"key": importNeed, "workId": "d", "title": "补上导入失败的提示", "status": "waiting"}}}})
	r.store.OnEvent(DecodeEvent([]byte(`{"type":"sidebar","projectId":"p1"}`)))
	for deadline := time.After(10 * time.Second); len(sent) == 0; {
		select {
		case fn := <-r.posts:
			fn()
		case <-deadline:
			t.Fatal("关窗后没有提醒")
		}
	}
	r.Tester = ui.NewTester(r.store.View, 1180, 820)
	r.settle()
	r.event(params{"type": "sidebar", "projectId": "p1"})
	r.Advance(time.Second)
	r.settle()
	if len(sent) != 1 || sent[0] != "示例项目｜等你定：补上导入失败的提示" {
		t.Fatalf("提醒不对：%q", sent)
	}
}
