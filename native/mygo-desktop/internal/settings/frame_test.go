package settings

import (
	"errors"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func near(a, b float32) bool { return a-b < 1.1 && b-a < 1.1 }

func TestFrameSizes(t *testing.T) {
	for _, size := range []struct{ w, h, dialogW, dialogH, nav float32 }{{1240, 820, 980, 740, 212}, {1480, 920, 980, 740, 212}, {800, 600, 752, 552, 177}, {700, 600, 668, 552, 147}} {
		r := newRig(t, size.w, size.h)
		r.open("")
		dialog, title := r.bounds("Biny 设置"), r.bounds("关闭设置")
		if !near(dialog.W, size.dialogW) || !near(dialog.H, size.dialogH) || !near(dialog.X, (size.w-size.dialogW)/2) {
			t.Errorf("%v：对话框是 %+v", size, dialog)
		}
		if nav := r.bounds("搜索设置"); nav.X > dialog.X+size.nav || title.X < dialog.X+size.nav {
			t.Errorf("%v：导航区宽度不对 %+v %+v", size, nav, title)
		}
		if size.w == 800 {
			r.shot("frame-800x600")
		}
		if size.w == 1480 {
			r.shot("frame-1480x920")
		}
	}
}

func TestNavigation(t *testing.T) {
	r := newRig(t, 1240, 820)
	if r.has("Biny 设置") {
		t.Fatal("关闭时不应有任何内容")
	}
	r.open("")
	if len(pages) != 19 {
		t.Fatalf("应有 19 个页面，实际 %d", len(pages))
	}
	for _, p := range pages {
		box := r.bounds(p.name())
		if !near(box.H, 34) && p.tab != "通用" {
			t.Errorf("%s 的高度是 %v", p.name(), box.H)
		}
	}
	for _, p := range pages {
		r.click(p.name())
		if r.c.tab.Peek() != p.tab {
			t.Fatalf("没有切换到 %s", p.tab)
		}
	}
	// 关闭后再打开，仍在上次的页面；指定页面时直接到达。
	r.press(ui.KeyEscape)
	if r.c.IsOpen() {
		t.Fatal("Esc 没有关闭设置")
	}
	r.open("")
	if r.c.tab.Peek() != "关于" {
		t.Error("没有回到上次的页面")
	}
	r.open("导入")
	if r.c.tab.Peek() != "导入" {
		t.Error("没有直接打开导入页")
	}
	r.open("不存在的页面")
	if r.c.tab.Peek() != "通用" {
		t.Error("未知页面应回到通用")
	}
}

func TestSearch(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("")
	r.enter("搜索设置", "模型")
	r.want("个相关页面", "模型供应商")
	r.shot("search-results")
	if err := r.Focus("搜索设置"); err != nil {
		t.Fatal(err)
	}
	r.press(ui.KeyDown)
	r.press(ui.KeyEnter)
	if r.c.tab.Peek() != "模型" {
		t.Errorf("回车应打开第二个结果，实际在 %s", r.c.tab.Peek())
	}
	if r.c.query.Peek() != "" {
		t.Error("打开结果后应清空搜索")
	}
	r.enter("搜索设置", "没有这种设置")
	r.want("没有找到相关设置", "试试“字体”“模型”或“流式”。")
	r.press(ui.KeyEscape)
	if r.c.query.Peek() != "" || !r.c.IsOpen() {
		t.Error("有搜索内容时 Esc 只清空搜索")
	}
}

func TestLoadFailureAndRetry(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("settingsSnapshot", errors.New("读取配置失败"))
	r.open("聊天")
	r.want("无法加载设置", "读取配置失败", "设置尚未加载")
	r.shot("frame-load-error")
	r.backend.set("settingsSnapshot", r.snapshot)
	r.click("重新加载设置")
	r.wantNo("无法加载设置")
	r.want("无待保存更改")
	if got := len(r.backend.named("settingsSnapshot")); got != 2 {
		t.Errorf("应读取两次，实际 %d", got)
	}
}

func TestReopenShowsCachedThenRefreshes(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.press(ui.KeyEscape)
	r.backend.holdOp("settingsSnapshot")
	r.open("")
	r.wantNo("正在加载设置…")
	r.want("无待保存更改")
	// 重新读取期间的改动保留，没动过的设置跟随新快照。
	r.c.draft.set(false, "compaction", "enabled")
	fresh := put(put(r.snapshot, "rev2", "configRevision"), "auto", "permission", "mode")
	r.reply("settingsSnapshot", fresh, nil)
	if yes(r.c.draft.edits.Peek(), "compaction", "enabled") {
		t.Error("刷新覆盖了用户的改动")
	}
	if str(r.c.draft.edits.Peek(), "permission", "mode") != "auto" {
		t.Error("没有改过的设置应跟随新快照")
	}
}

func TestSaveAndConflict(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.settle()
	r.want("有未保存更改")
	if state := fields(r.last("settingsDraftState")[0]); !yes(state, "dirty") || !yes(state, "canSave") || !yes(state, "open") {
		t.Errorf("没有汇报未保存状态：%v", state)
	}
	r.backend.set("saveSettings", doc{"status": "rolled_back", "conflicts": []any{doc{}}, "snapshot": put(r.snapshot, "rev2", "configRevision")})
	r.click("保存")
	r.want("设置已在其他位置更改，请检查冲突后重试", "有未保存更改")
	r.backend.set("saveSettings", func(args []any) any { return r.save(fields(args[1])) })
	r.click("保存")
	input := fields(r.last("saveSettings")[1])
	if str(input, "expectedConfigRevision") != "rev2" || num(input, "chatParams", "temperature") != 0.7 || has(input, "memory") || has(input, "models") {
		t.Errorf("提交内容不对：%v", input)
	}
	r.want("无待保存更改")
	r.wantNo("设置已在其他位置更改")
	if len(r.committed) != 1 || r.committed[0] != ":chatParams" {
		t.Errorf("没有通知主窗口：%v", r.committed)
	}
}

// 设置打开期间别处收紧了权限、改了模型：没动过的项跟随最新值，再次保存不会写回旧值。
func TestConflictKeepsChangesMadeElsewhere(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.snapshot = put(put(r.snapshot, "full-access", "permission", "mode"), 0.5, "chatParams", "temperature")
	r.backend.set("settingsSnapshot", r.snapshot)
	r.open("聊天")
	r.c.draft.set(4096.0, "chatParams", "maxOutputTokens")
	r.settle()

	profiles := doc{"p": doc{"m": doc{"contextWindow": 1000.0}}}
	r.snapshot = put(put(put(put(r.snapshot, "read-only", "permission", "mode"), 0.9, "chatParams", "temperature"), profiles, "models", "modelProfiles"), "rev2", "configRevision")
	r.backend.set("saveSettings", doc{"status": "rolled_back", "conflicts": []any{doc{}}, "snapshot": r.snapshot})
	r.click("保存")
	r.want("设置已在其他位置更改，请检查冲突后重试", "有未保存更改")
	if mode := r.c.draft.edits.Peek()["permission"].(doc)["mode"]; mode != "read-only" {
		t.Errorf("草稿没有跟随收紧后的权限：%v", mode)
	}

	r.backend.set("saveSettings", func(args []any) any { return r.save(fields(args[1])) })
	r.click("保存")
	input := fields(r.last("saveSettings")[1])
	if has(input, "permission") || has(input, "models") || num(input, "chatParams", "temperature") != 0.9 || num(input, "chatParams", "maxOutputTokens") != 4096 {
		t.Errorf("再次保存写回了旧值：%v", input)
	}
	r.want("无待保存更改")
}

func TestRebaseKeepsOnlyEditedValues(t *testing.T) {
	before := doc{"mode": "ask", "rules": []any{"a"}, "nested": doc{"left": 1.0, "right": 1.0}, "cleared": 1.0, "removed": 1.0}
	current := doc{"mode": "ask", "rules": []any{"a", "mine"}, "nested": doc{"left": 2.0, "right": 1.0}, "removed": 1.0, "added": true}
	after := doc{"mode": "auto", "rules": []any{"a", "theirs"}, "nested": doc{"left": 1.0, "right": 3.0, "new": 4.0}, "cleared": 1.0, "elsewhere": 5.0}
	want := doc{"mode": "auto", "rules": []any{"a", "mine"}, "nested": doc{"left": 2.0, "right": 3.0, "new": 4.0}, "added": true, "elsewhere": 5.0}
	if got := rebase(current, before, after); !same(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
}

func TestSaveBlockedWhileRunning(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.running.Set(true)
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.settle()
	r.want("任务运行中，共享设置暂不能保存。更改已保留。")
	r.shot("frame-blocked")
	if len(r.backend.named("saveSettings")) != 0 || r.c.draft.canSave() {
		t.Error("任务运行中不应允许保存")
	}
	// 只改外观不受影响。
	r.c.draft.discard()
	r.c.draft.set("dark", "themePreference")
	if !ui.Untrack(r.c.draft.canSave) {
		t.Error("外观应当可以保存")
	}
}

// 打开设置时有任务在跑，跑完后不用重新打开设置就能保存。
func TestSaveAfterTasksFinish(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.snapshot["hasRunningTasks"] = true
	r.tasks.Set(true)
	r.open("聊天")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.settle()
	r.want("任务运行中，共享设置暂不能保存。更改已保留。")
	r.tasks.Set(false)
	r.settle()
	r.wantNo("任务运行中，共享设置暂不能保存。更改已保留。")
	r.click("保存")
	if input := fields(r.last("saveSettings")[1]); num(input, "chatParams", "temperature") != 0.7 {
		t.Errorf("保存内容不对：%v", input)
	}
}

func TestInvalidDraft(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.c.draft.set(9.0, "chatParams", "temperature")
	r.settle()
	r.want("请检查填写的数值范围")
	if ui.Untrack(r.c.draft.canSave) {
		t.Error("数值超出范围时不应保存")
	}
}

func TestCloseGuard(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.settle()
	r.press(ui.KeyEscape)
	r.want("有未保存的更改，确定要关闭吗？", "未保存的更改将丢失。")
	r.shot("frame-close-guard")
	r.press(ui.KeyEscape)
	if !r.c.IsOpen() || r.has("未保存的更改将丢失。") {
		t.Fatal("取消后应留在设置里")
	}
	r.want("有未保存更改")
	// 窗口关闭前的询问走同一条路。
	var closed []bool
	r.c.RequestClose(func(ok bool) { closed = append(closed, ok) })
	r.settle()
	r.click("取消")
	r.c.RequestClose(func(ok bool) { closed = append(closed, ok) })
	r.settle()
	box := r.bounds("未保存的更改将丢失。")
	r.ClickAt(ui.Point{X: box.X + 360, Y: box.Y + 50})
	r.settle()
	if r.c.IsOpen() || len(closed) != 2 || closed[0] || !closed[1] {
		t.Fatalf("放弃后应关闭：%v", closed)
	}
	if len(r.backend.named("previewAppearance")) == 0 {
		t.Error("放弃更改时没有恢复外观")
	}
	r.open("")
	r.want("无待保存更改")
}

func TestSaveTimeout(t *testing.T) {
	q := queue{}
	var order []int
	var release func()
	q.add(func(done func()) { order = append(order, 1); release = done })
	q.add(func(done func()) { order = append(order, 2); done() })
	idle := false
	q.whenIdle(func() { idle = true })
	if len(order) != 1 || idle {
		t.Fatalf("第二次写入应等第一次结束：%v", order)
	}
	release()
	if len(order) != 2 || !idle {
		t.Fatalf("排队的写入没有执行：%v", order)
	}
}

func TestNoProject(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.project.Set(false)
	r.open("模型")
	r.want("先打开一个项目", "此设置页需要关联本地项目文件夹。")
	r.shot("frame-no-project")
	r.click("打开项目…")
	if r.c.IsOpen() || len(r.opened) != 1 {
		t.Error("应先关闭设置再打开项目")
	}
}

func TestToast(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("关于")
	r.c.notify("关于", "已复制链接", false)
	r.c.notify("模型", "别的页面的提示", true)
	r.settle()
	r.want("已复制链接")
	r.wantNo("别的页面的提示")
	r.click("关闭提示")
	r.Advance(300 * time.Millisecond)
	r.wantNo("已复制链接")
}
