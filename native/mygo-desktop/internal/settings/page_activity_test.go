package settings

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestStorageLimitAllowsOtherSettingsToSave(t *testing.T) {
	r := newRig(t, 1240, 820)
	fields(r.snapshot, "activity")["maxStorageMb"] = 100.0
	r.open("外观")
	r.click("深色")
	if str(r.saved(), "themePreference") != "dark" {
		t.Fatal("100 MB 存储上限阻止了主题保存")
	}
	for value, want := range map[float64]bool{99: false, 100: true, 100.5: false, 255: true, 256: true, 200000: true, 200001: false} {
		if valid(put(r.c.draft.edits.Peek(), value, "activity", "maxStorageMb")) != want {
			t.Errorf("存储上限 %v MB 校验结果不符", value)
		}
	}
}

func TestComputerHistoryPage(t *testing.T) {
	r := newRig(t, 1440, 920)
	runtime := activityRuntime{State: "running", CollectorAvailable: true, Sessions: 3, StorageBytes: 1234567, CurrentApplication: "Xcode", CurrentSessionID: "s1"}
	runtime.RecentSessions = []activitySessionSummary{{
		StartedAt: "2026-12-17T08:00:00Z", EndedAt: "2026-12-17T08:06:00Z", SnapshotCount: 22, EventCount: 26,
		AnalysisTitle: "核对交付日期", AnalysisDescription: "对照日历和项目周报核对日期。",
	}}
	fields(r.snapshot, "activity")["browserPollIntervalMs"] = 18000.0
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
		runtime.RecentSessions = nil
		runtime.StorageBytes = 0
		return runtime
	})
	r.backend.set("activitySearch", []activitySearchResult{{ID: "e1", Application: "Xcode", Summary: "编辑 MyGo 设置页", OccurredAt: "2026-12-17T08:00:00Z"}})
	r.backend.set("activityReport", ActivityReport{Date: "today", Markdown: "## 今日总结\n- 完成 Computer History 设置页", SessionCount: 1})

	r.open("Computer History")
	r.want("已暂停", "会话数", "3", "Xcode", "需授权")
	r.click("启用 Computer History")
	r.want("仅记录活动事件", "未授权屏幕录制", "已用 1.2 MB / 10.0 GB")
	r.wantNo("采集组件未接入")
	r.wantNo("仍需原版 Electron")
	r.want("最近会话", "核对交付日期", "6 分钟 · 22 张快照 · 26 个事件", "对照日历和项目周报核对日期。")
	r.want("采集", "截图防抖（毫秒）", "JPEG 质量", "OCR 语言", "每 N 张截图识别一次", "脱敏规则", "危险区")
	// 画面比较的内部阈值不放进设置页。
	for _, label := range []string{"直方图变化阈值", "像素差异阈值", "像素容差"} {
		r.wantNo(label)
	}
	if r.bounds("最近会话").Y >= r.bounds("macOS 权限").Y {
		t.Error("最近会话应紧随概览")
	}
	r.shot("history-overview")
	runtime.RecentSessions[0].AnalysisDescription = "交付日期已确认。"
	r.click("刷新最近会话")
	r.want("交付日期已确认。")
	snapshots := len(r.backend.named("activitySnapshot"))
	r.c.Client.Emit("activityEvent", json.RawMessage(`{"state":"running","collectorAvailable":true,"sessions":4,"screenLocked":true}`))
	r.settle()
	r.want("运行中 · 已锁屏", "4")
	if len(r.backend.named("activitySnapshot")) != snapshots {
		t.Fatal("收到完整推送后不应再次读取历史")
	}
	if args := r.last("activityUpdateSettings"); !same(fields(args[0]), doc{"enabled": true}) {
		t.Fatal(args)
	}
	r.want("现在只记录活动事件")
	r.backend.set("activityPermissions", activityPermissions{Platform: "darwin", ScreenRecording: "granted", OpenSettingsCapable: true})
	// 授权结束后自动重新读取，不用手动刷新。
	r.click("现在授权屏幕录制")
	r.want("已授权")
	r.wantNo("现在只记录活动事件")
	r.wantNo("未授权屏幕录制")
	r.c.Client.Emit("activityEvent", json.RawMessage(`{"state":"running","collectorAvailable":true,"sessions":4,"screenRecordingGranted":true}`))
	r.settle()
	r.want("正在记录")
	r.click("授权辅助功能")
	if !slices.Equal(r.granting, []string{screenRecording, accessibility}) {
		t.Fatal(r.granting)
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
	for _, interval := range []float64{0, 18000} {
		r.click("定期读取浏览器网址")
		if patch := fields(r.last("activityUpdateSettings")[0]); !same(patch, doc{"browserPollIntervalMs": interval}) {
			t.Fatalf("网址开关应只修改轮询间隔并恢复原值：%v", patch)
		}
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
	r.wantNo("核对交付日期")
	r.shot("computer-history")
}

// 采集和识别的设置在离开输入框时保存，留空的语言恢复原样，脱敏规则可以清空。
func TestComputerHistoryCaptureSettings(t *testing.T) {
	r := newRig(t, 1240, 820)
	activity := fields(r.snapshot, "activity")
	activity["enabled"] = true
	r.backend.set("activityUpdateSettings", func(args []any) any {
		for key, value := range args[0].(map[string]any) {
			activity[key] = value
		}
		return doc{"activity": activity, "configRevision": "next"}
	})
	r.open("Computer History")
	commit := func(label, text, key string, want any) {
		t.Helper()
		r.enter(label, text)
		r.click("搜索设置")
		if patch := fields(r.last("activityUpdateSettings")[0]); !same(patch, doc{key: want}) {
			t.Fatalf("%s 保存了 %v", label, patch)
		}
	}
	commit("截图防抖（毫秒）", "100", "captureDebounceMs", 3000.0)
	commit("每 N 张截图识别一次", "5", "ocrEveryNFrames", 5.0)
	commit("OCR 语言", "en-US, , ja", "ocrLanguages", []any{"en-US", "ja"})
	commit("脱敏规则", "EMP-\\d+", "ocrRedactRules", []any{"EMP-\\d+"})
	r.shot("history-capture")
	saved := len(r.backend.named("activityUpdateSettings"))
	r.enter("OCR 语言", "")
	r.click("搜索设置")
	if len(r.backend.named("activityUpdateSettings")) != saved {
		t.Fatal("留空的语言不应保存")
	}
	commit("脱敏规则", "", "ocrRedactRules", []any{})
}

func TestComputerHistoryReanalyze(t *testing.T) {
	r := newRig(t, 1240, 820)
	fields(r.snapshot, "activity")["enabled"] = true
	failed := activityRuntime{State: "running", CollectorAvailable: true, ScreenRecordingGranted: true, Sessions: 2}
	failed.Analysis.Failed = 1
	failed.RecentSessions = []activitySessionSummary{
		{ID: "live", StartedAt: "2026-12-17T09:00:00Z", Applications: []string{"Xcode"}},
		{ID: "s1", StartedAt: "2026-12-17T08:00:00Z", EndedAt: "2026-12-17T08:06:00Z", Applications: []string{"Safari"}, AnalysisStatus: "failed", AnalysisError: "余额不足"},
	}
	done := failed
	done.Analysis.Failed = 0
	done.RecentSessions = []activitySessionSummary{{ID: "s1", StartedAt: "2026-12-17T08:00:00Z", EndedAt: "2026-12-17T08:06:00Z", AnalysisTitle: "核对账单", AnalysisStatus: "analyzed"}}
	r.backend.set("activitySnapshot", failed)
	r.open("Computer History")
	r.want("分析失败：余额不足", "重试失败的（1）")
	r.shot("history-failed")
	if _, ok := r.control("重新分析 Xcode", clickRoles...); ok {
		t.Fatal("进行中的会话不能重新分析")
	}
	r.backend.set("activityReanalyze", errors.New("重新分析失败：余额不足"))
	r.click("重新分析 Safari")
	r.want("重新分析失败：余额不足")
	r.backend.set("activitySnapshot", done)
	r.backend.set("activityReanalyze", done)
	r.click("重新分析 Safari")
	if args := r.last("activityReanalyze"); len(args) != 1 || args[0] != "s1" {
		t.Fatal(args)
	}
	r.want("核对账单")
	r.wantNo("重试失败的（1）")
	r.backend.set("activityRetryFailed", done)
	r.c.Client.Emit("activityEvent", json.RawMessage(`{"state":"running","analysis":{"failed":3},"recentSessions":[{"id":"s1","startedAt":"2026-12-17T08:00:00Z"}]}`))
	r.settle()
	r.click("重试失败的（3）")
	r.last("activityRetryFailed")
	r.wantNo("重试失败的（3）")
}

// 从访达拖入的应用按路径找到标识；认不出的说明原因，不改动列表。
func TestComputerHistoryDropApplication(t *testing.T) {
	r := newRig(t, 1240, 1000)
	fields(r.snapshot, "activity")["enabled"] = true
	r.backend.set("activityApplications", []activityApplication{{BundleID: "com.example.secret", Name: "Secret App", Path: "/Applications/Secret.app"}})
	r.backend.set("activityUpdateSettings", doc{"activity": fields(r.snapshot, "activity"), "configRevision": "v2"})
	r.open("Computer History")
	add, ok := r.control("添加应用", clickRoles...)
	if !ok {
		t.Fatal("没有添加应用按钮")
	}
	at := ui.Point{X: add.Bounds.X + 2, Y: add.Bounds.Y + 2}
	if !r.DropFiles(at, "/tmp/notes.txt") {
		t.Fatal("应用列表应接受拖放")
	}
	r.settle()
	if len(r.backend.named("activityUpdateSettings")) != 0 {
		t.Fatal("不是应用的文件不应加入列表")
	}
	r.want("没有识别出「notes.txt」，请点「添加应用」从列表里选择。")
	add, _ = r.control("添加应用", clickRoles...)
	if !r.DropFiles(ui.Point{X: add.Bounds.X + 2, Y: add.Bounds.Y + 2}, "/Applications/Secret.app/") {
		t.Fatal("应用列表应接受拖放")
	}
	r.settle()
	apps := activityStringList(fields(r.last("activityUpdateSettings")[0]), "sensitiveApplications")
	if apps[len(apps)-1] != "com.example.secret" {
		t.Fatal(apps)
	}
}

func TestComputerHistoryNarrow(t *testing.T) {
	// 字号放大时，最窄的窗口也只放得下两列。
	r := newRig(t, 640, 680)
	r.backend.set("activitySnapshot", activityRuntime{State: "paused", CollectorAvailable: true, Sessions: 2235, StorageBytes: 991009178, CurrentApplication: "A very long application name that must not move the other columns"})
	r.backend.set("activityPermissions", activityPermissions{Platform: "darwin", ScreenRecording: "granted", OpenSettingsCapable: true})
	r.open("Computer History")
	r.want("已暂停", "已授权", "需授权")
	first, second := r.bounds("会话数"), r.bounds("截图存储")
	third, fourth := r.bounds("当前会话"), r.bounds("前台应用")
	if first.Y != second.Y || third.Y != fourth.Y || first.X != third.X || second.X != fourth.X || third.Y <= first.Y {
		t.Fatalf("窄窗口的两行统计未对齐 %v %v %v %v", first, second, third, fourth)
	}
	r.shot("history-narrow")
}

func TestComputerHistoryBrowserReadingOff(t *testing.T) {
	r := newRig(t, 1240, 820)
	activity := fields(r.snapshot, "activity")
	activity["enabled"], activity["browserPollIntervalMs"] = true, 0.0
	r.backend.set("activityUpdateSettings", doc{"activity": put(activity, 12_000.0, "browserPollIntervalMs"), "configRevision": "v2"})
	r.open("Computer History")
	r.want("定期读取浏览器网址")
	if len(r.backend.named("activityUpdateSettings")) != 0 {
		t.Fatal("打开页面不应恢复网址读取")
	}
	r.click("定期读取浏览器网址")
	if patch := fields(r.last("activityUpdateSettings")[0]); !same(patch, doc{"browserPollIntervalMs": 12_000.0}) {
		t.Fatalf("手动开启时应使用默认间隔：%v", patch)
	}
}

// 填完上限直接点开关：失去焦点先保存上限，开关排在后面，两项都写入。
func TestActivityChangesQueue(t *testing.T) {
	r := newRig(t, 1240, 820)
	activity := fields(r.snapshot, "activity")
	activity["enabled"], activity["ocrEnabled"] = true, false
	r.backend.holdOp("activityUpdateSettings")
	r.open("Computer History")
	r.enter("最大存储（MB）", "20480")
	r.click("本地截图文字识别（OCR）")
	if calls := r.backend.named("activityUpdateSettings"); len(calls) != 1 || num(calls[0].args[0], "maxStorageMb") != 20480 {
		t.Fatalf("应先保存上限：%v", calls)
	}
	r.reply("activityUpdateSettings", doc{"activity": put(activity, 20480.0, "maxStorageMb"), "configRevision": "v2"}, nil)
	args := r.last("activityUpdateSettings")
	if !same(args[0], doc{"ocrEnabled": true}) || args[1] != "v2" {
		t.Fatalf("开关应排在后面并用新版本保存：%v", args)
	}
}

// 引导失败时说明原因，页面仍可再次授权。
func TestActivityPermissionFailure(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.grantErr = errors.New("无法打开系统设置")
	r.backend.set("activityPermissions", activityPermissions{Platform: "darwin", ScreenRecording: "denied", Accessibility: true, OpenSettingsCapable: true})
	r.open("Computer History")
	r.click("授权屏幕录制")
	if len(r.failures) != 1 || r.failures[0] != "无法打开系统设置" {
		t.Fatal(r.failures)
	}
	r.want("需授权")
}

// 系统已经授权而记录程序还没有生效时，说明要重新打开应用。
func TestActivityGrantNeedsRelaunch(t *testing.T) {
	r := newRig(t, 1240, 820)
	fields(r.snapshot, "activity")["enabled"] = true
	r.backend.set("activitySnapshot", activityRuntime{State: "running", CollectorAvailable: true})
	r.backend.set("activityPermissions", activityPermissions{Platform: "darwin", ScreenRecording: "granted", Accessibility: true, OpenSettingsCapable: true})
	r.open("Computer History")
	r.want("退出并重新打开 Biny 后恢复截图")
}

// 断线提示在后台恢复后收起，其他失败原因保留。
func TestActivityDisconnectNoticeClearsOnReconnect(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("activityUpdateSettings", bridge.ErrDisconnected)
	r.open("Computer History")
	r.click("启用 Computer History")
	r.want(bridge.ErrDisconnected.Error())
	r.c.Client.Emit(desk.BackendReady, nil)
	r.settle()
	r.wantNo(bridge.ErrDisconnected.Error())

	r.backend.set("activityUpdateSettings", errors.New("设置没有保存。"))
	r.click("启用 Computer History")
	r.c.Client.Emit(desk.BackendReady, nil)
	r.settle()
	r.want("设置没有保存。")
}

// 版本属于当前项目，要连同项目一起提交。被拒绝后重新读取，再点一次就用新版本。
func TestActivitySettingsUseProjectRevision(t *testing.T) {
	r := newRig(t, 1240, 820)
	activity := fields(r.snapshot, "activity")
	activity["enabled"], activity["browserPollIntervalMs"] = true, 0.0
	r.backend.set("activityUpdateSettings", errors.New("设置刚在别处更改过，这次修改没有保存，请再试一次。"))
	r.open("Computer History")
	before, project := r.snapshot["configRevision"], r.c.draft.project
	fresh := plain(r.snapshot).(map[string]any)
	fresh["configRevision"] = "config:elsewhere"
	r.backend.set("settingsSnapshot", doc(fresh))
	r.click("定期读取浏览器网址")
	if args := r.last("activityUpdateSettings"); project == "" || args[1] != before || args[2] != project {
		t.Fatalf("应按项目提交版本：%v", args)
	}
	r.backend.set("activityUpdateSettings", doc{"activity": put(activity, 12_000.0, "browserPollIntervalMs"), "configRevision": "v3"})
	r.click("定期读取浏览器网址")
	if args := r.last("activityUpdateSettings"); args[1] != "config:elsewhere" {
		t.Fatalf("重试应使用重新读取的版本：%v", args)
	}
}
