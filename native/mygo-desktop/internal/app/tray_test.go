package app

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestTrayActivity(t *testing.T) {
	r := newRig(t, 1100, 800)
	var states []string
	r.store.platform.ActivityState = func(state string) { states = append(states, state) }
	r.store.watchActivity()
	r.backend.set("activitySnapshot", params{"state": "paused"})
	r.ready(sessionOne)
	r.settle()
	r.store.client.Emit("activityEvent", json.RawMessage(`{"state":"running"}`))
	if len(states) != 2 || states[0] != "paused" || states[1] != "running" {
		t.Fatalf("状态变化不对：%v", states)
	}

	r.backend.set("activitySettings", params{"configRevision": "rev-1", "activity": params{"enabled": true}})
	r.store.ToggleActivity()
	r.settle()
	saved := r.backend.named("activityUpdateSettings")
	if len(saved) != 1 || saved[0].Args[0].(map[string]any)["enabled"] != false || saved[0].Args[1] != "rev-1" {
		t.Fatalf("保存的开关不对：%#v", saved)
	}

	r.backend.set("activityReport", params{"markdown": "上午整理了接口文档", "pendingModel": 2})
	r.store.ShowTodayActivity()
	r.settle()
	r.want("上午整理了接口文档")
	r.want("还有 2 个已结束会话尚未分析，报告只覆盖已分析的部分。")

	r.backend.set("activitySettings", errors.New("配置正忙"))
	r.store.ToggleActivity()
	r.settle()
	r.want("Computer History 操作失败：配置正忙")
}
