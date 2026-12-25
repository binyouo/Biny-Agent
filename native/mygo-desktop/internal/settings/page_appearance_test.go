package settings

import (
	"errors"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// 密度、聊天宽度和代码字体只写本地偏好，不经过设置草稿，也不等自动保存。
func TestAppearanceLocalOptions(t *testing.T) {
	r := newRig(t, 1240, 820)
	t.Cleanup(func() { kit.LoadAppearance(func(string) string { return "" }) })
	r.open("外观")
	gap := func() float32 { return r.bounds("聊天宽度").Y - r.bounds("界面密度").Y }
	roomy := gap()
	r.click("紧凑")
	if kit.Density.Peek() != "compact" || r.c.Prefs.Get(kit.PrefDensity) != "compact" {
		t.Errorf("没有切换并保存界面密度：%s %q", kit.Density.Peek(), r.c.Prefs.Get(kit.PrefDensity))
	}
	if tight := gap(); tight >= roomy {
		t.Errorf("紧凑时设置行应变矮：%v → %v", roomy, tight)
	}
	r.click("全宽")
	if kit.ChatWidth.Peek() != "full" || kit.ReadingWidth() < 10_000 || r.c.Prefs.Get(kit.PrefChatWidth) != "full" {
		t.Errorf("没有切换聊天宽度：%s", kit.ChatWidth.Peek())
	}
	r.shot("appearance-local")
	r.click("恢复默认界面密度")
	if kit.Density.Peek() != kit.DefaultDensity || r.c.Prefs.Get(kit.PrefDensity) != kit.DefaultDensity {
		t.Error("没有恢复默认密度")
	}
	r.wantNo("恢复默认界面密度")

	kit.CodeFont.Set("Menlo")
	r.settle()
	if kit.MonoStack() != "Menlo, "+kit.MonoFont {
		t.Errorf("代码字体缺字时应回退到内置字体：%s", kit.MonoStack())
	}
	r.click("恢复默认代码字体")
	if kit.CodeFont.Peek() != "" || kit.MonoStack() != kit.MonoFont {
		t.Error("没有恢复默认代码字体")
	}
	r.autosave()
	if len(r.backend.named("saveSettings")) > 0 {
		t.Error("本地偏好不应写入共享设置")
	}

	// 重新启动时按保存的值恢复，认不出的值回到默认。
	saved := map[string]string{kit.PrefDensity: "spacious", kit.PrefChatWidth: "huge", kit.PrefCodeFont: "Menlo"}
	kit.LoadAppearance(func(key string) string { return saved[key] })
	if kit.Density.Peek() != "spacious" || kit.ChatWidth.Peek() != kit.DefaultChatWidth || kit.CodeFont.Peek() != "Menlo" {
		t.Errorf("读入的偏好不对：%s %s %s", kit.Density.Peek(), kit.ChatWidth.Peek(), kit.CodeFont.Peek())
	}
}

func TestStartupAndNotifications(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("通用")
	r.want("启动与通知", "登录时打开", "系统通知", "通知提示音")
	r.click("登录时打开")
	if !r.login {
		t.Error("没有设置登录项")
	}
	r.loginErr = errors.New("系统拒绝")
	r.click("登录时打开")
	if !r.login {
		t.Error("写入失败时不应改动登录项")
	}
	r.want("没能修改登录项：系统拒绝")
	if on, ok := r.AccessByRole(ui.RoleSwitch, "登录时打开"); !ok || !on.Checked {
		t.Error("写入失败时开关应回到原位")
	}

	r.click("通知提示音")
	if !r.c.Prefs.Bool(desk.PrefNotificationSound) {
		t.Error("没有打开提示音")
	}
	r.click("系统通知")
	if !r.c.Prefs.Bool(desk.PrefNotificationsOff) {
		t.Error("没有关闭系统通知")
	}
	if sound, ok := r.AccessByRole(ui.RoleSwitch, "通知提示音"); !ok || !sound.Disabled {
		t.Error("关闭通知后提示音开关应停用")
	}
}

func TestShortcutsPage(t *testing.T) {
	r := newRig(t, 1240, 820)
	t.Cleanup(func() { kit.LoadKeys("") })
	r.open("快捷键")
	r.want("全局", "常用", "窗口与面板", "字号", "唤起快速对话", "Biny 不在前台时也能使用。")
	r.wantNo("全部恢复默认")
	r.shot("shortcuts-default")

	// 录制新组合：改键立即生效并写入本地偏好，行上标出「自定义」和默认值。
	r.click("新建任务")
	r.Key(ui.Cmd|ui.Shift, ui.KeyY)
	r.settle()
	want := ui.KeyShortcut{Mods: ui.Cmd | ui.Shift, Key: ui.KeyY}
	if kit.KeyOf("new-task") != want || !kit.Customized("new-task") {
		t.Fatalf("没有改键：%v", kit.KeyOf("new-task"))
	}
	r.want("自定义", "默认 "+(ui.KeyShortcut{Mods: ui.Cmd, Key: ui.KeyN}).String(), "全部恢复默认")
	saved := r.c.Prefs.Get(kit.PrefShortcuts)
	kit.LoadKeys(saved)
	if kit.KeyOf("new-task") != want {
		t.Errorf("保存的快捷键读不回来：%s", saved)
	}

	// 已被占用的组合当场拒绝，说出被谁占用；Esc 只取消录制，不关窗。
	r.click("打开项目")
	r.Key(ui.Cmd, ui.KeyK)
	r.settle()
	r.want("已用于「快速搜索」")
	r.press(ui.KeyEscape)
	if !r.c.IsOpen() || recordingKey.Peek() {
		t.Error("录制时 Esc 应只取消录制")
	}
	if kit.KeyOf("open-project") != (ui.KeyShortcut{Mods: ui.Cmd, Key: ui.KeyO}) {
		t.Error("被拒绝的组合不应写入")
	}

	// 恢复默认时撞上别人改过去的组合，两行都标出冲突。
	kit.SetKey("search", ui.KeyShortcut{Mods: ui.Cmd, Key: ui.KeyN})
	r.c.saveKeys()
	r.click("恢复默认新建任务的快捷键")
	r.want("与「快速搜索」使用同一组合，按下时只会触发其中一个。", "与「新建任务」使用同一组合，按下时只会触发其中一个。")

	r.click("全部恢复默认")
	if kit.Customized("new-task") || kit.Customized("search") || r.c.Prefs.Get(kit.PrefShortcuts) != "{}" {
		t.Errorf("没有全部恢复默认：%s", r.c.Prefs.Get(kit.PrefShortcuts))
	}

	// 系统级快捷键登记失败时，原因写在那一行上。
	kit.GlobalKeyError.Set("这个组合可能已被其他应用占用，换一个试试。")
	t.Cleanup(func() { kit.GlobalKeyError.Set("") })
	r.settle()
	r.want("这个组合可能已被其他应用占用，换一个试试。")
}

// 没安装的字体不能拿来排字：macOS 会去找可下载的字体，界面跟着卡住。
func TestFontOptionsOnlyInstalled(t *testing.T) {
	curated := []option{{"system", "系统默认"}, {"Songti SC", "宋体"}, {"Kaiti SC", "楷体"}}
	fonts, monos := fontOptions(curated, []ui.FontFamily{{Name: "Songti SC"}, {Name: "Avenir"}, {Name: "Menlo", Monospaced: true}, {Name: ".Hidden"}})
	if want := []option{{"system", "系统默认"}, {"Songti SC", "宋体"}, {"Avenir", "Avenir"}}; !slices.Equal(fonts, want) {
		t.Errorf("界面字体：%v", fonts)
	}
	if len(monos) != 2 || monos[1].value != "Menlo" {
		t.Errorf("代码字体：%v", monos)
	}
	if face := faceOf(fonts, "Kaiti SC", kit.UIStack); face != "" {
		t.Errorf("没安装的字体不应用来显示：%q", face)
	}
	if face := faceOf(fonts, "Songti SC", kit.UIStack); face != "Songti SC, system-ui" {
		t.Errorf("已安装的字体应用自己的样子显示：%q", face)
	}
}
