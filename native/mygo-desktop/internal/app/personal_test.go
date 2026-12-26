package app

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

var personalRef = desk.SessionRef{ProjectID: "p1", SessionID: "s1"}

func personalFixture() params {
	now := time.Now()
	at := func(day, hour int) time.Time {
		return time.Date(now.Year(), now.Month(), now.Day()+day, hour, 5, 0, 0, now.Location())
	}
	return params{
		"approvals": []params{{"requestId": "ap1", "projectId": "p1", "sessionId": "s2", "title": "更新文档", "source": "整理笔记", "detail": "需要写入文件", "preview": "notes.md"}},
		"results": []params{
			{"kind": "task", "title": "检查完成", "content": "所有检查已通过", "createdAt": at(0, 14)},
			{"kind": "routine", "title": "每日摘要", "content": "有两条新消息", "createdAt": at(0, 8)},
			{"kind": "heartbeat", "title": "收件箱检查", "status": "skipped", "createdAt": at(0, 7)},
			{"kind": "message", "title": "昨天的消息", "createdAt": at(-1, 11)},
			{"kind": "message", "title": "上周的消息", "createdAt": at(-7, 15)},
		},
		"runs": []params{
			{"kind": "dispatch", "id": "bg-000000000001", "title": "整理笔记", "status": "running", "projectId": "p1", "sessionId": "s2", "startedAt": now.Add(-4 * time.Minute)},
			{"kind": "routine", "title": "同步日历", "status": "failed", "projectId": "p1", "sessionId": "s2", "summary": "连接超时", "startedAt": at(0, 9)},
		},
		"routines":  []params{{"automationId": "am", "projectId": "p1", "name": "每日提醒", "status": "active", "scheduleText": "每天 9:00", "nextFireAt": at(1, 9), "prompt": "提醒我查看今天的日程。", "source": params{"sessionId": "s1", "createdAt": at(-3, 10), "text": "每天早上提醒我"}, "runs": []params{{"status": "completed", "summary": "已发送提醒", "startedAt": at(0, 9), "told": true, "projectId": "p1", "sessionId": "s2"}}}},
		"costToday": .031, "sessions": []params{{"title": "后台笔记会话", "projectId": "p1", "sessionId": "s2", "startedAt": at(0, 11)}},
	}
}

func personalRig(t *testing.T) *rig {
	t.Helper()
	r := newRig(t, 1480, 920)
	r.ready(sessionOne, sessionTwo)
	r.backend.set("personalMain", personalRef)
	r.backend.set("personalOverview", personalFixture())
	r.click("Biny")
	r.timeline("s1", 1, 1, params{"reset": true, "rows": demoRows()})
	r.state("s1", func(*SessionState) {})
	r.settle()
	r.Advance(time.Second)
	r.settle()
	return r
}

func TestPersonalMainPages(t *testing.T) {
	r := personalRig(t)
	if calls := r.backend.named("session.open"); len(calls) != 1 || calls[0].Params["paged"] != true {
		t.Fatalf("主对话未按检查点分页 %+v", calls)
	}
	r.want("今日")
	r.want("1 个在运行")
	r.typeMessage("保留这段草稿")
	r.shot("personal-chat")
	r.click("今日")
	r.shot("personal-today")
	r.wantNo("任务输入")
	r.want("2 件等你处理 · 2 条结果")
	r.want("连接超时")
	r.want("所有检查已通过")
	r.wantNo("收件箱检查")
	r.click("还有 1 条没有新内容")
	r.want("收件箱检查")
	r.click("昨天")
	r.want("昨天的消息")
	r.wantNo("更新文档")
	r.click("更早")
	r.want("上周的消息")
	r.click("今天")
	r.wantNo("收件箱检查")
	r.click("检查完成")
	if got := r.input(); got != "保留这段草稿" {
		t.Fatal(got)
	}
	r.click("1 个在运行")
	r.Advance(time.Second)
	r.shot("personal-running")
	r.want("最近")
	r.click("全部后台运行和例行任务")
	r.shot("personal-routines")
	r.want("$0.031")
	r.click("每日提醒")
	r.shot("personal-detail")
	r.want("在主对话里")
	r.want("已发送提醒 · 告诉了你")
	r.click("删除例行任务")
	r.click("取消")
	if len(r.backend.named("personalAction")) != 0 {
		t.Fatal("误删")
	}
	r.click("立即运行")
	calls := r.backend.named("personalAction")
	if len(calls) != 1 || calls[0].Args[0].(map[string]any)["action"] != "run" {
		t.Fatal(calls)
	}
	r.click("对话")
	r.click("例行任务")
	r.click("新建")
	if got := r.input(); !strings.Contains(got, "保留这段草稿") || !strings.HasSuffix(got, "帮我建一个例行任务：每天 ") {
		t.Fatal(got)
	}
}

