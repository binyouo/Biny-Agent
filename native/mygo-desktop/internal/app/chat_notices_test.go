package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestRecipeAndSkillExtractionNotices(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.event(params{"type": "desktop", "method": "recipeReady", "payload": params{
		"sessionId": "s1", "id": "repeatable-doc-task", "title": "周报", "description": "已有多份文档",
		"extractPrompt": "/skill 把周报整理成技能", "slots": []any{params{"key": "doc", "label": "文档", "filled": true}},
	}})
	r.settle()
	r.want("周报")
	r.want("提取")
	r.want("忽略此提示")
	r.click("忽略此提示")
	args := r.backend.named("recipeState")[0].Args
	if len(args) != 4 || args[0] != "p1" || args[1] != "s1" || args[2] != "repeatable-doc-task" || args[3] != "dismissed" {
		t.Fatalf("dismiss args: %#v", args)
	}
	r.wantNo("忽略此提示")

	r.event(params{"type": "desktop", "method": "recipeReady", "payload": params{
		"sessionId": "s1", "id": "repeatable-doc-task", "title": "周报", "extractPrompt": "提取周报技能",
	}})
	r.settle()
	r.click("提取")
	if got := r.input(); got != "提取周报技能" {
		t.Fatalf("extract prompt: %q", got)
	}
	args = r.backend.named("recipeState")[1].Args
	if len(args) != 4 || args[3] != "extracted" {
		t.Fatalf("extract args: %#v", args)
	}

	r.event(params{"type": "desktop", "method": "skillExtraction", "payload": params{"sessionId": "s1", "runId": "r1", "stage": "extracting"}})
	r.settle()
	r.want("正在提取技能…")
	r.event(params{"type": "desktop", "method": "skillExtraction", "payload": params{"sessionId": "s1", "runId": "r2", "stage": "done", "skillName": "weekly-report", "skillDescription": "整理周报"}})
	r.settle()
	r.want("已提取新技能")
	r.want("weekly-report")
	r.want("关闭技能提取提示")
	r.click("关闭技能提取提示")
	r.wantNo("已提取新技能")
}

func TestPendingApprovalsBanner(t *testing.T) {
	r := started(t)
	r.store.personalPath = "/work/示例项目"
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	// 目录收到另一个会话进入等待授权后，个人助手里会汇总它。
	r.store.personalMain.Set(r.store.here())
	r.store.catalog.sessions.Set([]desk.Session{
		{ID: "s1", ProjectID: "p1", Title: "主对话", Status: "completed"},
		{ID: "s2", ProjectID: "p1", Title: "后台任务", Status: "waiting_permission"},
	})
	r.settle()
	if !r.store.isPersonalViewing() {
		t.Fatalf("not personal: path=%q workspace=%+v", r.store.personalPath, r.store.workspace.Peek().Project)
	}
	if items := r.store.pendingApprovalItems(); len(items) != 1 {
		t.Fatalf("items=%+v sessions=%+v", items, r.store.catalog.sessions.Peek())
	}
	r.want("1 个会话在等你授权")
	r.want("后台任务")
	r.backend.holdOp("session.open")
	r.click("后台任务 · 示例项目")
	r.Advance(50 * time.Millisecond)
	calls := r.backend.named("session.open")
	if len(calls) == 0 || calls[len(calls)-1].Params["projectId"] != "p1" || calls[len(calls)-1].Params["sessionId"] != "s2" {
		t.Fatalf("open approval session: %#v", calls)
	}
}

func TestSessionLimitBanner(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.holdOp("duplicateSession")
	r.state("s1", func(state *SessionState) {
		state.Limits = &SessionLimits{NearSizeLimit: true, SizeBytes: 9 * 1024 * 1024, EventCount: 1234, MaxSizeBytes: 10 * 1024 * 1024, MaxEvents: 5000}
	})
	r.settle()
	r.want("分叉新会话")
	r.want("9.0 MB / 10 MB")
	r.click("分叉新会话")
	if calls := r.backend.named("duplicateSession"); len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "s1" {
		t.Fatalf("branch request: %#v", calls)
	}
	r.click("忽略会话大小提示")
	r.wantNo("分叉新会话")
}

func TestCompactionSummaryOpensOnClick(t *testing.T) {
	r := started(t)
	var row, bare RowData
	for body, into := range map[string]*RowData{
		`{"key":"c1","kind":"compaction","turn":"t1","compaction":{"title":"上下文已压缩 · 12 条消息已摘要","summary":"## 已完成\n\n- 搬完**数据库**"}}`: &row,
		`{"key":"c2","kind":"compaction","turn":"t2","compaction":{"title":"上下文已压缩"}}`:                                               &bare,
	} {
		if err := json.Unmarshal([]byte(body), into); err != nil {
			t.Fatal(err)
		}
	}
	r.open("s1", 1, row, bare)
	r.state("s1", func(*SessionState) {})
	r.want("上下文已压缩 · 12 条消息已摘要")
	r.wantNo("搬完")
	r.click("上下文已压缩 · 12 条消息已摘要")
	r.settle()
	r.want("搬完")
	r.wantNo("**")
	r.click("上下文已压缩 · 12 条消息已摘要")
	r.wait()
	r.wantNo("搬完")
}

func TestSavedMessagesExplainThatNothingWasSent(t *testing.T) {
	r := started(t)
	var row RowData
	if err := json.Unmarshal([]byte(`{"key":"saved","kind":"saved","turn":"t1","saved":{"messages":[
		{"id":"m1","label":"排队消息","text":"第二步","attachments":[{"name":"图.png","path":"@attachments/图.png"}]}]}}`), &row); err != nil {
		t.Fatal(err)
	}
	r.open("s1", 1, row)
	r.state("s1", func(*SessionState) {})
	r.want("以下消息已保存，但没有发出")
	r.want("不会自动执行，需要时请复制后重新发送。\n排队消息\n第二步\n附件 图.png @attachments/图.png")
}

func TestMemoryExtractionFailingNotice(t *testing.T) {
	r := started(t)
	r.event(params{"type": "desktop", "method": "memoryExtractionFailing", "payload": params{"model": "demo-mini", "error": "403 model not available", "stoodIn": "demo-large"}})
	r.settle()
	r.want("记忆工具模型用不了，这次改用了 demo-large。demo-mini：403 model not available。可在「设置 → 记忆」里更换模型。")
}
