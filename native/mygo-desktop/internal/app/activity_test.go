package app

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func sendActivity(r *rig, seq int, running bool, phases ...params) {
	header := params{"title": "用了 1 个工具"}
	if running {
		header["title"], header["live"], header["detail"] = "正在用工具", true, "第 1 步"
	}
	for _, phase := range phases {
		if phase["kind"] == "thinking" {
			header["thinking"] = 1
		}
	}
	r.timeline("s1", 1, seq, params{"reset": seq == 2, "rows": []params{{"key": "m/a0", "turn": "m", "kind": "activity", "activity": params{
		"running": running, "toolCount": 1, "phases": phases, "header": header,
	}}}})
	r.settle()
}

func TestActivityLiveOutputAndCompletion(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	thought := params{"id": "think", "kind": "thinking", "verb": "已思考", "summary": "检查文件", "expandable": true, "revision": "r1"}
	tool := params{"id": "cmd", "tool": "Bash", "verb": "执行", "object": "go test", "status": "running", "revision": "v1"}
	phase := params{"id": "cmd", "kind": "running", "live": true, "verb": "执行中", "rest": "1 条命令", "tools": []params{tool}}
	r.backend.set("item.detail", params{"id": "cmd", "blocks": []params{{"kind": "command", "running": true, "empty": "等待输出…"}}})
	sendActivity(r, 2, true, thought, phase)
	r.want("正在用工具")
	r.want("第 1 步")
	r.want("检查文件")
	r.wantNo("展开活动")
	// 自动展开模式让运行中的 Bash 直接显示输出，无需点击。
	r.want("等待输出…")
	tool["revision"] = "v2"
	r.backend.set("item.detail", params{"id": "cmd", "blocks": []params{{"kind": "command", "running": true, "output": "执行第一组"}}})
	sendActivity(r, 3, true, thought, phase)
	r.want("执行第一组")
	tool["status"], tool["revision"], phase["live"], phase["verb"] = "failed", "v3", false, "已执行"
	r.backend.set("item.detail", params{"id": "cmd", "blocks": []params{{"kind": "command", "running": false, "exitCode": 2, "output": "末尾错误", "truncated": true}}})
	sendActivity(r, 4, false, thought, phase)
	r.want("用了 1 个工具")
	r.wantNo("执行时间线")
	r.click("展开活动")
	r.click("执行 go test")
	r.want("末尾错误")
	r.want("退出码 2")
	r.wantNo("执行第一组")
	r.backend.set("item.output", params{"text": "全部日志\n末尾错误"})
	r.click("复制完整命令输出")
	if got := r.Clipboard(); got != "全部日志\n末尾错误" {
		t.Fatal(got)
	}
	if calls := r.backend.named("item.output"); len(calls) != 1 || calls[0].Params["itemId"] != "cmd" {
		t.Fatal(calls)
	}
	r.wantNo("时间线视图")
	r.click("收起活动")
	r.wantNo("执行时间线")
	r.click("展开活动")
	r.want("末尾错误")
	if calls := r.backend.named("item.detail"); len(calls) != 3 {
		t.Fatal(calls)
	}
}

func TestActivityPreferenceShowsWholeGroupAndMarkdown(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.store.collapseThinking.Set(false)
	sendActivity(r, 2, false, params{"id": "first", "kind": "thinking", "preview": "原始摘要"}, params{"id": "tool", "kind": "exploring", "tools": []params{{"id": "tool", "tool": "Read", "verb": "查看", "object": "demo.go", "status": "success"}}}, params{"id": "last", "kind": "thinking", "preview": "**最终分析**\n\n需要重新读取。"})
	r.want("最终分析")
	r.want("需要重新读取。")
	r.wantNo("**最终分析**")
	r.want("原始摘要")
	r.want("demo.go")
	r.wantNo("查看全部")
	if calls := r.backend.named("item.detail"); len(calls) != 0 {
		t.Fatal(calls)
	}
	r.store.collapseThinking.Set(true)
	r.settle()
	r.wantNo("执行时间线")
}

