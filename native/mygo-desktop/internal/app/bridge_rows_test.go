package app

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestNestedBridgeRows(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"hidden": 2, "rows": []any{
		params{"kind": "user", "key": "m/user", "turn": "m", "user": params{"text": "请检查文件", "messageId": "m"}},
		params{"kind": "activity", "key": "m/a0", "turn": "m", "activity": params{"running": true, "phases": []any{
			params{"kind": "tool", "verb": "等待确认", "tools": []any{params{"id": "c1", "tool": "Edit", "verb": "编辑", "object": "demo.go", "status": "waiting", "revision": "v1", "permissions": []any{params{"requestId": "r1", "title": "修改文件", "critical": true, "preview": "demo.go", "requireFullYes": true}}}}}}}},
		params{"kind": "status", "key": "m/status", "status": params{"label": "继续推进中", "suppressed": true}},
	}})
	r.settle()
	r.want("显示更早的消息")
	r.want("请检查文件")
	r.want("输入 yes 确认此操作")
	r.want("高风险操作")
	r.wantNo("继续推进中")
	r.click("允许一次")
	if len(r.backend.named("permission.resolve")) != 0 {
		t.Fatal("缺少确认不能提交")
	}
	r.timeline("s1", 1, 3, params{"stored": true, "rows": []any{
		params{"kind": "files", "key": "m/files", "files": []any{params{"path": "demo.go", "description": "更新文件 · demo.go"}}},
		params{"kind": "actions", "key": "m/actions", "turn": "m", "actions": params{"retry": "assistant-id", "duration": "Worked for 3s"}},
	}, "order": []string{"m/user", "m/files", "m/actions"}})
	r.settle()
	r.want("显示更早的消息")
	r.want("更新文件 · demo.go")
	r.wantNo("高风险操作")
	r.click("重新生成")
	if calls := r.backend.named("run.retry"); len(calls) != 1 || calls[0].Params["messageId"] != "assistant-id" {
		t.Fatal(calls)
	}
}
func TestBridgeDetailBlocks(t *testing.T) {
	var result ItemDetail
	if err := json.Unmarshal([]byte(`{"id":"c1","blocks":[{"kind":"parameters","fields":[{"name":"path","value":"test.go"}],"code":[{"name":"cmd","text":"go test"}]},{"kind":"command","exitCode":1,"output":"failed"},{"kind":"result","code":{"text":"result"}},{"kind":"diff","text":"+ test"}]}`), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Sections) != 5 || result.Sections[2].Text != "failed" || result.Sections[4].Kind != "diff" {
		t.Fatal(result)
	}
}
func TestMainSettingsAndFiles(t *testing.T) {
	r := started(t)
	r.store.currentComposer().text.Set("保留草稿")
	r.KeyPress(ui.Cmd, ui.KeyComma)
	r.settle()
	if !r.store.SettingsOpen() {
		t.Fatal("⌘, 没有打开设置")
	}
	// 设置在自己的窗口里，主窗口照常可用。
	r.wantNo("Biny 设置")
	if r.store.ModalOpen() {
		t.Fatal("设置打开时主窗口的快捷键不应失效")
	}
	r.KeyPress(ui.Cmd, ui.KeyP)
	r.Advance(500 * time.Millisecond)
	r.settle()
	r.want("工作区文件")
	r.click("收起工作区工具")
	if r.input() != "保留草稿" {
		t.Fatal("打开面板丢失输入框内容")
	}
}

func TestBridgeActionsDecodesTurnContext(t *testing.T) {
	var row RowData
	raw := `{"kind":"actions","key":"m/actions","turn":"m","actions":{"messageId":"a1","model":"gpt-5","duration":"12s","tools":["Bash","Edit"],"skills":["review"],"finish":{"reason":"stop","tone":"ok"},"memory":"已跳过","usage":[{"label":"输入","value":"1,234"},{"label":"输出","value":"56"}]}}`
	if err := json.Unmarshal([]byte(raw), &row); err != nil {
		t.Fatal(err)
	}
	if row.Model != "gpt-5" || len(row.TurnTools) != 2 || len(row.TurnSkills) != 1 || row.TurnFinish == nil || row.TurnFinish.Reason != "stop" || row.TurnFinish.Tone != "ok" || row.TurnMemory != "已跳过" {
		t.Fatalf("本轮上下文解码不完整：%+v", row)
	}
	if len(row.TurnUsage) != 2 || row.TurnUsage[0] != (TurnUsageItem{Label: "输入", Value: "1,234"}) || row.Tokens != "输入 1,234\n输出 56" {
		t.Fatalf("用量解码不完整：%+v / %q", row.TurnUsage, row.Tokens)
	}
	if got := turnContextCount(row); got != "2 个工具 · 1 个技能" {
		t.Fatalf("上下文计数不正确：%q", got)
	}
	if got := turnContextCount(RowData{TurnTools: []string{"Bash"}}); got != "1 个工具" {
		t.Fatalf("仅工具计数不正确：%q", got)
	}
	if got := turnContextCount(RowData{}); got != "0 个工具" {
		t.Fatalf("空上下文计数不正确：%q", got)
	}
}
