package settings

import (
	"errors"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func TestGeneralAppearance(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("通用")
	r.want("启动与通知", "模型", "工具模型", "工具模型思考强度", "视觉模型", "Coding Agent", "ACP Providers")
	r.shot("general-default")
	r.open("外观")
	r.want("主题", "字体", "布局", "代码字体", "界面密度", "聊天宽度")
	r.shot("appearance-default")
	if _, ok := r.Find("恢复默认主题"); ok {
		t.Error("没改过的设置不应显示恢复默认")
	}
	r.click("深色")
	r.want("恢复默认主题")
	if theme := str(r.last("previewAppearance")[0], "themePreference"); theme != "dark" {
		t.Errorf("没有预览主题：%v", theme)
	}
	r.pick("界面字体", "宋体")
	r.enter("字体大小", "18")
	if size := num(r.last("previewAppearance")[0], "fontPreference", "size"); size != 18 {
		t.Errorf("没有预览字号：%v", size)
	}
	r.enter("字体大小", "99")
	r.click("搜索设置")
	if size := r.c.draft.get("fontPreference", "size"); size != float64(kit.MaxFontSize) {
		t.Errorf("离开输入框时应收到上限：%v", size)
	}
	r.enter("字体大小", "18")
	input := r.saved()
	if str(input, "themePreference") != "dark" || str(input, "fontPreference", "family") != "Songti SC" || num(input, "fontPreference", "size") != 18 {
		t.Errorf("提交内容不对：%v", input)
	}
	r.click("恢复默认字体大小")
	if r.c.draft.get("fontPreference", "size") != 13.0 || r.c.draft.get("fontPreference", "family") != "Songti SC" {
		t.Error("应只恢复字体大小")
	}
	// 关闭时先保存，不再询问。
	r.press(ui.KeyEscape)
	for i := 0; i < 50 && r.c.IsOpen(); i++ {
		time.Sleep(10 * time.Millisecond)
		r.settle()
	}
	if r.c.IsOpen() {
		t.Error("没有关闭")
	}
	if size := num(r.last("saveSettings")[1], "fontPreference", "size"); size != 13 {
		t.Errorf("关闭前没有保存恢复的字体：%v", size)
	}
}

func TestGeneralWithoutProjectSavesDirectly(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.project.Set(false)
	r.open("外观")
	r.click("深色")
	if got := r.last("setThemePreference")[0]; got != "dark" {
		t.Errorf("没有直接保存主题：%v", got)
	}
}

func TestGeneralScrolled(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("通用")
	r.c.scroll.ScrollTo(0, 2000)
	r.settle()
	r.shot("general-bottom")
	r.click("失焦时自动隐藏")
	if got := r.last("setQuickChatSettings")[0]; !yes(got, "autoHideOnBlur") {
		t.Errorf("没有保存悬浮窗口设置：%v", got)
	}
}

func TestToolModel(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("通用")
	r.click("工具模型")
	r.Advance(300 * time.Millisecond)
	r.want("自动选择", "mock-model")
	r.shot("general-model-picker")
	r.backend.set("testToolModel", doc{"ok": true, "latencyMs": 1234, "tools": []any{"Bash"}, "inputPerMillionTokens": 0.1, "outputPerMillionTokens": 0.4})
	r.enter("搜索模型或服务商", "没有")
	r.want("没有匹配的模型")
	r.enter("搜索模型或服务商", "mock")
	r.press(ui.KeyEnter)
	models := fields(fields(r.last("saveSettings")[1]), "models")
	if str(models, "toolModel", "alias") != "mock/mock-model" || len(models) != 3 {
		t.Errorf("提交内容不对：%v", models)
	}
	if len(r.committed) != 1 || r.committed[0] != "models:" {
		t.Errorf("没有通知主窗口：%v", r.committed)
	}
	// 换模型后自动用真实的选工具请求测试一次。
	if got := r.last("testToolModel"); len(got) != 1 || got[0] != "p1" {
		t.Errorf("没有测试新选的工具模型：%v", got)
	}
	r.want("测试通过", "耗时 1.2 秒 · 选择的工具 Bash · 每百万 token 输入 $0.1、输出 $0.4")
	r.backend.set("testToolModel", doc{"ok": true, "latencyMs": 6000, "concern": "unusable", "tools": []any{"Glob"}})
	r.click("测试模型")
	r.want("模型太慢，不适合后台任务，请选择其他模型", "耗时 6.0 秒 · 选择的工具 Glob")
	r.backend.set("testToolModel", errors.New("连接被拒绝"))
	r.click("测试模型")
	r.want("测试失败", "连接被拒绝")
	r.click("高")
	if models := fields(fields(r.last("saveSettings")[1]), "models"); str(models, "toolModelThinking") != "high" || len(models) != 3 {
		t.Errorf("没有保存思考强度：%v", models)
	}
	r.backend.set("saveSettings", errors.New("磁盘已满"))
	r.click("启用视觉模型")
	r.want("磁盘已满")
}

// 改回自动选择时，后台的回执里没有 toolModel，界面要跟着显示自动选出的模型。
func TestToolModelBackToAutomatic(t *testing.T) {
	r := newRig(t, 1240, 820)
	models := fields(r.snapshot, "models")
	models["toolModel"], models["resolvedToolModel"] = "mock/mock-model", "mock/mock-model"
	r.backend.set("saveSettings", doc{"status": "committed", "modelSelection": doc{"projectId": "p1", "hasRunningTasks": false, "preferenceRevision": 1, "configRevision": "config:2", "models": doc{"visionModelEnabled": false}}})
	r.open("通用")
	r.click("工具模型")
	r.Advance(300 * time.Millisecond)
	r.click("自动选择")
	if input := fields(fields(r.last("saveSettings")[1]), "models"); !same(input["toolModel"], doc{}) {
		t.Fatalf("应提交空的工具模型：%v", input)
	}
	saved := fields(r.c.draft.snapshot.Peek(), "models")
	if has(saved, "toolModel") || has(saved, "resolvedToolModel") || len(list(saved, "configured")) == 0 || at(saved, "visionModelEnabled") != false {
		t.Errorf("保存后的模型设置不对：%v", saved)
	}
	if str(r.c.draft.snapshot.Peek(), "configRevision") != "config:2" {
		t.Error("没有换上新的配置版本")
	}
	r.want("暂无可用工具模型，请先在「模型供应商」中配置。")
}

// 换掉模型后，之前那个模型的测试结果不再出现。
func TestLateModelTestIsDropped(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("通用")
	var test *modelTest
	ui.Untrack(func() any { test = r.c.modelTest(); return nil })
	r.backend.holdOp("testModelConfiguration")
	test.run(doc{"alias": "first"})
	r.settle()
	test.clear()
	if test.running.Peek() {
		t.Error("换模型后应能立即测试新的模型")
	}
	r.reply("testModelConfiguration", doc{"ok": false, "message": "旧模型的错误"}, nil)
	if test.last.Peek() != nil {
		t.Errorf("显示了旧模型的结果：%v", test.last.Peek())
	}
}

// 自动选出的型号没有添加过时，也要显示它的名称，并且可以测试。
func TestToolModelDetectedOutsideCatalog(t *testing.T) {
	r := newRig(t, 1240, 820)
	fields(r.snapshot, "models")["resolvedToolModel"] = "official/gpt-4o-mini"
	r.open("通用")
	r.want("gpt-4o-mini", "自动")
	r.wantNo("暂无可用工具模型")
	r.backend.set("testToolModel", doc{"ok": true, "latencyMs": 900, "tools": []any{"Bash"}})
	r.click("测试模型")
	r.want("测试通过")
}

func TestCodingAgent(t *testing.T) {
	r := newRig(t, 1240, 820)
	models := fields(r.snapshot, "models")
	for _, item := range [][2]string{{"claude-code-acp", "Claude Code (ACP)"}, {"antigravity-acp", "Antigravity CLI (ACP)"}, {"gemini-acp", "Gemini CLI (ACP)"}, {"codex-acp", "Codex CLI (ACP)"}} {
		models["connections"] = append(list(models, "connections"), doc{"providerAlias": item[0], "providerType": "acp", "displayName": item[1], "enabled": true})
	}
	models["toolModel"], models["resolvedToolModel"], models["visionModelEnabled"] = "mock/mock-model", "mock/mock-model", true
	r.open("通用")
	r.c.scroll.ScrollTo(0, 330)
	r.settle()
	r.want("Claude Code (ACP)、Antigravity CLI (ACP)、Gemini CLI (ACP)、Codex CLI (ACP)")
	r.pick("默认 Coding Agent", "自动")
	r.want("使用内置 Agent，跑在当前对话的模型上")
	r.shot("general-models")
	r.pick("默认 Coding Agent", "Claude Code")
	r.want("使用本机安装的 Claude Code 和它的默认模型。它不受拒绝路径限制。")
	r.pick("默认 Coding Agent", "Gemini CLI (ACP)")
	r.want("外部 Agent 无法遵守拒绝路径。在此之前改用内置 Agent。")
	if agent := r.c.draft.get("subagent"); str(agent, "runtime") != "acp" || str(agent, "providerAlias") != "gemini-acp" || !yes(agent, "enabled") {
		t.Errorf("没有选中 ACP Agent：%v", agent)
	}
	r.click("管理 Providers")
	if r.c.tab.Peek() != "模型" {
		t.Error("没有跳到模型供应商")
	}
}

// 已删除的连接和配置文件里的 Codex 要如实显示，不能看起来像自动。
func TestCodingAgentKeepsSavedChoice(t *testing.T) {
	for want, agent := range map[string]doc{
		"未开启":       {"enabled": false, "runtime": "builtin"},
		"Codex CLI": {"enabled": true, "runtime": "codex", "model": "gpt-5.4"},
		"old（已删除）":  {"enabled": true, "runtime": "acp", "providerAlias": "old"},
	} {
		r := newRig(t, 1240, 820)
		r.snapshot["subagent"] = agent
		r.open("通用")
		r.c.scroll.ScrollTo(0, 400)
		r.settle()
		r.want(want)
	}
}
