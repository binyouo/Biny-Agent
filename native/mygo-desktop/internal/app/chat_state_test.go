package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// 项目还没读出来时写下的内容，要接到随后显示的输入区里。
func TestTextTypedBeforeProjectLoadsIsKept(t *testing.T) {
	r := newRig(t, 1000, 720)
	r.backend.holdOp("bootstrap")
	r.ready(sessionOne)
	r.store.currentComposer().draft.reset(draftText{Value: "早写的内容"})
	r.answer("bootstrap", 0, r.backend.results["bootstrap"], nil)
	if r.input() != "早写的内容" {
		t.Fatalf("启动完成后内容丢失：%q", r.input())
	}
	if err := r.Click("任务输入"); err != nil {
		t.Fatal(err)
	}
	r.Key(0, ui.KeyEnter)
	r.settle()
	if sends := r.backend.named("send"); len(sends) != 1 || sends[0].Params["text"] != "早写的内容" || sends[0].Params["projectId"] != "p1" {
		t.Fatalf("应能照常发出：%+v", sends)
	}
}

func TestStartupReadFailureCanRetry(t *testing.T) {
	r := newRig(t, 1000, 720)
	r.backend.holdOp("bootstrap")
	r.ready(sessionOne)
	r.answer("bootstrap", 0, nil, errors.New("配置文件损坏"))
	r.want("无法读取设置和项目")
	r.want("配置文件损坏")
	r.click("重试")
	r.answer("bootstrap", 1, r.backend.results["bootstrap"], nil)
	r.wantNo("无法读取设置和项目")
	r.showPast()
	r.want("会话一")
}

// 发送失败只在原来的会话里显示原因，别的会话只收到一条提示。
func TestFailedSendStaysWithItsSession(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.backend.holdOp("send")
	r.typeMessage("会失败的消息")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.open("s2", 1)
	r.state("s2", func(*SessionState) {})
	r.answer("send", 0, nil, &bridge.Error{Code: "rejected", Message: "额度不足"})
	r.want("有一条消息没有发送成功")
	if failure := r.store.currentComposer().failure.Peek(); failure != "" || r.input() != "" {
		t.Fatalf("另一个会话不应显示这次失败：%q %q", failure, r.input())
	}
	r.open("s1", 2)
	r.state("s1", func(*SessionState) {})
	if failure := r.store.currentComposer().failure.Peek(); failure != "额度不足" || r.input() != "会失败的消息" {
		t.Fatalf("回到原会话应看到原因和原文：%q %q", failure, r.input())
	}
}

// 准备发送期间去看别的会话，消息照常发往原来的会话。
func TestMessageIsSentAfterLeavingDuringPreparation(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.backend.holdOp("preparePrompt")
	r.typeMessage("准备期间离开")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.open("s2", 1)
	r.state("s2", func(*SessionState) {})
	r.answer("preparePrompt", 0, nil, nil)
	if sends := r.backend.named("send"); len(sends) != 1 || sends[0].Params["sessionId"] != "s1" || sends[0].Params["text"] != "准备期间离开" {
		t.Fatalf("消息应发往原来的会话：%+v", sends)
	}
	if session := r.store.session.Peek(); session != "s2" {
		t.Fatalf("不应跳回原来的会话：%q", session)
	}
}

// 后台正忙时发送会改为排队，列进队列后不再另外显示「正在发送」。
func TestQueuedMessageLeavesPendingState(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.backend.holdOp("send")
	r.typeMessage("被改为排队")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.want("正在发送…")
	id := r.backend.named("send")[0].Params["messageId"].(string)
	r.state("s1", func(s *SessionState) {
		s.Busy, s.RunID, s.Queued = true, "run-1", []QueuedMessage{{MessageID: id, Text: "被改为排队"}}
	})
	r.settle()
	r.wantNo("正在发送…")
}

// 命令没有带走附件，失败后文字要放回来。
func TestFailedCommandRestoresTextNextToAttachments(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.store.currentComposer().files.Set([]Attachment{{Name: "a.png", Path: "/tmp/a.png"}})
	r.backend.set("runSlashCommand", errors.New("目标没有保存"))
	r.typeMessage("/goal 整理文档")
	r.Key(0, ui.KeyEnter)
	r.settle()
	if len(r.backend.named("runSlashCommand")) != 1 || r.input() != "/goal 整理文档" {
		t.Fatalf("命令失败后文字丢失：%q", r.input())
	}
	if files := r.store.currentComposer().files.Peek(); len(files) != 1 {
		t.Fatalf("附件不应受影响：%+v", files)
	}
}

// 后台答复过停止请求而任务仍在运行时，可以再按一次。
func TestStopCanBeRepeatedWhenRunContinues(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("m1", "开始"))
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.click("暂停生成")
	r.click("正在暂停")
	if stops := r.backend.named("run.stop"); len(stops) != 2 || stops[1].Params["runId"] != "run-1" {
		t.Fatalf("应能再次请求停止：%+v", stops)
	}
}

