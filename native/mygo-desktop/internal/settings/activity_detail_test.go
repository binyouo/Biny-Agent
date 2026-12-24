package settings

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"testing"

	"github.com/egoist/mygo/ui"
)

func testActivityPreview(t *testing.T) string {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewRGBA(image.Rect(0, 0, 64, 40)), nil); err != nil {
		t.Fatal(err)
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(b.Bytes())
}

func TestComputerHistoryDetailsAreScopedToTheOpenSession(t *testing.T) {
	r := newRig(t, 1200, 860)
	r.backend.set("activitySnapshot", activityRuntime{
		State: "paused", Sessions: 1, RecentSessions: []activitySessionSummary{{ID: "s", AnalysisTitle: "历史会话"}},
	})
	r.backend.set("activitySessionDetail", doc{
		"id": "s", "startedAt": "2026-12-20T16:30:00Z", "eventCount": 2,
		"analysis": doc{"title": "核对截图", "summary": "记录访问受限"},
		"events": []doc{
			{"sessionId": "s", "summary": "开始测试", "url": "https://example.com"},
			{"sessionId": "other", "summary": "别的会话"},
		},
		"snapshots": []doc{
			{"id": "foreign", "sessionId": "other", "filePath": "/unused/private"},
			{"id": "first", "sessionId": "s", "width": 64, "height": 40},
			{"id": "second", "sessionId": "s", "width": 32, "height": 20},
		},
	})
	r.backend.holdOp("activitySnapshotPreview")
	r.open("Computer History")
	r.want("历史会话")
	for _, method := range []string{"activitySessionDetail", "activitySnapshotPreview", "activitySearch", "dailyMemoryNote"} {
		if len(r.backend.named(method)) != 0 {
			t.Fatalf("不应预取 %s", method)
		}
	}
	r.click("查看详情")
	r.want("活动会话详情", "核对截图", "记录访问受限", "开始测试", "64 × 40", "https://example.com")
	r.wantNo("别的会话")
	r.wantNo("/unused/private")
	if r.last("activitySessionDetail")[0] != "s" || len(r.backend.named("activitySnapshotPreview")) != 0 {
		t.Fatal("应先按会话读取，点击预览后才可读取截图")
	}
	r.clickIn("活动会话详情", "查看截图")
	if r.last("activitySnapshotPreview")[0] != "first" {
		t.Fatal("未按会话筛选截图")
	}
	r.clickIn("活动会话详情", "下一页截图")
	r.want("32 × 20")
	r.reply("activitySnapshotPreview", testActivityPreview(t), nil)
	r.wantNo("活动截图预览")
	r.clickIn("活动会话详情", "查看截图")
	if r.last("activitySnapshotPreview")[0] != "second" {
		t.Fatal("未切换截图")
	}
	r.reply("activitySnapshotPreview", "data:image/jpeg;base64,AAAA", nil)
	r.want("截图尺寸无效或过大")
	r.clickIn("活动会话详情", "重新加载")
	r.reply("activitySnapshotPreview", testActivityPreview(t), nil)
	r.want("活动截图预览")
	r.shot("history-session-preview")
	r.clickIn("活动会话详情", "隐藏截图")
	r.wantNo("活动截图预览")
	r.press(ui.KeyEscape)
	r.wantNo("活动会话详情")
	r.backend.set("activitySessionDetail", nil)
	r.click("查看详情")
	r.want("活动会话不存在或已被清理。")
	r.wantNo("开始测试")
}

func TestComputerHistorySearchAndDailyNote(t *testing.T) {
	r := newRig(t, 1040, 850)
	r.backend.holdOp("activitySearch")
	r.backend.set("activitySnapshot", activityRuntime{State: "paused"})
	r.open("Computer History")
	r.enter("搜索 Computer History", "旧查询")
	r.click("搜索")
	r.enter("搜索 Computer History", "新查询")
	r.reply("activitySearch", []doc{{"summary": "应被丢弃"}}, nil)
	r.wantNo("应被丢弃")
	r.click("搜索")
	r.reply("activitySearch", []doc{}, nil)
	r.want("没有匹配的活动记录。")
	r.enter("搜索 Computer History", "新记录")
	r.wantNo("没有匹配的活动记录。")
	r.press(ui.KeyEnter)
	r.reply("activitySearch", []doc{{"id": "21", "sessionId": "match", "snapshotId": "b", "summary": "查找到的记录"}}, nil)
	r.want("查找到的记录")
	var events []doc
	for i := 1; i <= 21; i++ {
		events = append(events, doc{"id": fmt.Sprint(i), "sessionId": "match", "summary": fmt.Sprintf("第 %d 条", i)})
	}
	r.backend.set("activitySessionDetail", doc{"id": "match", "events": events, "eventCount": 27,
		"snapshots": []doc{{"id": "a", "sessionId": "match"}, {"id": "b", "sessionId": "match", "width": 100, "height": 76}},
	})
	r.click("查看详情")
	r.want("活动会话详情", "第 21 条", "100 × 76", "已返回 21 / 27")
	r.wantNo("第 1 条")
	r.clickIn("活动会话详情", "上一页活动事件")
	r.want("第 1 条")
	r.wantNo("第 21 条")
	r.press(ui.KeyEscape)
	r.backend.set("dailyMemoryNote", errors.New("暂时无法读取"))
	r.click("查看今日记忆")
	r.want("暂时无法读取")
	r.backend.set("dailyMemoryNote", doc{"dateKey": "2026-12-21", "content": "完成离线测试"})
	r.clickIn("今日记忆", "重新加载")
	r.want("2026-12-21", "完成离线测试")
	if r.last("dailyMemoryNote")[0] != "today" {
		t.Fatal("应读取今天的记忆")
	}
	r.press(ui.KeyEscape)
	r.backend.set("dailyMemoryNote", doc{"dateKey": "2026-12-21"})
	r.click("查看今日记忆")
	r.want("今天还没有记忆笔记。")
	r.wantNo("完成离线测试")
}

func TestActivityPreviewRejectsUnexpectedContent(t *testing.T) {
	for _, input := range []string{`"file:///tmp/activity.jpg"`, `"data:image/png;base64,AAAA"`, `"data:image/jpeg;base64,!!"`, `42`} {
		var image activityPreview
		if err := image.UnmarshalJSON([]byte(input)); err == nil || image.bitmap != nil {
			t.Fatalf("意外接受了 %q", input)
		}
	}
}
