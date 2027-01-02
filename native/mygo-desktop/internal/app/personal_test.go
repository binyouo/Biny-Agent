package app

import (
	"errors"
	"slices"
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
		"runs": []params{
			{"kind": "dispatch", "id": "bg-000000000001", "title": "整理笔记", "status": "running", "projectId": "p1", "sessionId": "s2", "startedAt": now.Add(-4 * time.Minute)},
			{"kind": "routine", "title": "同步日历", "status": "failed", "projectId": "p1", "sessionId": "s2", "summary": "连接超时", "startedAt": at(0, 9)},
		},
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

// 主对话只留说过的话：过程、文件清单和用时都不画，也没有别的页签。
func TestPersonalBubbles(t *testing.T) {
	r := personalRig(t)
	if calls := r.backend.named("session.open"); len(calls) != 1 || calls[0].Params["paged"] != true {
		t.Fatalf("主对话未按检查点分页 %+v", calls)
	}
	r.Advance(time.Second)
	r.shot("personal-chat")
	r.want("任务输入", "Biny")
	// 主对话借用某个目录时，不当成那里的项目派出的事。
	r.wantNo("由「示例项目」统筹")
	for _, label := range []string{"今日", "例行任务", "思考与工具调用", "展开活动", "展开全部"} {
		r.wantNo(label)
	}
	for _, row := range r.store.stream().rows {
		if row.Kind == "activity" || row.Kind == "files" || row.Kind == "status" {
			t.Fatalf("主对话里画了过程 %s", row.Kind)
		}
	}
	// 同样的内容在普通会话里照旧显示过程。
	r.store.personalMain.Set(desk.SessionRef{})
	r.settle()
	r.want("思考与工具调用")
}

func TestPersonalDoing(t *testing.T) {
	r := personalRig(t)
	r.state("s1", func(s *SessionState) { s.Busy = true })
	at := time.Now().Format(time.RFC3339)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "u/user", "turn": "u", "level": "turn", "kind": "user", "user": params{"text": "查一下明天天气", "messageId": "u", "time": at}},
		{"key": "u/status", "turn": "u", "level": "part", "kind": "status", "status": params{"label": "模型请求失败，正在重试", "orb": "connecting"}},
	}})
	r.settle()
	r.want("Biny · 模型请求失败，正在重试")
	r.shot("personal-doing")
	r.state("s1", func(s *SessionState) { s.Busy = false })
	r.settle()
	r.Advance(time.Second)
	r.wantNo("Biny · 模型请求失败，正在重试")
}

func TestPersonalDock(t *testing.T) {
	r := personalRig(t)
	r.want("更新文档", "需要写入文件 · notes.md · 来自 整理笔记")
	r.backend.holdOp("personalAction")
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
	r.click("1 个在运行")
	r.Advance(time.Second)
	r.shot("personal-running")
	r.want("最近", "同步日历")
	r.click("停止")
	calls = r.backend.named("personalAction")
	action = calls[len(calls)-1].Args[0].(map[string]any)
	if len(calls) != 2 || action["kind"] != "stop-run" || action["runId"] != "bg-000000000001" {
		t.Fatal(calls)
	}
	r.answer("personalAction", 1, nil, nil)
	r.click("整理笔记")
	r.timeline("s2", 2, 1, params{"reset": true, "rows": []RowData{userRow("m2", "后台对话")}})
	r.settle()
	r.want("后台对话")
	r.wantNo("1 个在运行")
	n := len(r.backend.named("personalOverview"))
	r.Advance(31 * time.Second)
	r.settle()
	if len(r.backend.named("personalOverview")) != n {
		t.Fatal("离开主对话后仍在轮询")
	}
}

// 没有在运行的，但今天有没做成的，入口仍然留着。
func TestPersonalFailedRuns(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.ready(sessionOne)
	data := personalFixture()
	data["runs"] = data["runs"].([]params)[1:]
	r.backend.set("personalOverview", data)
	r.store.personalMain.Set(personalRef)
	r.open("s1", 1, userRow("u", "测试"))
	r.settle()
	r.want("1 个没做成")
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
	r.settle()
	r.want("需要手动确认")
	if _, ok := r.AccessByRole(ui.RoleButton, "批准"); ok {
		t.Fatal("需要手动确认时不能快捷批准")
	}
	r.click("打开处理")
	r.timeline("s2", 2, 1, params{"reset": true})
	r.wantNo("需要手动确认")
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
	r.wantNo("更新文档")
	r.store.personalMain.Set(personalRef)
	r.settle()
	r.Advance(time.Second)
	r.shot("personal-compact")
	if box := r.bounds("批准"); box.X+box.W > 800 {
		t.Fatalf("按钮超出窗口 %+v", box)
	}
	r.store.personalMain.Set(desk.SessionRef{})
	r.settle()
	r.wantNo("更新文档")
	r.want("任务输入")
}