// 没打开过的项目只有首页会话，其中可能多数是侧栏不显示的后台会话，更早的会话仍要能读到。
func TestOlderSessionsReachableBehindBackgroundSessions(t *testing.T) {
	r := newRig(t, 1000, 720)
	r.ready(sessionOne)
	sessions := r.store.catalog.sessions.Peek()
	for i := range sessionPageSize {
		sessions = append(sessions, desk.Session{ID: fmt.Sprintf("b%d", i), ProjectID: "p2", Title: "后台", Status: "completed", Background: json.RawMessage(`{"kind":"automation"}`)})
	}
	r.store.catalog.projects.Set(append(r.store.catalog.projects.Peek(), desk.Project{ID: "p2", Name: "另一个项目", Path: "/work/another"}))
	r.store.catalog.sessions.Set(sessions)
	r.settle()
	if !r.store.side.canLoadRoots("p2") {
		t.Fatal("后台会话占满首页时，应能继续读取更早的会话")
	}
}

// 子代理还在运行时，一次读取失败后要自动再读。
func TestRunningTaskReadsAgainAfterFailure(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("task.read", errors.New("暂时读不到"))
	openTaskRow(t, r)
	r.settle()
	first := len(r.backend.named("task.read"))
	if first == 0 {
		t.Fatal("没有读取子代理记录")
	}
	r.Advance(6 * time.Second)
	r.settle()
	if again := len(r.backend.named("task.read")); again <= first {
		t.Fatalf("读取失败后没有再试：%d → %d", first, again)
	}
}

// 新任务换目标项目时，写好的文字跟着走，工具和技能换成那个项目的。
func TestChoosingProjectCarriesText(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.ready(sessionOne)
	r.store.catalog.projects.Set(append(r.store.catalog.projects.Peek(), desk.Project{ID: "p2", Name: "另一个项目", Path: "/work/another"}))
	r.typeMessage("换个项目做")
	r.store.currentComposer().files.Set([]Attachment{{Name: "a.png", Path: "/tmp/a.png"}})
	r.store.chooseProject("p2")
	r.settle()
	if r.input() != "换个项目做" {
		t.Fatalf("换项目后文字丢失：%q", r.input())
	}
	r.want("附件属于原来的项目")
	if reads := r.backend.named("composer.catalog"); len(reads) == 0 || reads[len(reads)-1].Params["projectId"] != "p2" {
		t.Fatalf("应读取目标项目的工具和技能：%+v", reads)
	}
	// 目标项目已经有草稿时各留各的。
	r.store.chooseProject("p1")
	r.settle()
	r.store.currentComposer().draft.reset(draftText{Value: "原项目的新草稿"})
	r.store.composer(draftKey("p2", "")).draft.reset(draftText{Value: "目标项目的草稿"})
	r.store.chooseProject("p2")
	r.settle()
	if r.input() != "目标项目的草稿" {
		t.Fatalf("不应覆盖目标项目的草稿：%q", r.input())
	}
}

// 编辑后重新生成要沿用输入框里的工具、技能和快速模式。
func TestEditSendsCurrentCapabilities(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.backend.set("run.edit", Receipt{SessionID: "s1"})
	r.store.catalog.update(desk.SessionRef{ProjectID: "p1", SessionID: "s1"}, func(session desk.Session) desk.Session {
		session.ToolSelection = json.RawMessage(`{"tools":["Read"],"mcpServers":[]}`)
		return session
	})
	c := r.store.currentComposer()
	r.click("编辑消息")
	r.settle()
	c.edit.Peek().text.Set("改过的问题")
	r.settle()
	r.Key(0, ui.KeyEnter)
	r.settle()
	calls := r.backend.named("run.edit")
	if len(calls) != 1 {
		t.Fatalf("编辑请求不正确：%+v", calls)
	}
	selected, _ := calls[0].Params["capabilities"].(map[string]any)
	if fmt.Sprint(selected["tools"]) != "[Read]" || calls[0].Params["fastMode"] != false {
		t.Fatalf("编辑请求没有带上工具选择：%+v", calls[0].Params)
	}
}

// 目标由后台自动续跑，开始前要把输入框里的设置交给会话。
func TestGoalCommandCarriesSettings(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("composer.catalog", demoCatalog)
	r.ready(sessionOne)
	c := r.store.currentComposer()
	c.setTools(toolSelection{Tools: capability{Names: []string{"Read"}}})
	c.isolated.Set(true)
	r.typeMessage("/goal 整理文档")
	r.Key(0, ui.KeyEnter)
	r.settle()
	calls := r.backend.named("runSlashCommand")
	if len(calls) != 1 || len(calls[0].Args) != 4 {
		t.Fatalf("目标命令不正确：%+v", calls)
	}
	settings, _ := calls[0].Args[3].(map[string]any)
	tools, _ := settings["toolSelection"].(map[string]any)
	if settings["isolated"] != true || settings["fastMode"] != false || fmt.Sprint(tools["tools"]) != "[Read]" {
		t.Fatalf("目标命令没有带上设置：%+v", settings)
	}
}