func TestActivityThinkingFollowsFullText(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	thought := params{"id": "r", "kind": "thinking", "preview": "第一行\n第二行\n第三行"}
	sendActivity(r, 2, true, thought)
	r.wantNo("查看全部")
	rail, _ := r.AccessByRole(ui.RoleGroup, "执行时间线")
	thought["preview"] = "第一行\n第二行\n第三行\n第四行\n第五行"
	sendActivity(r, 3, true, thought)
	r.wantNo("查看全部")
	r.want("第五行")
	full, _ := r.AccessByRole(ui.RoleGroup, "执行时间线")
	if full.Bounds.H <= rail.Bounds.H+30 {
		t.Fatalf("思考正文未随内容增高 %v -> %v", rail.Bounds, full.Bounds)
	}
	sendActivity(r, 4, false, thought)
	r.wantNo("执行时间线")
}

func TestActivityImagesAreVisibleWhileCollapsed(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("item.images", params{"images": []string{mediaTestImage, "https://example.com/image.png"}})
	r.timeline("s1", 1, 2, params{"rows": []params{{"key": "m/a0", "kind": "activity", "activity": params{"toolCount": 1, "images": []params{{"id": "img", "count": 2, "caption": "结果图片"}}}}}})
	r.settle()
	r.want("结果图片")
	r.want("预览图片 工具结果 1")
	r.wantNo("执行时间线")
	if len(r.opened) != 0 {
		t.Fatal("自动打开了远程图片")
	}
	r.click("打开外部图片")
	if len(r.opened) != 1 || r.opened[0] != "https://example.com/image.png" {
		t.Fatal(r.opened)
	}
}

func TestNarrowActivityBounds(t *testing.T) {
	r := newRig(t, 800, 690)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.store.panels.OpenFiles()
	r.Advance(time.Second)
	sendActivity(r, 2, true, params{"id": "t", "kind": "thinking", "verb": "思考中", "summary": "仍在检查很长的路径和项目下的文件", "live": true})
	group, ok := r.AccessByRole(ui.RoleGroup, "思考与工具调用")
	panel, shown := r.AccessByRole(ui.RoleComplementary, "工作区工具")
	if !ok || !shown || group.Bounds.W <= 0 || group.Bounds.X+group.Bounds.W > panel.Bounds.X {
		t.Fatal(group.Bounds, panel.Bounds)
	}
	r.want("仍在检查")
}

func TestThinkingOnlyTimelineShowsEverySummary(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.store.collapseThinking.Set(false)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{{"key": "m/a0", "kind": "activity", "activity": params{
		"phases": []params{
			{"id": "first", "kind": "thinking", "verb": "已思考", "summary": "检查编号"},
			{"id": "last", "kind": "thinking", "verb": "已思考", "summary": "检查结果"},
		},
	}}}})
	r.settle()
	r.want("已思考")
	r.want("检查编号")
	r.want("检查结果")
	r.wantNo("时间线视图")
	if calls := r.backend.named("item.detail"); len(calls) != 0 {
		t.Fatal(calls)
	}
	r.click("收起活动")
	r.wantNo("检查编号")
	r.wantNo("检查结果")
}

func TestFailedActivityStaysNeutralUntilOpened(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("item.detail", params{"id": "bad", "blocks": []params{{"kind": "command", "exitCode": 1, "output": "测试没有通过"}}})
	sendActivity(r, 2, false, params{"kind": "running", "id": "bad", "tools": []params{{"id": "bad", "tool": "Bash", "verb": "运行", "object": "test", "status": "failed", "revision": "v1"}}})
	r.wantNo("执行时间线")
	r.click("展开活动")
	r.wantNo("失败")
	r.wantNo("测试没有通过")
	if len(r.backend.named("item.detail")) != 0 {
		t.Fatal("不应自动加载工具输出")
	}
	r.click("运行 test")
	r.want("测试没有通过")
	r.click("收起活动")
	r.wantNo("测试没有通过")
}

