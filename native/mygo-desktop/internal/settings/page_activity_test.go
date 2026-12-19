package settings

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestComputerHistoryPage(t *testing.T) {
	r := newRig(t, 1440, 920)
	runtime := activityRuntime{State: "running", CollectorAvailable: true, Sessions: 3, StorageBytes: 1234567, CurrentApplication: "Xcode", CurrentSessionID: "s1"}
	r.backend.set("activitySnapshot", func([]any) any { return runtime })
	r.backend.set("activityPermissions", activityPermissions{Platform: "darwin", ScreenRecording: "denied", Accessibility: false, OpenSettingsCapable: true})
	r.backend.set("activityApplications", []activityApplication{{BundleID: "com.apple.keychainaccess", Name: "Keychain Access", Path: "/System/Applications/Utilities/Keychain Access.app"}, {BundleID: "com.example.secret", Name: "Secret App", Path: "/Applications/Secret.app"}})
	revision := "v1"
	r.backend.set("activityUpdateSettings", func(args []any) any {
		patch := args[0].(map[string]any)
		current := fields(r.snapshot["activity"])
		for key, value := range patch {
			current[key] = value
		}
		revision += "+"
		r.snapshot["activity"] = current
		r.snapshot["configRevision"] = revision
		return doc{"activity": current, "configRevision": revision}
	})
	r.backend.set("activityClear", func([]any) any {
		runtime.Sessions = 0
		runtime.StorageBytes = 0
		return runtime
	})
	r.backend.set("activityRequestPermission", func([]any) any { return nil })
	r.backend.set("openSystemSettings", func([]any) any { return nil })
	r.backend.set("activitySearch", []activitySearchResult{{ID: "e1", Application: "Xcode", Summary: "编辑 MyGo 设置页", OccurredAt: "2026-12-17T08:00:00Z"}})
	r.backend.set("activityReport", activityReport{Date: "today", Markdown: "## 今日总结\n- 完成 Computer History 设置页", SessionCount: 1})

	r.open("Computer History")
	r.want("已暂停", "会话数", "3", "Xcode", "需授权")
	r.click("启用 Computer History")
	r.want("正在记录")
	if args := r.last("activityUpdateSettings"); !same(fields(args[0]), doc{"enabled": true}) {
		t.Fatal(args)
	}
	r.click("申请并打开设置")
	if args := r.last("activityRequestPermission"); len(args) != 1 || args[0] != "screen-recording" {
		t.Fatal(args)
	}
	if args := r.last("openSystemSettings"); len(args) != 1 || args[0] != "screen-recording" {
		t.Fatal(args)
	}
	r.click("添加应用")
	r.want("Secret App")
	r.click("不记录 Secret App（com.example.secret）")
	apps := activityStringList(fields(r.last("activityUpdateSettings")[0]), "sensitiveApplications")
	if len(apps) != 7 || apps[len(apps)-1] != "com.example.secret" {
		t.Fatalf("排除列表 %v", apps)
	}
	r.enter("最大存储（MB）", "20480")
	r.press(ui.KeyEnter)
	if args := r.last("activityUpdateSettings"); num(args[0], "maxStorageMb") != 20480 {
		t.Fatal(args)
	}
	r.enter("画面轮询（毫秒）", "0")
	r.press(ui.KeyEnter)
	if args := r.last("activityUpdateSettings"); num(args[0], "visualPollMs") != 0 {
		t.Fatal(args)
	}
	r.enter("OCR 语言", "en-US, zh-Hans")
	r.press(ui.KeyEnter)
	if args := r.last("activityUpdateSettings"); len(list(args[0], "ocrLanguages")) != 2 {
		t.Fatal(args)
	}
	r.click("生成今日报告")
	r.want("今日报告", "完成 Computer History 设置页")
	r.enter("搜索 Computer History", "Xcode")
	r.click("搜索")
	r.want("编辑 MyGo 设置页")
	r.click("清除全部数据")
	r.clickIn("清除全部 Computer History 数据？", "清除")
	r.last("activityClear")
	r.want("0")
	r.wantNo("编辑 MyGo 设置页")
	r.wantNo("完成 Computer History 设置页")
	r.shot("computer-history")
}
