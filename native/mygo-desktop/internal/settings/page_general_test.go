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
	r.want("外观", "字体与阅读", "工具模型", "视觉模型", "Coding Agent")
	r.shot("general-default")
	r.click("深色")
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
	r.click("保存")
	input := fields(r.last("saveSettings")[1])
	if str(input, "themePreference") != "dark" || str(input, "fontPreference", "family") != "Songti SC" || num(input, "fontPreference", "size") != 18 {
		t.Errorf("提交内容不对：%v", input)
	}
	r.click("恢复默认字体")
	if r.c.draft.get("fontPreference", "size") != 13.0 {
		t.Error("没有恢复默认字体")
	}
	r.press(ui.KeyEscape)
	r.click("关闭")
	if r.c.IsOpen() {
		t.Error("没有关闭")
	}
}

func TestGeneralWithoutProjectSavesDirectly(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.project.Set(false)
	r.open("通用")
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
	r.backend.set("testModelConfiguration", doc{"ok": true, "latencyMs": 1234})
	r.click("测试模型")
	r.want("测试通过 · 1.2 秒")
	r.backend.set("testModelConfiguration", errors.New("连接被拒绝"))
	r.click("测试模型")
	r.want("测试失败", "连接被拒绝")
	r.backend.set("saveSettings", errors.New("磁盘已满"))
	r.click("启用视觉模型")
	r.want("磁盘已满")
}

func TestCodingAgent(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("通用")
	r.c.scroll.ScrollTo(0, 400)
	r.settle()
	r.pick("默认 Coding Agent", "自动")
	r.want("优先使用本机 Claude Code", "使用 Claude Code 时不受拒绝路径限制。", "有未保存更改")
	r.click("管理连接")
	if r.c.tab.Peek() != "模型" {
		t.Error("没有跳到模型供应商")
	}
}