func TestPersonalActionAndSessionBoundary(t *testing.T) {
	r := personalRig(t)
	r.backend.holdOp("personalAction")
	r.click("今日")
	r.click("批准")
	_ = r.Click("拒绝")
	r.settle()
	calls := r.backend.named("personalAction")
	if len(calls) != 1 {
		t.Fatal(calls)
	}
	action := calls[0].Args[0].(map[string]any)
	if action["requestId"] != "ap1" || action["approved"] != true || action["projectId"] != "p1" {
		t.Fatal(action)
	}
	r.answer("personalAction", 0, nil, errors.New("请求已失效"))
	r.want("请求已失效")
	r.click("例行任务")
	r.click("暂停「每日提醒」")
	r.answer("personalAction", 1, nil, nil)
	r.click("后台会话 1")
	r.want("后台笔记会话")
	r.click("后台笔记会话")
	r.timeline("s2", 2, 1, params{"reset": true, "rows": []RowData{userRow("m2", "后台对话")}})
	r.settle()
	r.want("后台对话")
	r.wantNo("例行任务")
	r.wantNo("1 个在运行")
	if _, ok := r.AccessByRole(ui.RoleTabList, "个人助手"); ok {
		t.Fatal("普通会话仍显示个人助手")
	}
	calls = r.backend.named("session.open")
	if len(calls) != 2 || calls[1].Params["paged"] == true {
		t.Fatal(calls)
	}
	n := len(r.backend.named("personalOverview"))
	r.Advance(31 * time.Second)
	r.settle()
	if len(r.backend.named("personalOverview")) != n {
		t.Fatal("离开主对话后仍在轮询")
	}
}

func TestPersonalRefreshAndConfirmation(t *testing.T) {
	r := started(t)
	r.backend.holdOp("personalOverview")
	r.store.personalMain.Set(personalRef)
	r.open("s1", 1)
	r.settle()
	r.event(params{"type": "sidebar", "projectId": "p1"})
	r.event(params{"type": "sidebar", "projectId": "p1"})
	r.Advance(time.Second)
	r.settle()
	data := personalFixture()
	data["approvals"] = []params{{"title": "需要手动确认", "needsConfirmation": true, "projectId": "p1", "sessionId": "s2"}}
	r.answer("personalOverview", 1, data, nil)
	r.answer("personalOverview", 0, params{}, nil)
	r.click("今日")
	r.want("需要手动确认")
	if _, ok := r.AccessByRole(ui.RoleButton, "批准"); ok {
		t.Fatal("需要手动确认时不能快捷批准")
	}
	r.click("打开处理")
	r.timeline("s2", 2, 1, params{"reset": true})
	r.wantNo("今日")
	if len(r.backend.named("personalAction")) != 0 {
		t.Fatal("打开会话不应批准")
	}
}

func TestPersonalCompactAndMainChange(t *testing.T) {
	r := newRig(t, 800, 600)
	r.ready(sessionOne)
	r.store.theme.Set("dark")
	r.backend.set("personalOverview", personalFixture())
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	r.store.personalMain.Set(desk.SessionRef{ProjectID: "other", SessionID: "s1"})
	r.settle()
	r.wantNo("今日")
	r.store.personalMain.Set(personalRef)
	r.settle()
	r.shot("personal-compact")
	for _, label := range []string{"对话", "今日", "例行任务", "1 个在运行"} {
		role := ui.RoleTab
		if label == "1 个在运行" {
			role = ui.RoleButton
		}
		item, ok := r.AccessByRole(role, label)
		if !ok || item.Offscreen || item.Bounds.W < 30 || item.Bounds.X+item.Bounds.W > 800 {
			t.Fatalf("入口不可见 %s %+v", label, item.Bounds)
		}
	}
	r.click("1 个在运行")
	r.click("全部后台运行和例行任务")
	r.shot("personal-dark")
	r.store.personalMain.Set(desk.SessionRef{})
	r.settle()
	r.wantNo("今日")
	r.want("任务输入")
}