func TestPersonalNote(t *testing.T) {
	r := personalRig(t)
	const text = "少说「家人的重要日子」这类，除非很要紧。"
	r.backend.set("personalAddPreference", []params{{"id": "pref-00000001", "text": text}})
	rows := func(replies ...string) []params {
		rows := noticeRows()
		rows = rows[:slices.IndexFunc(rows, func(row params) bool { return row["key"] == "n3/notice" })]
		note := params{"why": "你上周说妈妈周日生日，到时候要打电话。", "topic": "家人的重要日子"}
		if len(replies) > 0 {
			note["replies"] = replies
		}
		at := slices.IndexFunc(rows, func(row params) bool { return row["key"] == "n2/reactions" })
		return slices.Insert(rows, at, params{"key": "n2/note", "turn": "n2", "level": "part", "kind": "note", "note": note})
	}
	r.timeline("s1", 1, 2, params{"reset": true, "rows": rows("今晚提醒我打", "已经打过了")})
	r.settle()
	r.click("为什么现在说这个")
	r.Advance(time.Second)
	r.settle()
	r.shot("personal-note")
	r.want("你上周说妈妈周日生日，到时候要打电话。")
	r.click("少说这类")
	r.settle()
	r.want("好，以后少说「家人的重要日子」这类。")
	if calls := r.backend.named("personalAddPreference"); len(calls) != 1 || calls[0].Args[0] != text {
		t.Fatal(calls)
	}
	r.shot("personal-note-less")
	r.click("撤销")
	r.settle()
	if calls := r.backend.named("personalRemovePreference"); len(calls) != 1 || calls[0].Args[0] != "pref-00000001" {
		t.Fatal(calls)
	}
	r.want("少说这类")
	r.typeMessage("没写完的草稿")
	r.click("今晚提醒我打")
	r.settle()
	r.wantNo("已经打过了")
	sent := r.backend.named("send")
	if len(sent) != 1 || sent[0].Params["text"] != "今晚提醒我打" {
		t.Fatalf("快捷回应没有发出 %+v", sent)
	}
	if got := r.input(); got != "没写完的草稿" {
		t.Fatal(got)
	}
}

func TestPersonalHandedProject(t *testing.T) {
	r := personalRig(t)
	r.backend.set("projectMain", desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "u/user", "turn": "u", "level": "turn", "kind": "user", "user": params{"text": "账本 App 加一个按月汇总", "messageId": "u"}},
		{"key": "u/h", "turn": "u", "level": "step", "kind": "project", "project": params{"projectId": "p1", "name": "账本 App"}},
		{"key": "u/t0", "turn": "u", "level": "part", "kind": "assistant", "text": "好，项目那边接手了。", "done": true, "messageId": "u-a"},
	}})
	r.settle()
	r.shot("personal-handoff")
	before := len(r.backend.named("projectMain"))
	r.click("交给「账本 App」项目了")
	if calls := r.backend.named("projectMain"); len(calls) != before+1 || calls[before].Args[0] != "p1" {
		t.Fatal(calls)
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
	task := turn("n3", "task", "bg-000000000001", "整理笔记", "后台运行 · 整理笔记", at(0, 4), "#835 和 #836 的 CI 都全部通过了，23 项检查全部通过，merge 状态 CLEAN，随时可以合并。main 上昨晚那批改动还没有提交，共 25 个文件，约 2400 行；这些改动还在工作区里，还没有 commit。")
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
	r.settle()
	if !r.store.SettingsOpen() {
		t.Fatal("例行任务没有打开设置")
	}
	r.store.CloseSettings(func(bool) {})
	r.settle()
	r.click("查看后台运行 · 整理笔记")
	if calls := r.backend.named("session.open"); len(calls) != 2 || calls[1].Params["sessionId"] != "s2" {
		t.Fatalf("没有打开那次运行 %+v", calls)
	}
}
