package app

import (
	"errors"
	"testing"
	"time"
)

// 项目菜单里的「项目说明」读出现在的内容，保存失败时留在原处，保存成功才关上。
func TestProjectPreferencesDialog(t *testing.T) {
	r := projectRig(t, 1280, 820)
	r.backend.set("projectPreferences", params{"instructions": "界面文字都用中文。", "concurrency": 2, "model": "gone",
		"models": []params{{"alias": "fast", "label": "快的模型"}, {"alias": "strong", "label": "强的模型"}}})
	r.store.dialogs.preferences.Set(projectTarget{ID: "p1", Name: "示例项目"})
	r.Advance(time.Second)
	r.settle()
	r.shot("project-preferences")
	if calls := r.backend.named("projectPreferences"); len(calls) != 1 || calls[0].Args[0] != "p1" {
		t.Fatalf("没有读这个项目的说明：%v", calls)
	}
	r.click("同时最多做几件：2 件")
	r.click("5 件")
	r.click("派出去的事用的模型：gone（已不可用）")
	r.click("强的模型")

	r.backend.set("projectPreferencesSave", errors.New("磁盘满了。"))
	r.click("保存")
	r.settle()
	if r.store.dialogs.preferences.Peek().ID == "" {
		t.Fatal("没存下来就关上了")
	}
	r.backend.set("projectPreferencesSave", nil)
	r.click("保存")
	r.settle()
	calls := r.backend.named("projectPreferencesSave")
	if len(calls) != 2 || calls[1].Args[0] != "p1" {
		t.Fatalf("保存的次数不对：%v", calls)
	}
	saved, _ := calls[1].Args[1].(map[string]any)
	if saved["instructions"] != "界面文字都用中文。" || saved["concurrency"] != 5.0 || saved["model"] != "strong" {
		t.Fatalf("保存的内容不对：%v", saved)
	}
	if r.store.dialogs.preferences.Peek().ID != "" {
		t.Fatal("保存后没有关上")
	}
}
