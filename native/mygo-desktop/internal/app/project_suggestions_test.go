package app

import (
	"errors"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func suggestionSnapshot(kind string) params {
	return params{
		"briefs": []any{params{"sessionId": "s1", "brief": params{"topic": "整理周报模板", "conclusions": []any{"周报按项目分段"}}}},
		"suggestions": []any{params{
			"id": "sug", "kind": kind, "status": "open", "name": "周报工具", "brief": "把周报做成工具", "focus": "模板已定", "reason": "三段对话都在说周报",
			"threads": []any{params{"sessionId": "s1", "projectId": "p1", "title": "会话一"}, params{"sessionId": "s2", "projectId": "p1", "title": "会话二"}},
		}},
		"projects": []any{},
	}
}

func suggestionRig(t *testing.T, kind string) *rig {
	t.Helper()
	r := newRig(t, 1200, 900)
	r.backend.set("threadBriefRequest", suggestionSnapshot(kind))
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.settle()
	return r
}

func (r *rig) briefCalls(action string) []map[string]any {
	var found []map[string]any
	for _, call := range r.backend.named("threadBriefRequest") {
		if in, _ := call.Args[0].(map[string]any); in["action"] == action {
			found = append(found, in)
		}
	}
	return found
}

func TestProjectSuggestionDraft(t *testing.T) {
	r := suggestionRig(t, "create")
	r.want("你有几段对话看起来是同一件事")
	r.shot("project-suggestion-banner")
	r.click("看看草稿")
	r.want("把这几段对话变成一个项目？")
	r.want("整理周报模板")
	r.want("周报按项目分段")
	r.shot("project-suggestion-dialog")

	r.click("不是这件事：会话二")
	r.want("包含的对话（1）")
	// 接受前先保存草稿。后台仍保留这条建议时（用户取消了选位置），弹窗不关闭。
	r.click("创建项目")
	revised := r.briefCalls("revise")
	if len(revised) != 1 || len(revised[0]["sessionIds"].([]any)) != 1 || revised[0]["sessionIds"].([]any)[0] != "s1" || revised[0]["name"] != "周报工具" {
		t.Fatalf("保存的草稿不对：%#v", revised)
	}
	if len(r.briefCalls("accept")) != 1 {
		t.Fatal("没有提交创建")
	}
	r.want("把这几段对话变成一个项目？")

	r.backend.set("threadBriefRequest", errors.New("模型不可用"))
	r.click("先不处理")
	r.want("模型不可用")
	r.backend.set("refreshProject", desk.Workspace{Project: desk.Project{ID: "p9", Name: "周报工具", Path: "/work/周报工具"}})
	r.backend.set("threadBriefRequest", params{"projects": []any{params{"projectId": "p9"}}})
	r.click("创建项目")
	r.wantNo("把这几段对话变成一个项目？")
	r.wantNo("看看草稿")
	if _, ok := r.store.catalog.project("p9"); !ok {
		t.Error("新项目没有出现在目录里")
	}
}

func TestProjectSuggestionLinkAndDismiss(t *testing.T) {
	r := suggestionRig(t, "link")
	r.want("这段对话像是你已有项目的一部分")
	r.click("看看草稿")
	r.want("归入项目")
	r.wantNo("选择保存位置")
	r.click("关闭")
	r.backend.set("threadBriefRequest", params{})
	r.click("先不处理")
	if calls := r.briefCalls("dismiss"); len(calls) != 1 || calls[0]["id"] != "sug" {
		t.Fatalf("忽略请求不对：%#v", calls)
	}
	r.wantNo("看看草稿")
}

func TestRestoresRecipesOnOpen(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.backend.holdOp("recipeSuggestions")
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	recipe := params{"id": "weekly", "title": "周报", "extractPrompt": "提取", "slots": []any{}}
	live := params{"sessionId": "s1", "id": "weekly", "title": "周报", "extractPrompt": "提取"}
	r.event(params{"type": "desktop", "method": "recipeReady", "payload": live})
	r.settle()
	r.click("忽略此提示")
	// 读取比用户操作慢时，已忽略的建议不能再冒出来。
	r.answer("recipeSuggestions", 0, []any{recipe, params{"id": "other", "title": "月报", "extractPrompt": "提取", "slots": []any{}}}, nil)
	r.want("月报")
	r.wantNo("周报")
}

func TestNotificationOpensSession(t *testing.T) {
	r := newRig(t, 1000, 700)
	var title, body string
	var open func()
	r.store.platform.Notify = func(a, b string, _ bool, fn func()) { title, body, open = a, b, fn }
	r.ready(sessionOne, sessionTwo)
	r.event(params{"type": "desktop", "method": "notify", "payload": params{"projectId": "p1", "sessionId": "s2", "title": "Biny 等待权限", "body": "运行命令 · Bash"}})
	if title != "Biny 等待权限" || body != "运行命令 · Bash" {
		t.Fatalf("通知内容不对：%q %q", title, body)
	}
	open()
	r.settle()
	if calls := r.backend.named("session.open"); len(calls) != 1 || calls[0].Params["sessionId"] != "s2" {
		t.Fatalf("点按通知应打开会话：%#v", calls)
	}
}
