package settings

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func near(a, b float32) bool { return a-b < 1.1 && b-a < 1.1 }

func TestFrameSizes(t *testing.T) {
	for _, size := range []struct{ w, h, nav float32 }{{980, 740, 212}, {1480, 920, 212}, {860, 600, 177}, {680, 520, 147}} {
		r := newRig(t, size.w, size.h)
		r.open("聊天")
		if window := r.bounds("Biny 设置"); !near(window.W, size.w) || !near(window.H, size.h) {
			t.Errorf("%v：内容没有铺满窗口 %+v", size, window)
		}
		search, title := r.bounds("搜索设置"), r.bounds("聊天偏好")
		if search.X+search.W > size.nav || search.Y < headerHeight {
			t.Errorf("%v：搜索框越出导航区或压住窗口按钮 %+v", size, search)
		}
		if heading, ok := r.AccessByRole(ui.RoleHeading, "聊天偏好"); !ok || heading.Bounds.X < size.nav || heading.Bounds.Y+heading.Bounds.H > headerHeight {
			t.Errorf("%v：标题不在顶部一行 %+v %+v", size, heading.Bounds, title)
		}
		r.shot(fmt.Sprintf("frame-%.0fx%.0f", size.w, size.h))
	}
}

func TestNavigation(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("")
	if len(pages) != 21 {
		t.Fatalf("应有 21 个页面，实际 %d", len(pages))
	}
	for _, p := range pages {
		box := r.bounds(p.name())
		if !near(box.H, 34) && p.tab != "通用" {
			t.Errorf("%s 的高度是 %v", p.name(), box.H)
		}
	}
	for _, p := range pages {
		if box := r.bounds(p.name()); box.Y+box.H > 820 {
			r.Scroll(r.bounds("设置分类").Center(), 0, box.Y+box.H-820+20)
			r.Advance(50 * time.Millisecond)
		}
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
	r.want("个结果", "模型供应商", "工具模型", "嵌入模型")
	r.shot("search-results")
	if err := r.Focus("搜索设置"); err != nil {
		t.Fatal(err)
	}
	first := ui.Untrack(r.c.found)[0]
	r.press(ui.KeyDown)
	r.press(ui.KeyUp)
	r.press(ui.KeyEnter)
	if first.page.tab != "模型" || r.c.tab.Peek() != "模型" {
		t.Errorf("名称匹配的页面应排在最前并由回车打开：%v %s", first.name(), r.c.tab.Peek())
	}
	// 打开结果后列表留着，刚打开的那项标成选中，可以接着看下一个。
	if r.c.query.Peek() != "模型" {
		t.Error("打开结果后应保留搜索结果")
	}
	if item, ok := r.AccessByRole(ui.RoleButton, "模型供应商"); !ok || !item.Selected {
		t.Error("刚打开的结果应标成选中")
	}
	// 名称以输入开头的设置排在只是含有输入的前面。
	r.enter("搜索设置", "字体")
	if found := ui.Untrack(r.c.found); len(found) < 3 || found[0].name() != "字体大小" || found[1].name() != "界面字体" {
		t.Errorf("「字体」的结果顺序不对：%v", found)
	}
	if item, ok := r.AccessByRole(ui.RoleButton, "模型供应商"); ok && item.Selected {
		t.Error("换了搜索词后不应再标出原来的结果")
	}
	// 多个词都要匹配，页面名称和设置名称可以混着写，顺序不限。
	for query, want := range map[string]string{"记忆 检索": "自动检索记忆", "上限 token": "最大令牌数", "聊天 markdown": "启用 Markdown 渲染"} {
		r.enter("搜索设置", query)
		if found := ui.Untrack(r.c.found); len(found) == 0 || found[0].name() != want {
			t.Errorf("%q 的第一个结果应是 %s：%v", query, want, found)
		}
	}
	r.enter("搜索设置", "没有这种设置")
	r.want("没有找到相关设置", "试试“字体”“模型”或“流式”。")
	r.press(ui.KeyEscape)
	if r.c.query.Peek() != "" || !r.c.IsOpen() {
		t.Error("有搜索内容时 Esc 只清空搜索")
	}
}

// 搜索结果里的每一项都要能跳到页面上真实存在的设置，改名或删除后这里会失败。
func TestSearchReachesEverySetting(t *testing.T) {
	r := memoryRig(t, 3)
	r.c.hooks.Shared = true
	for _, p := range pages {
		for _, item := range p.items {
			r.open("关于")
			r.c.pick(hit{p, item})
			if r.settle(); r.c.tab.Peek() != p.tab {
				t.Fatalf("没有打开 %s", p.name())
			}
			r.Advance(300 * time.Millisecond)
			if _, ok := r.Find(item.place()); !ok {
				t.Errorf("%s 里没有「%s」", p.name(), item.place())
			}
			r.Advance(litFor)
			if lit.Peek() != "" {
				t.Errorf("%s 的「%s」没有被标出", p.name(), item.label)
				lit.Set("")
			}
		}
	}
}

func TestSearchScrollsToSetting(t *testing.T) {
	r := newRig(t, 980, 600)
	r.open("通用")
	r.enter("搜索设置", "hashline")
	r.press(ui.KeyEnter)
	r.Advance(400 * time.Millisecond)
	row := r.bounds("Hashline 编辑模式（实验）")
	if row.H == 0 || row.Y < headerHeight || row.Y+row.H > 560 {
		t.Fatalf("没有滚动到这项设置：%+v", row)
	}
	r.shot("search-spot")
}

const blockedNote = "任务运行中，共享设置暂不能写入。更改已保留，任务结束后自动保存。"

// 主窗口换项目时设置留在原来的项目，没能保存的更改不丢；用户同意后才切换。
func TestStaysOnProjectUntilAsked(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.tasks.Set(true)
	r.open("聊天")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.autosave()
	if len(r.edited) == 0 || !r.edited[len(r.edited)-1] {
		t.Error("没有告诉窗口有未保存的更改")
	}
	r.want("聊天偏好有未保存的更改", blockedNote)
	first := r.workspace.Peek()
	second := first
	second.Project.ID, second.Project.Name = "p2", "另一个项目"
	r.workspace.Set(second)
	r.settle()
	r.want("主窗口已切换到「另一个项目」", blockedNote)
	r.shot("frame-other-project")
	// 从主窗口再次打开设置也不能丢草稿。
	r.open("聊天")
	if r.c.draft.project != first.Project.ID || num(r.c.draft.edits.Peek(), "chatParams", "temperature") != 0.7 {
		t.Fatal("换项目丢掉了没保存的更改")
	}
	r.click("改为设置当前项目")
	r.want("有未保存的更改，确定要切换吗？")
	r.click("取消")
	if r.c.draft.project != first.Project.ID {
		t.Fatal("取消后仍然切换了")
	}
	r.click("改为设置当前项目")
	r.clickIn("有未保存的更改，确定要切换吗？", "切换")
	if r.c.draft.project != "p2" || ui.Untrack(r.c.unsaved) {
		t.Fatal("没有切换到当前项目")
	}
	if args := r.last("settingsSnapshot"); args[0] != "p2" {
		t.Errorf("没有读取新项目的设置：%v", args)
	}
	r.wantNo("主窗口已切换到")
	// 没有未保存的更改时，再次打开直接跟到当前项目。
	r.workspace.Set(first)
	r.settle()
	r.open("")
	if r.c.draft.project != first.Project.ID {
		t.Error("重新打开没有跟到当前项目")
	}
}

// 改动停下后自动保存，连续的改动合成一次提交，不需要保存按钮。
func TestAutosave(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	if _, ok := r.AccessByRole(ui.RoleButton, "保存"); ok {
		t.Fatal("设置随改随存，不应有保存按钮")
	}
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.settle()
	r.c.draft.set(4096.0, "chatParams", "maxOutputTokens")
	r.Advance(autosaveDelay / 2)
	r.settle()
	if len(r.backend.named("saveSettings")) != 0 {
		t.Fatal("改动还没停下就保存了")
	}
	if state := fields(r.last("settingsDraftState")[0]); !yes(state, "dirty") || !yes(state, "canSave") || !yes(state, "open") {
		t.Errorf("没有汇报未保存状态：%v", state)
	}
	r.autosave()
	calls := r.backend.named("saveSettings")
	if input := fields(calls[0].args[1]); len(calls) != 1 || num(input, "chatParams", "temperature") != 0.7 || num(input, "chatParams", "maxOutputTokens") != 4096 || has(input, "memory") {
		t.Fatalf("应合成一次提交：%d 次，%v", len(calls), input)
	}
	if ui.Untrack(r.c.unsaved) || r.edited[len(r.edited)-1] {
		t.Error("保存后不应再有未保存的标记")
	}
	if len(r.committed) != 1 || r.committed[0] != ":chatParams" {
		t.Errorf("没有通知主窗口：%v", r.committed)
	}
	r.wantNo("聊天偏好有未保存的更改")
	// ⌘S 不等计时，立即提交。
	r.c.draft.set(0.4, "chatParams", "temperature")
	r.settle()
	r.Key(ui.Cmd, ui.KeyS)
	r.settle()
	if got := len(r.backend.named("saveSettings")); got != 2 {
		t.Fatalf("⌘S 应立即保存，实际 %d 次", got)
	}
}

func TestDiscardKeepsWindowOpen(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.tasks.Set(true)
	r.open("聊天")
	r.wantNo("撤回更改")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.settle()
	r.click("撤回没有保存的更改")
	r.wantNo(blockedNote)
	if !r.c.IsOpen() || r.edited[len(r.edited)-1] || r.c.draft.dirtyCount() != 0 {
		t.Error("撤回更改后窗口应保持打开，并且不再有未保存的标记")
	}
}

func TestLoadFailureAndRetry(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("settingsSnapshot", errors.New("读取配置失败"))
	r.open("聊天")
	r.want("无法加载设置", "读取配置失败")
	r.shot("frame-load-error")
	r.backend.set("settingsSnapshot", r.snapshot)
	r.click("重新加载设置")
	r.wantNo("无法加载设置")
	r.want("工具审批")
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
	r.want("工具审批")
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

// 保存失败后在页面顶部说明，不自动重试；用户点「重试」或再改动后再提交。
func TestSaveAndConflict(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.backend.set("saveSettings", doc{"status": "rolled_back", "conflicts": []any{doc{}}, "snapshot": put(r.snapshot, "rev2", "configRevision")})
	r.autosave()
	r.want("设置已在其他位置更改，请检查冲突后重试", "聊天偏好有未保存的更改")
	r.autosave()
	if got := len(r.backend.named("saveSettings")); got != 1 {
		t.Fatalf("失败后不应自动重试，实际 %d 次", got)
	}
	r.backend.set("saveSettings", func(args []any) any { return r.save(fields(args[1])) })
	r.click("重试保存设置")
	input := fields(r.last("saveSettings")[1])
	if str(input, "expectedConfigRevision") != "rev2" || num(input, "chatParams", "temperature") != 0.7 || has(input, "memory") || has(input, "models") {
		t.Errorf("提交内容不对：%v", input)
	}
	r.wantNo("设置已在其他位置更改")
	r.wantNo("撤回更改")
	if len(r.committed) != 1 || r.committed[0] != ":chatParams" {
		t.Errorf("没有通知主窗口：%v", r.committed)
	}
	// 失败后用户再改动，自动保存恢复。
	r.backend.set("saveSettings", errors.New("磁盘已满"))
	r.c.draft.set(0.5, "chatParams", "temperature")
	r.autosave()
	r.want("磁盘已满")
	r.backend.set("saveSettings", func(args []any) any { return r.save(fields(args[1])) })
	r.c.draft.set(0.6, "chatParams", "temperature")
	r.autosave()
	r.wantNo("磁盘已满")
	if num(r.snapshot, "chatParams", "temperature") != 0.6 {
		t.Error("再改动后没有自动保存")
	}
}

// 设置打开期间别处收紧了权限、改了模型：没动过的项跟随最新值，再次保存不会写回旧值。
func TestConflictKeepsChangesMadeElsewhere(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.snapshot = put(put(r.snapshot, "full-access", "permission", "mode"), 0.5, "chatParams", "temperature")
	r.backend.set("settingsSnapshot", r.snapshot)
	r.open("聊天")
	r.c.draft.set(4096.0, "chatParams", "maxOutputTokens")

	profiles := doc{"p": doc{"m": doc{"contextWindow": 1000.0}}}
	r.snapshot = put(put(put(put(r.snapshot, "read-only", "permission", "mode"), 0.9, "chatParams", "temperature"), profiles, "models", "modelProfiles"), "rev2", "configRevision")
	r.backend.set("saveSettings", doc{"status": "rolled_back", "conflicts": []any{doc{}}, "snapshot": r.snapshot})
	r.autosave()
	r.want("设置已在其他位置更改，请检查冲突后重试")
	if mode := r.c.draft.edits.Peek()["permission"].(doc)["mode"]; mode != "read-only" {
		t.Errorf("草稿没有跟随收紧后的权限：%v", mode)
	}

	r.backend.set("saveSettings", func(args []any) any { return r.save(fields(args[1])) })
	r.click("重试保存设置")
	input := fields(r.last("saveSettings")[1])
	if has(input, "permission") || has(input, "models") || num(input, "chatParams", "temperature") != 0.9 || num(input, "chatParams", "maxOutputTokens") != 4096 {
		t.Errorf("再次保存写回了旧值：%v", input)
	}
	r.wantNo("设置已在其他位置更改")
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
	r.autosave()
	r.want(blockedNote)
	r.shot("frame-blocked")
	if len(r.backend.named("saveSettings")) != 0 || r.c.draft.canSave() {
		t.Error("任务运行中不应保存共享设置")
	}
	// 只改外观不受影响。
	r.c.draft.discard()
	r.c.draft.set("dark", "themePreference")
	r.autosave()
	if input := fields(r.last("saveSettings")[1]); str(input, "themePreference") != "dark" {
		t.Errorf("外观应当可以保存：%v", input)
	}
}

// 打开设置时有任务在跑，跑完后不用重新打开设置就自动保存。
func TestSaveAfterTasksFinish(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.snapshot["hasRunningTasks"] = true
	r.tasks.Set(true)
	r.open("聊天")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.autosave()
	r.want(blockedNote)
	r.tasks.Set(false)
	r.autosave()
	r.wantNo(blockedNote)
	if input := fields(r.last("saveSettings")[1]); num(input, "chatParams", "temperature") != 0.7 {
		t.Errorf("保存内容不对：%v", input)
	}
}

func TestInvalidDraft(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.c.draft.set(9.0, "chatParams", "temperature")
	r.autosave()
	r.want("「聊天偏好」里有填写需要修改，改好后会自动保存。")
	if len(r.backend.named("saveSettings")) != 0 {
		t.Error("数值超出范围时不应保存")
	}
	r.c.draft.set(1.0, "chatParams", "temperature")
	r.autosave()
	if input := fields(r.last("saveSettings")[1]); num(input, "chatParams", "temperature") != 1 {
		t.Errorf("改对后应自动保存：%v", input)
	}
}

// 关闭窗口时不等计时，先提交还没保存的改动，然后直接关闭。
func TestCloseSavesPendingEdits(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	r.c.draft.set(0.7, "chatParams", "temperature")
	r.settle()
	r.press(ui.KeyEscape)
	for i := 0; i < 50 && r.c.IsOpen(); i++ {
		time.Sleep(10 * time.Millisecond)
		r.settle()
	}
	if r.c.IsOpen() || r.has("未保存的更改将丢失。") {
		t.Fatal("改动已经保存，应直接关闭")
	}
	if input := fields(r.last("saveSettings")[1]); num(input, "chatParams", "temperature") != 0.7 {
		t.Errorf("关闭前没有保存：%v", input)
	}
}

// 只有没能保存的更改才在关闭时询问。
func TestCloseGuard(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.tasks.Set(true)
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
	r.want(blockedNote)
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
	r.wantNo(blockedNote)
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
	if !r.c.IsOpen() || len(r.opened) != 1 {
		t.Error("应在主窗口打开项目，设置保持打开")
	}
	r.project.Set(true)
	r.settle()
	r.wantNo("先打开一个项目")
	if r.c.draft.project == "" {
		t.Error("有了项目后没有直接接上")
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

// 设置窗口顶部整行都能拖动窗口，标题文字上也一样；标题仍能接收焦点供读屏朗读。
func TestTitlebarDragsWindow(t *testing.T) {
	r := newRig(t, 980, 740)
	r.open("外观")
	r.settle()
	heading, ok := r.AccessByRole(ui.RoleHeading, "外观")
	if !ok || !heading.Focusable {
		t.Fatalf("找不到可接收焦点的页面标题：%+v", heading)
	}
	for _, spot := range []struct {
		name string
		x    float32
	}{{"左侧栏", 120}, {"标题文字", heading.Bounds.X + 40}, {"标题右侧空白", 700}, {"最右侧", 970}} {
		before, at := r.WindowDrags(), ui.Point{X: spot.x, Y: heading.Bounds.Center().Y}
		r.MoveTo(at)
		r.Press(at, 0)
		r.Release(at)
		r.Advance(time.Second)
		if r.WindowDrags() != before+1 {
			t.Errorf("按住%s不能拖动窗口", spot.name)
		}
	}
}