func TestPersonalAllRunsAndStop(t *testing.T) {
	r := started(t)
	data := personalFixture()
	runs := data["runs"].([]params)
	for _, title := range []string{"第三条", "第四条", "第五条", "第六条"} {
		runs = append(runs, params{"title": title, "kind": "routine", "status": "completed", "startedAt": time.Now()})
	}
	data["runs"] = runs
	r.backend.set("personalOverview", data)
	r.store.personalMain.Set(personalRef)
	r.open("s1", 1)
	r.settle()
	r.click("例行任务")
	r.wantNo("第六条")
	r.click("全部")
	r.want("第六条")
	r.click("收起")
	r.wantNo("第六条")
	r.click("停止")
	actions := r.backend.named("personalAction")
	if len(actions) != 1 {
		t.Fatal(actions)
	}
	a := actions[0].Args[0].(map[string]any)
	if a["kind"] != "stop-run" || a["runId"] != "bg-000000000001" {
		t.Fatal(a)
	}
}

// 截图里的情形：几条例行任务的结论连着贴进主对话。
func noticeRows() []params {
	at := func(hour, minute int) string {
		now := time.Now()
		return time.Date(now.Year(), now.Month(), now.Day(), hour, minute, 0, 0, now.Location()).Format(time.RFC3339)
	}
	turn := func(key, source, id, title, tip, when, text string) []params {
		return []params{
			{"key": key + "/notice", "turn": key, "level": "turn", "kind": "label", "text": title, "tip": tip, "time": when, "source": source, "sourceId": id},
			{"key": key + "/t0", "turn": key, "level": "part", "kind": "assistant", "text": text, "done": true, "messageId": key + "-a"},
			{"key": key + "/reactions", "turn": key, "level": "part", "kind": "reactions", "messageId": key + "-a"},
			{"key": key + "/actions", "turn": key, "level": "part", "kind": "actions", "actions": params{"messageId": key + "-a", "hasContent": true, "notice": true, "time": when, "usage": []params{}, "tools": []string{}, "skills": []string{}}},
		}
	}
	task := turn("n3", "task", "bg-1", "整理笔记", "后台运行 · 整理笔记", at(0, 4), "#835 和 #836 的 CI 都全部通过了，23 项检查全部通过，merge 状态 CLEAN，随时可以合并。main 上昨晚那批改动还没有提交，共 25 个文件，约 2400 行；这些改动还在工作区里，还没有 commit。")
	task = slices.Insert(task, 1, params{"key": "n3/reply", "turn": "n3", "level": "part", "kind": "reply", "reply": params{"messageId": "u", "text": "PR 有动静了告诉我"}})
	return slices.Concat(
		[]params{{"key": "u/user", "turn": "u", "level": "turn", "kind": "user", "user": params{"text": "PR 有动静了告诉我", "messageId": "u", "time": at(0, 1)}},
			{"key": "u/t0", "turn": "u", "level": "part", "kind": "assistant", "text": "好，我盯着。", "done": true, "messageId": "u-a"},
			{"key": "u/actions", "turn": "u", "level": "part", "kind": "actions", "actions": params{"messageId": "u-a", "hasContent": true, "time": at(0, 1), "duration": "Worked for 2s", "usage": []params{}, "tools": []string{}, "skills": []string{}}}},
		turn("n1", "routine", "am", "每日提醒", "例行任务 · 每日提醒", at(0, 2), "PR #826 的 CI 已经全部通过，21 项检查都通过了，合并状态也是 CLEAN，可以合并了。"),
		turn("n2", "heartbeat", "", "例行检查", "", at(0, 3), "周五记得回房东。"),
		task,
	)
}

func TestPersonalNoticesInChat(t *testing.T) {
	r := personalRig(t)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": noticeRows()})
	r.settle()
	r.Advance(time.Second)
	r.shot("personal-notices")
	r.store.theme.Set("dark")
	r.settle()
	r.shot("personal-notices-dark")
	r.store.theme.Set("light")
	r.settle()
	r.wantNo("来自例行任务")
	r.want("例行检查")
	body, ok := r.Find("PR #826 的 CI 已经全部通过，21 项检查都通过了，合并状态也是 CLEAN，可以合并了。")
	if !ok {
		t.Fatal("没有找到正文")
	}
	heading := r.bounds("查看例行任务 · 每日提醒")
	if gap := body.Y - heading.Y - heading.H; gap < 0 || gap > 16 {
		t.Fatalf("来源与正文相距 %v", gap)
	}
	r.click("查看例行任务 · 每日提醒")
	r.want("提醒我查看今天的日程。")
	r.click("对话")
	r.click("例行任务")
	r.want("1 项例行任务。")
	r.click("对话")
	r.click("查看后台运行 · 整理笔记")
	r.want("1 项例行任务。")
}
