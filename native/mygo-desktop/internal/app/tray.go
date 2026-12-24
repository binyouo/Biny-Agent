package app

import (
	"encoding/json"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
)

// trayStates 是菜单栏里 Computer History 的状态说明。
var trayStates = map[string]string{
	"stopped": "已停止", "paused": "已暂停", "running": "正在记录", "permission_required": "需要系统权限", "unavailable": "当前不可用", "error": "记录出错",
}

// TrayLabels 是菜单栏菜单里随状态变化的两行：当前状态和开关名称。
func TrayLabels(state string) (status, toggle string) {
	status, toggle = "Computer History："+firstOf(trayStates[state], "正在读取"), "暂停记录 Computer History"
	if state == "paused" || state == "stopped" || state == "" {
		toggle = "开始记录 Computer History"
	}
	return status, toggle
}

// watchActivity 把 Computer History 的状态变化交给菜单栏。
func (s *Store) watchActivity() {
	if s.platform.ActivityState == nil {
		return
	}
	s.client.On("activityEvent", s.useActivityState)
}

func (s *Store) loadActivityState() {
	if s.platform.ActivityState == nil {
		return
	}
	s.client.Invoke(func(snapshot struct{ State string }, err error) {
		if err == nil {
			s.useActivityState(snapshot)
		}
	}, "activitySnapshot", false)
}

func (s *Store) useActivityState(snapshot struct{ State string }) {
	if snapshot.State != "" {
		s.platform.ActivityState(snapshot.State)
	}
}

// ToggleActivity 开始或暂停 Computer History。先读最新设置，避免覆盖设置页刚保存的内容。
func (s *Store) ToggleActivity() {
	fail := func(err error) { s.warn("Computer History 操作失败：" + err.Error()) }
	s.client.Invoke(func(settings struct {
		ConfigRevision string
		Activity       struct{ Enabled bool }
	}, err error) {
		if err != nil {
			fail(err)
			return
		}
		s.client.Invoke(func(_ json.RawMessage, err error) {
			if err != nil {
				fail(err)
				return
			}
			s.loadActivityState()
		}, "activityUpdateSettings", params{"enabled": !settings.Activity.Enabled}, settings.ConfigRevision)
	}, "activitySettings")
}

// ShowTodayActivity 生成并显示今日活动摘要。
func (s *Store) ShowTodayActivity() {
	s.tell("正在生成今日活动摘要…")
	s.client.Invoke(func(report settings.ActivityReport, err error) {
		if err != nil {
			s.warn("今日活动摘要生成失败：" + err.Error())
			return
		}
		s.slashResult.Set(&slashResult{Title: "今日活动摘要", Content: report.Text()})
	}, "activityReport", "today")
}