func TestActivityGroupsBetweenReplies(t *testing.T) {
	r := newRig(t, 1180, 940)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.SetDark(true)
	text := func(key, content string) params {
		return params{"key": key, "turn": "m", "kind": "assistant", "text": content, "done": true}
	}
	group := func(key string, header params, phases ...params) params {
		return params{"key": key, "turn": "m", "kind": "activity", "activity": params{"header": header, "running": header["live"], "phases": phases}}
	}
	first := group("a1", params{"title": "用了 2 个工具", "detail": "查看 2 · 思考 1 · 0.2 秒", "thinking": 1},
		params{"id": "r1", "kind": "thinking", "preview": "先检查输入框和消息列的宽度约束，确认它们是否使用同一个变量。\n\n还需要逐项核对以下内容。\n\n1. 内容区的最大宽度\n2. 两侧留白和窄窗口下的换行\n3. 输入框的实际可用宽度"},
		params{"id": "search", "kind": "exploring", "tools": []params{
			{"id": "find", "tool": "Grep", "icon": "text-search", "status": "failed", "verb": "搜索", "object": "查找输入框宽度相关的 CSS", "duration": "91ms"},
			{"id": "read", "tool": "Read", "icon": "file-text", "status": "success", "verb": "查看", "object": "package.json 里的测试脚本", "duration": "72ms"},
		}})
	second := group("a2", params{"title": "用了 2 个工具", "detail": "修改 2 个文件 · 1.1 秒"}, params{"id": "edit", "kind": "making", "tools": []params{
		{"id": "edit1", "tool": "Edit", "status": "success", "verb": "编辑", "object": "chat.css"},
		{"id": "edit2", "tool": "Edit", "status": "success", "verb": "编辑", "object": "composer.css"},
	}})
	header := params{"title": "正在用工具", "detail": "第 2 步", "live": true, "thinking": 1, "startedAt": time.Now().Add(-3400 * time.Millisecond).UnixMilli()}
	command := params{"id": "test", "tool": "Bash", "icon": "terminal", "verb": "运行", "object": "检查会话恢复界面", "status": "running"}
	last := group("a3", header, params{"id": "r3", "kind": "thinking", "preview": "改动涉及聊天布局和侧栏，分别运行对应测试，确认窗口缩放后两列仍能对齐。"},
		params{"id": "run", "kind": "running", "tools": []params{
			{"id": "layout", "tool": "Bash", "icon": "terminal", "status": "success", "verb": "运行", "object": "检查侧栏布局", "duration": "2.9s"}, command,
		}})
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		text("t1", "我先看看输入框和消息列表的宽度分别是怎么定的。"), first,
		text("t2", "宽度定义在两处，我把输入框改成和消息列共用同一个变量。"), second,
		text("t3", "改好了，跑一下相关测试，确认没把别的界面挤坏。"), last,
	}})
	r.settle()
	r.wantNo("查找输入框宽度")
	r.wantNo("composer.css")
	r.want("检查会话恢复界面")
	r.click("展开活动")
	r.want("查找输入框宽度")
	r.wantNo("composer.css")
	r.want("检查会话恢复界面")
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.wantNo("查看全部")
	r.wantNo("失败")
	r.shot("activity-groups")
	command["status"], header["title"], header["detail"], header["live"] = "success", "用了 2 个工具", "运行 2 · 思考 1 · 3.4 秒", false
	delete(header, "startedAt")
	last["activity"].(params)["running"] = false
	r.timeline("s1", 1, 3, params{"rows": []params{last}})
	r.settle()
	r.wantNo("检查会话恢复界面")
	r.want("查找输入框宽度")
}

func TestActivityLoadsFullThinkingWhenGroupOpens(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	sendActivity(r, 2, false, params{"id": "r", "kind": "thinking", "preview": "开头内容", "truncated": true, "revision": "v1"})
	if len(r.backend.named("item.detail")) != 0 {
		t.Fatal("预览不应读取全文")
	}
	r.backend.set("item.detail", params{"id": "r", "blocks": []params{{"kind": "thinking", "text": "开头内容\n\n**末尾内容**"}}})
	r.click("展开活动")
	r.wantNo("查看全部")
	r.want("末尾内容")
	r.wantNo("**末尾内容**")
	r.click("收起活动")
	r.wantNo("末尾内容")
}

