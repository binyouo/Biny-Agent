package settings

import "testing"

func TestImportsPage(t *testing.T) {
	r := newRig(t, 1440, 920)
	snapshot := applicationImportSnapshot{
		Sources: []struct {
			Source, Label, Description string
			Detected                   bool
		}{
			{Source: "claude", Label: "Claude Code", Detected: true},
			{Source: "codex", Label: "Codex", Detected: false},
		},
		History: []applicationImportHistory{{ID: "h1", Source: "claude", Label: "Claude Code", Time: "2026-12-17T08:00:00Z", WorkspaceRoot: "/work/示例 项目", Results: []applicationImportResult{{ID: "r1", Category: "sessions", Label: "会话 A", Status: "imported"}}}},
		Sync:    applicationImportSync{Enabled: false, HasSelection: true, Selections: []applicationImportSelection{{Source: "claude", Label: "Claude Code", WorkspaceRoot: "/data/projects/p1", ProjectID: "p1", ItemIDs: []string{"s1"}}}},
	}
	r.backend.set("applicationImports", snapshot)
	preview := applicationImportPreview{ID: "pv1", Source: "claude", Label: "Claude Code", Items: []applicationImportItem{
		{ID: "s1", Category: "sessions", Label: "会话 A", Detail: "3 条消息"},
		{ID: "settings", Category: "settings", Label: "模型配置", Detail: "默认模型"},
	}}
	r.backend.set("previewApplicationImport", func(args []any) any {
		if args[0] == "chatgpt" {
			return nil
		}
		return preview
	})
	r.backend.set("runApplicationImport", func(args []any) any { return applicationImportHistory{ID: "h2"} })
	r.backend.set("setApplicationImportSync", func(args []any) any {
		snapshot.Sync.Enabled = args[0].(bool)
		return snapshot
	})
	r.backend.set("syncApplicationImports", func([]any) any { return snapshot })
	r.backend.set("configureApplicationImportSync", func([]any) any { return snapshot })

	r.open("导入")
	r.want("Claude Code", "Codex", "未检测到", "从 Claude Code 导入")
	r.wantNo("会话 A")
	r.click("从 Claude Code 导入")
	r.want("会话 A")
	r.click("选择文件")
	if len(r.backend.named("previewApplicationImport")) != 1 {
		t.Fatal("ChatGPT 取消选择后不应打开预览")
	}
	r.wantNo("2 项已选")
	r.click("预览导入")
	r.want("从 Claude Code 导入", "模型配置", "1 项已选")
	r.click("选择 模型配置")
	r.want("2 项已选")
	r.click("导入所选内容")
	args := r.last("runApplicationImport")[0].(map[string]any)
	if args["previewId"] != "pv1" || args["projectId"] != "p1" {
		t.Fatal(args)
	}
	if ids, _ := args["itemIds"].([]any); len(ids) != 2 {
		t.Fatal(args)
	}
	r.click("保持导入同步")
	if args := r.last("setApplicationImportSync"); len(args) != 1 || args[0] != true {
		t.Fatal(args)
	}
	r.click("立即检查")
	r.last("syncApplicationImports")
	r.click("自定义")
	r.want("要同步的内容", "调整")
	r.click("调整")
	r.want("从 Claude Code 导入", "1 项已选")
	r.click("选择 会话 A")
	r.want("0 项已选")
	r.click("保存同步选择")
	args = r.last("configureApplicationImportSync")[0].(map[string]any)
	if ids, ok := args["itemIds"].([]any); !ok || len(ids) != 0 || args["previewId"] != "pv1" {
		t.Fatal(args)
	}
	r.shot("imports")
}
