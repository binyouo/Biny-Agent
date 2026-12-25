package app

import (
	"encoding/json"
	"image"
	"image/color"
	"testing"

	"github.com/egoist/mygo/ui"
)

// 设置停在别的项目时保存，主窗口的回复偏好和模型列表也要更新。
func TestSettingsSavedForAnotherProject(t *testing.T) {
	r := started(t)
	before := len(r.backend.named("refreshProject"))
	r.store.settingsCommitted(json.RawMessage(`{"projectId":"p2","chatParams":{"response":{"showTokenUsage":false}}}`), "settings", []string{"chatParams"})
	r.settle()
	if r.store.showTokens.Peek() {
		t.Error("回复偏好没有生效")
	}
	calls := r.backend.named("refreshProject")
	if len(calls) != before+1 {
		t.Fatalf("没有重读当前项目：%d", len(calls)-before)
	}
}

// 设置里的操作在设置窗口提示，窗口关掉后才返回的结果改到主窗口提示。
func TestSettingsNoticesFollowTheWindow(t *testing.T) {
	r := started(t)
	r.store.OpenSettings("")
	r.settle()
	r.store.settings.Tell("设置里的提示")
	if r.store.settingsNotices.Current().Text != "设置里的提示" || r.store.notices.Current().Text == "设置里的提示" {
		t.Error("提示没有显示在设置窗口")
	}
	r.store.CloseSettings(func(bool) {})
	r.settle()
	r.store.settings.Tell("迟到的提示")
	if r.store.notices.Current().Text != "迟到的提示" {
		t.Error("设置关闭后提示没有回到主窗口")
	}
}

// 从设置跳到会话时先显示主窗口，设置和没保存的内容都留着。
func TestSettingsOpensSessionInMainWindow(t *testing.T) {
	r := started(t)
	shown := 0
	r.store.platform.Settings = SettingsWindow{ShowMain: func() { shown++ }}
	r.store.settings = r.store.newSettings()
	r.backend.set("personalPastMains", []any{map[string]any{"projectId": "p1", "projectName": "示例项目", "sessionId": "s2", "title": "上周的主对话", "endedAt": "2026-12-11T12:00:00Z"}})
	r.settingsWindow()
	r.store.OpenSettings("个人助手")
	r.until("过去的主对话", func() bool { return r.has("打开对话") })
	r.click("打开对话")
	r.timeline("s2", 1, 1, map[string]any{"reset": true, "rows": []RowData{}})
	if shown != 1 || r.store.session.Peek() != "s2" || !r.store.SettingsOpen() {
		t.Fatalf("主窗口显示 %d 次，会话 %q，设置打开 %v", shown, r.store.session.Peek(), r.store.SettingsOpen())
	}
}

func TestCaptureSettingsWindow(t *testing.T) {
	r, taken := captureRig(t)
	pictures := 0
	r.store.platform.CaptureSettings = func(done func([]byte, error)) {
		pictures++
		done(encoded(t, solid(980, 740, color.RGBA{R: 200, A: 255})), nil)
	}
	grab := func(scope string) (*captureShot, error) {
		var shot *captureShot
		var failure error
		finished := false
		r.store.capture.grab(captureOptions{Scope: scope, settings: true}, func(s *captureShot, err error) { shot, failure, finished = s, err, true })
		r.until("设置截图", func() bool { return finished })
		return shot, failure
	}
	if _, err := grab("window"); err == nil {
		t.Fatal("设置没有打开时应说明原因")
	}
	r.store.OpenSettings("")
	window := ui.NewTester(r.store.SettingsView, 980, 740)
	defer window.Close()
	window.Frame()
	shot, err := grab("window")
	if err != nil || shot.image.Rect != image.Rect(0, 0, 980, 740) || len(shot.private) != 0 {
		t.Fatalf("没有拍到整个设置窗口：%v", err)
	}
	if shot, err = grab("content"); err != nil || shot.image.Rect.Dx() != 980-212 {
		t.Fatalf("没有只拍内容区：%v %v", shot, err)
	}
	if *taken != 0 || pictures != 2 {
		t.Errorf("拍错了窗口：主窗口 %d，设置 %d", *taken, pictures)
	}
}