// 长思考还在输出时追加显示，正文区域不重建。读取比更新慢时也要显示已读到的内容。
func TestLiveThinkingAppends(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	thought := func(revision string, live bool) params {
		return params{"id": "r", "kind": "thinking", "preview": "开头内容", "truncated": true, "live": live, "revision": revision}
	}
	full := func(text string) params {
		return params{"id": "r", "blocks": []params{{"kind": "thinking", "text": text}}}
	}
	r.backend.holdOp("item.detail")
	sendActivity(r, 2, true, thought("v1", true))
	r.want("开头内容")
	sendActivity(r, 3, true, thought("v2", true))
	r.answer("item.detail", 0, full("开头内容\n\n第二段"), nil)
	r.settle()
	r.want("第二段")
	if calls := r.backend.named("item.detail"); len(calls) != 2 {
		t.Fatalf("读到旧版本后应再读一次最新的：%d", len(calls))
	}
	before := len(r.Remakes())
	r.answer("item.detail", 1, full("开头内容\n\n第二段\n\n第三段"), nil)
	r.settle()
	r.want("第三段")
	for _, remake := range r.Remakes()[before:] {
		if strings.Contains(remake.At, "timeline.go") {
			t.Errorf("追加内容时重建了 %s 的 %d 个元素", remake.At, remake.Made)
		}
	}
	sendActivity(r, 4, false, thought("v3", false))
	r.click("展开活动")
	r.answer("item.detail", 2, full("开头内容\n\n第二段\n\n第三段\n\n**结论**"), nil)
	r.settle()
	r.want("结论")
	r.wantNo("**结论**")
}

func TestThinkingLoadFailureCanRetry(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("item.detail", errors.New("读取超时"))
	sendActivity(r, 2, false, params{"id": "r", "kind": "thinking", "preview": "开头内容", "truncated": true, "revision": "v1"})
	r.click("展开活动")
	r.want("读取超时")
	r.backend.set("item.detail", params{"id": "r", "blocks": []params{{"kind": "thinking", "text": "全部思考"}}})
	r.click("重试")
	r.want("全部思考")
	r.wantNo("读取超时")
}

func TestActivitySummaryHover(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.SetDark(true)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "think", "kind": "activity", "turn": "m", "activity": params{"header": params{"title": "已思考", "detail": "1 秒", "thinking": 1}, "phases": []params{{"id": "r", "kind": "thinking", "preview": "确认工作区路径。"}}}},
		{"key": "text", "kind": "assistant", "turn": "m", "text": "我先看看当前工作区里有什么。", "done": true},
		{"key": "tools", "kind": "activity", "turn": "m", "activity": params{"header": params{"title": "查看仓库并确认当前版本的界面实现"}, "phases": []params{{"id": "cmd", "kind": "running", "tools": []params{{"id": "cmd", "tool": "Bash", "verb": "运行", "object": "检查当前版本", "status": "success", "icon": "terminal"}}}}}},
	}})
	r.settle()
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.Advance(time.Second)
	r.shot("summary-default")
	button, ok := r.AccessByRole(ui.RoleButton, "展开活动")
	duration, found := r.Find("1 秒")
	if !ok || !found {
		t.Fatal("缺少思考摘要")
	}
	title, ok := r.Find("已思考")
	body, found := r.Find("我先看看当前工作区里有什么。")
	if !ok || !found || title.X-body.X < 19 || title.X-body.X > 23 {
		t.Fatalf("思考图标应与正文左对齐，标题位于图标之后 %v %v", title, body)
	}
	before := r.Image()
	b := button.Bounds
	r.MoveTo(ui.Point{X: b.X + b.W - 20, Y: b.Y + b.H/2})
	r.Advance(time.Second)
	r.shot("summary-hover")
	after := r.Image()
	if rect, ok := r.Find("1 秒"); !ok || rect != duration {
		t.Fatal("悬停时文字不应移动")
	}
	// 箭头应紧接时长，不能移到整行的最右端。
	edge := int(duration.X + duration.W)
	y := int(b.Y + b.H/2)
	if before.RGBAAt(edge+40, y) == after.RGBAAt(edge+40, y) {
		t.Fatal("悬停时缺少整行底色")
	}
	for x := edge + 2; x < edge+26; x++ {
		for dy := -5; dy <= 5; dy++ {
			if int(after.RGBAAt(x, y+dy).R)-int(before.RGBAAt(x, y+dy).R) > 35 {
				return
			}
		}
	}
	t.Fatal("悬停箭头未出现在时长旁")
}

