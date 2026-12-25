package settings

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// null 是桌面接口里明确的空值，省略表示不改。
var null = any(doc{"$null": true})

func personalRig(t *testing.T) *rig {
	r := newRig(t, 1240, 820)
	state := doc{"checkIn": true, "reportResults": true, "quietHours": doc{"start": "22:00", "end": "08:00"}, "receiptEmoji": "👀", "permissions": doc{"web": "allow", "browser": "ask", "files": "ask", "send": "never", "spend": "never"}}
	r.backend.set("personalSettings", state)
	r.backend.set("personalUpdateSettings", func(args []any) any {
		next := state
		for key, value := range fields(args[0]) {
			if same(value, null) {
				value = nil
			}
			if levels := fields(value); key == "permissions" {
				for level, choice := range levels {
					next = put(next, choice, "permissions", level)
				}
			} else {
				next = put(next, value, key)
			}
		}
		state = next
		return next
	})
	r.backend.set("personalSetCheckIn", func(args []any) any { return args[0] })
	r.backend.set("personalPreferences", []any{doc{"id": "x1", "text": "周末不要提醒工作上的事"}})
	r.backend.set("personalPastMains", []any{doc{"projectId": "p1", "projectName": "示例项目", "sessionId": "s2", "title": "上周的主对话", "endedAt": "2026-12-11T12:00:00Z"}})
	r.backend.set("personalOverview", doc{"runs": []any{
		doc{"id": "r1", "kind": "dispatch", "title": "整理下载文件夹", "status": "running", "startedAt": time.Now().Add(-3 * time.Minute).UTC().Format(time.RFC3339), "projectId": "personal", "sessionId": "s9", "costUsd": 0.0123},
		doc{"id": "r2", "kind": "heartbeat", "title": "例行检查", "status": "completed", "startedAt": "2026-12-11T02:00:00Z"},
	}})
	return r
}

func TestPersonalPage(t *testing.T) {
	r := personalRig(t)
	r.open("个人助手")
	r.want("上周的主对话", "示例项目 · 2026/12/11 换下", "周末不要提醒工作上的事", "运行中 · 3 分钟 · $0.012")
	r.wantNo("例行检查")
	r.shot("personal-data")
	r.click("主动问候")
	if args := r.last("personalSetCheckIn"); args[0] != false {
		t.Errorf("主动问候参数不对：%v", args)
	}
	r.enter("安静时段开始", "23:30")
	r.press(ui.KeyEnter)
	if got := str(r.last("personalUpdateSettings")[0], "quietHours", "start"); got != "23:30" {
		t.Errorf("安静时段没有写入：%q", got)
	}
	r.click("安静时段")
	if args := r.last("personalUpdateSettings"); !same(at(args[0], "quietHours"), null) {
		t.Errorf("关闭安静时段应写入明确的空值，省略会被当成不改：%v", args)
	}
	r.wantNo("安静时段开始")
	r.click("不加")
	if args := r.last("personalUpdateSettings"); !same(at(args[0], "receiptEmoji"), null) {
		t.Errorf("回执表情参数不对：%v", args)
	}
	r.clickIn("搜索和阅读网页", "不可以")
	if got := str(r.last("personalUpdateSettings")[0], "permissions", "web"); got != "never" {
		t.Errorf("权限没有写入：%q", got)
	}
	r.backend.set("personalUpdateSettings", errors.New("状态文件被占用"))
	r.click("后台做完告诉我")
	r.want("状态文件被占用")
}

func TestPersonalPreferences(t *testing.T) {
	r := personalRig(t)
	r.open("个人助手")
	r.backend.set("personalAddPreference", []any{doc{"id": "x1", "text": "周末不要提醒工作上的事"}, doc{"id": "x2", "text": "少发表情"}})
	r.enter("新的偏好", " 少发表情 ")
	r.click("添加")
	if args := r.last("personalAddPreference"); args[0] != "少发表情" {
		t.Errorf("添加的偏好不对：%v", args)
	}
	r.want("少发表情")
	r.backend.set("personalRemovePreference", []any{})
	r.click("删除「少发表情」")
	if args := r.last("personalRemovePreference"); args[0] != "x2" {
		t.Errorf("删除的偏好不对：%v", args)
	}
	// 添加失败时把文字放回输入框。
	r.backend.set("personalAddPreference", errors.New("已达上限"))
	r.enter("新的偏好", "再来一条")
	r.click("添加")
	r.want("已达上限", "再来一条")
}

func TestPersonalMainAndRuns(t *testing.T) {
	r := personalRig(t)
	r.open("个人助手")
	r.backend.set("personalAction", nil)
	r.click("停止")
	if args := r.last("personalAction"); str(args[0], "kind") != "stop-run" || str(args[0], "runId") != "r1" {
		t.Errorf("停止参数不对：%v", args)
	}
	r.backend.set("personalSetMain", doc{"projectId": "p1", "sessionId": "s2"})
	r.click("切回")
	if !r.c.IsOpen() || len(r.opened) != 1 || r.opened[0] != "p1/s2" {
		t.Errorf("切回后应在主窗口打开会话，设置保持打开：%v", r.opened)
	}
	if strings.Join(r.failures, "") != "" {
		t.Errorf("不应有失败：%v", r.failures)
	}
}