func TestActivityBulkTogglePerTurn(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	group := func(key, id, verb, object string) params {
		return params{"key": key, "turn": "m", "kind": "activity", "activity": params{
			"header": params{"title": "用了 1 个工具"}, "toolCount": 1,
			"phases": []params{{"id": id, "kind": "running", "tools": []params{{"id": id, "tool": "Bash", "verb": verb, "object": object, "status": "success", "revision": "v1"}}}},
		}}
	}
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "m/user", "turn": "m", "kind": "user", "user": params{"text": "检查界面", "messageId": "m"}},
		group("m/a0", "t1", "运行", "检查布局"),
		group("m/a1", "t2", "运行", "检查样式"),
	}})
	r.settle()
	r.want("展开全部")
	r.wantNo("检查布局")
	r.wantNo("检查样式")
	r.click("展开全部")
	r.want("检查布局")
	r.want("检查样式")
	r.want("收起全部")
	r.click("收起全部")
	r.wantNo("检查布局")
	r.wantNo("检查样式")
	r.want("展开全部")
}

func TestActivityToolDetailExpansionModes(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("item.detail", params{"id": "cmd", "blocks": []params{{"kind": "command", "running": true, "output": "第一段输出"}}})
	phase := func(id, verb string) params {
		return params{"id": id, "kind": "running", "live": true, "verb": "执行中", "rest": "1 条命令", "tools": []params{
			{"id": id, "tool": "Bash", "verb": verb, "object": id, "status": "running", "revision": "v1"},
		}}
	}
	sendActivity(r, 2, true, phase("cmd", "正在运行"))
	r.want("第一段输出")

	r.store.toolDetailExpansion.Set("never")
	r.settle()
	r.backend.set("item.detail", params{"id": "cmd2", "blocks": []params{{"kind": "command", "running": true, "output": "第二段输出"}}})
	sendActivity(r, 3, true, phase("cmd2", "正在运行"))
	r.wantNo("第二段输出")
	if calls := r.backend.named("item.detail"); len(calls) != 1 {
		t.Fatalf("从不展开时不应提前读取详情：%d", len(calls))
	}
	r.click("正在运行 cmd2，进行中")
	r.want("第二段输出")

	r.store.toolDetailExpansion.Set("always")
	r.settle()
	r.backend.set("item.detail", params{"id": "read", "blocks": []params{{"kind": "plain", "text": "读取到的内容"}}})
	sendActivity(r, 4, true, params{"id": "read", "kind": "exploring", "live": true, "verb": "探索中", "rest": "1 个文件", "tools": []params{
		{"id": "read", "tool": "Read", "verb": "正在读取", "object": "demo.go", "status": "running", "revision": "v1"},
	}})
	r.want("读取到的内容")
}

func TestActivityUsesGeneratedSummaryTitle(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("activity.summary", params{"g1": "排查输入框宽度"})
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{{"key": "m/a0", "turn": "m", "kind": "activity", "activity": params{
		"header": params{"title": "用了 2 个工具"}, "summaryAnchor": "g1", "summaryReady": true, "toolCount": 2,
		"phases": []params{{"id": "p", "kind": "exploring", "verb": "已探索", "tools": []params{
			{"id": "g1", "tool": "Read", "verb": "读取", "object": "a.ts", "status": "success", "revision": "v1"},
			{"id": "g2", "tool": "Read", "verb": "读取", "object": "b.ts", "status": "success", "revision": "v1"},
		}}},
	}}}})
	r.settle()
	r.want("排查输入框宽度")
	if calls := r.backend.named("activity.summary"); len(calls) != 1 || calls[0].Params["anchor"] != "g1" || calls[0].Params["sessionId"] != "s1" {
		t.Fatalf("摘要请求参数不符：%v", calls)
	}
}

func TestActivitySummaryFollowsAnchorAndReadiness(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.holdOp("activity.summary")
	update := func(seq int, anchor string, ready bool) {
		r.timeline("s1", 1, seq, params{"reset": seq == 2, "rows": []params{{"key": "m/a0", "turn": "m", "kind": "activity", "activity": params{
			"header": params{"title": "用了 1 个工具"}, "summaryAnchor": anchor, "summaryReady": ready, "toolCount": 1,
			"phases": []params{{"id": anchor, "kind": "exploring", "verb": "已探索", "tools": []params{
				{"id": anchor, "tool": "Read", "verb": "读取", "object": "a.ts", "status": "success", "revision": "v1"},
			}}},
		}}}})
		r.settle()
	}
	update(2, "a", true)
	update(3, "a", true)
	if n := len(r.backend.named("activity.summary")); n != 1 {
		t.Fatalf("相同记录重复请求摘要 %d 次", n)
	}
	update(4, "b", true)
	update(5, "a", true)
	r.answer("activity.summary", 0, params{"a": "旧摘要"}, nil)
	r.answer("activity.summary", 1, params{"b": "无关摘要"}, nil)
	r.wantNo("旧摘要")
	r.wantNo("无关摘要")
	r.answer("activity.summary", 2, params{"a": "当前摘要"}, nil)
	r.want("当前摘要")
	update(6, "a", false)
	r.wantNo("当前摘要")
	r.want("用了 1 个工具")
	update(7, "b", true)
	r.answer("activity.summary", 3, params{"b": "新摘要"}, nil)
	r.want("新摘要")
}

func TestActivityDiffPreviewToggle(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("item.detail", params{"id": "edit", "blocks": []params{{"kind": "diff", "title": "a.ts", "text": "@@ -1 +1 @@\n-old\n+new", "files": []string{"a.ts"}, "additions": 1, "deletions": 1, "marks": ""}}})
	sendActivity(r, 2, false, params{"kind": "making", "id": "edit", "tools": []params{{"id": "edit", "tool": "Edit", "verb": "编辑", "object": "a.ts", "status": "success", "revision": "v1"}}})
	r.click("展开活动")
	r.click("编辑 a.ts")
	r.want("+new")
	r.store.showEditDiffPreview.Set(false)
	r.settle()
	r.wantNo("+new")
	r.want("+1")
	r.want("−1")
}

func TestActivityToolDetailOnlyOnHover(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{{
		"key": "tools", "kind": "activity", "turn": "m",
		"activity": params{
			"header": params{"title": "用了 2 个工具", "detail": "使用技能 1 · 运行 1 · 思考 1 · 6.1 秒", "thinking": 1},
			"phases": []params{
				{"id": "r1", "kind": "thinking", "verb": "已思考", "rest": "1 秒", "preview": "先检查技能"},
				{"id": "s1", "kind": "generic", "verb": "已使用", "tools": []params{{"id": "s1", "tool": "Skill", "verb": "使用技能", "object": "review", "status": "success"}}},
				{"id": "c1", "kind": "running", "verb": "已执行", "tools": []params{{"id": "c1", "tool": "Bash", "verb": "运行", "object": "go test", "status": "success"}}},
			},
		},
	}}})
	r.settle()
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.Advance(time.Second)
	r.want("用了 2 个工具")
	r.wantNo("使用技能 1")
	button, ok := r.AccessByRole(ui.RoleButton, "展开活动")
	if !ok {
		t.Fatal("缺少活动按钮")
	}
	b := button.Bounds
	r.MoveTo(ui.Point{X: b.X + 20, Y: b.Y + b.H/2})
	r.settle()
	r.want("使用技能 1 · 运行 1 · 思考 1 · 6.1 秒")
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.settle()
	r.wantNo("使用技能 1")
	r.click("展开活动")
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.settle()
	r.wantNo("使用技能 1")
	r.wantNo("按阶段查看")
	r.wantNo("收起阶段导航")
	r.wantNo("全部步骤")
}

func TestActivityChevronHidesAfterCollapse(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.SetDark(true)
	sendActivity(r, 2, false, params{"id": "cmd", "kind": "running", "verb": "已执行", "tools": []params{
		{"id": "cmd", "tool": "Bash", "verb": "运行", "object": "echo ok", "status": "success"},
	}})
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.Advance(time.Second)
	title, ok := r.Find("用了 1 个工具")
	if !ok {
		t.Fatal("缺少活动标题")
	}
	button, ok := r.AccessByRole(ui.RoleButton, "展开活动")
	if !ok {
		t.Fatal("缺少展开按钮")
	}
	idle := r.Image()
	edge, y := int(title.X+title.W), int(button.Bounds.Y+button.Bounds.H/2)
	r.click("展开活动")
	r.want("执行时间线")
	r.click("收起活动")
	r.wantNo("执行时间线")
	// 鼠标移开但不点其他控件，焦点仍停在活动按钮上；箭头必须立即收起而非残留。
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.Advance(time.Second)
	after := r.Image()
	for x := edge + 2; x < edge+24; x++ {
		for dy := -5; dy <= 5; dy++ {
			if idle.RGBAAt(x, y+dy) != after.RGBAAt(x, y+dy) {
				t.Fatalf("收起并移开鼠标后箭头仍残留于 (%d,%d): %v -> %v", x, y+dy, idle.RGBAAt(x, y+dy), after.RGBAAt(x, y+dy))
			}
		}
	}
	// 悬停时箭头仍应出现。
	r.MoveTo(ui.Point{X: button.Bounds.X + 20, Y: button.Bounds.Y + button.Bounds.H/2})
	r.Advance(time.Second)
	hover := r.Image()
	found := false
	for x := edge + 2; x < edge+24 && !found; x++ {
		for dy := -5; dy <= 5; dy++ {
			if int(hover.RGBAAt(x, y+dy).R)-int(idle.RGBAAt(x, y+dy).R) > 35 {
				found = true
				break
			}
		}
	}
	if !found {
		t.Fatal("悬停时箭头未出现")
	}
}

func TestActivityChevronDoesNotGhostOnUnhover(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.SetDark(true)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{{
		"key": "tools", "kind": "activity", "turn": "m",
		"activity": params{
			"header": params{"title": "用了 2 个工具", "detail": "运行 2 · 思考 1 · 3 秒", "thinking": 1},
			"phases": []params{
				{"id": "r1", "kind": "thinking", "verb": "已思考", "rest": "1 秒", "preview": "先检查环境"},
				{"id": "c1", "kind": "running", "verb": "已执行", "tools": []params{{"id": "c1", "tool": "Bash", "verb": "运行", "object": "ls", "status": "success"}}},
			},
		},
	}}})
	r.settle()
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.Advance(time.Second)
	title, ok := r.Find("用了 2 个工具")
	if !ok {
		t.Fatal("缺少活动标题")
	}
	button, ok := r.AccessByRole(ui.RoleButton, "展开活动")
	if !ok {
		t.Fatal("缺少展开按钮")
	}
	idle := r.Image()
	edge, y := int(title.X+title.W), int(button.Bounds.Y+button.Bounds.H/2)
	r.MoveTo(ui.Point{X: button.Bounds.X + 20, Y: button.Bounds.Y + button.Bounds.H/2})
	r.Advance(time.Second)
	r.want("运行 2 · 思考 1 · 3 秒")
	// 移出悬停后仅推进 40ms（短于 180ms 动效时长），标题旁不能出现跳回后滞留淡出的箭头残影。
	r.MoveTo(ui.Point{X: 12, Y: 420})
	r.Advance(40 * time.Millisecond)
	r.wantNo("运行 2 · 思考 1 · 3 秒")
	after := r.Image()
	for x := edge + 2; x < edge+24; x++ {
		for dy := -5; dy <= 5; dy++ {
			if int(after.RGBAAt(x, y+dy).R)-int(idle.RGBAAt(x, y+dy).R) > 15 {
				t.Fatalf("移出悬停后标题旁出现箭头残影 (%d,%d): %v -> %v", x, y+dy, idle.RGBAAt(x, y+dy), after.RGBAAt(x, y+dy))
			}
		}
	}
}

func TestActivityThinkingLabelsMatchAlma(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{{
		"key": "only", "kind": "activity", "turn": "m",
		"activity": params{
			"header": params{"title": "已思考", "detail": "1 秒", "thinking": 1},
			"phases": []params{{"id": "r0", "kind": "thinking", "verb": "已思考", "rest": "1 秒", "preview": "纯思考内容"}},
		},
	}}})
	r.settle()
	r.click("展开活动")
	r.want("纯思考内容")
	r.wantNo("思考 ·")
	count := 0
	for _, txt := range r.Texts() {
		if txt == "已思考" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("纯思考组不应重复渲染思考标题，实际出现 %d 次: %v", count, r.Texts())
	}

	r.timeline("s1", 1, 3, params{"reset": true, "rows": []params{{
		"key": "mixed", "kind": "activity", "turn": "m",
		"activity": params{
			"header": params{"title": "用了 1 个工具", "detail": "运行 1 · 思考 1 · 1 秒", "thinking": 1},
			"phases": []params{
				{"id": "r1", "kind": "thinking", "verb": "已思考", "rest": "1 秒", "preview": "先检查环境"},
				{"id": "c1", "kind": "running", "verb": "已执行", "tools": []params{{"id": "c1", "tool": "Bash", "verb": "运行", "object": "ls", "status": "success"}}},
			},
		},
	}}})
	r.settle()
	r.click("展开活动")
	r.want("已思考")
	r.want("1 秒")
	r.wantNo("思考 ·")
	r.want("先检查环境")
}
