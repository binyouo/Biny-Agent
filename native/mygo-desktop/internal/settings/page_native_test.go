package settings

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

func TestComputerControlsAreExplicit(t *testing.T) {
	r := newRig(t, 960, 730)
	r.c.hooks.Shared = true
	r.backend.set("computerStatus", doc{"state": "ready", "preview": true})
	r.backend.set("computerControl", doc{"state": "paused", "preview": true})
	r.backend.set("computerDiagnostics", doc{"strictApproval": true, "permissions": doc{"accessibility": "granted", "screenRecording": "denied"}, "approvals": []doc{{"bundleId": "test.demo", "appName": "Demo"}}})
	r.open("Computer Use")
	if len(r.backend.named("computerDiagnostics")) != 0 || len(r.backend.named("computerTest")) != 0 || len(r.granting) != 0 {
		t.Fatal("页面加载不应启动诊断、申请权限或测试截图")
	}
	r.click("暂停控制")
	if args := r.last("computerControl"); len(args) != 1 || args[0] != "pause" {
		t.Fatal(args)
	}
	r.click("恢复控制")
	if args := r.last("computerControl"); args[0] != "resume" {
		t.Fatal(args)
	}
	r.backend.set("computerPreview", errors.New("fixture rejected"))
	r.click("画中画")
	r.click("画中画")
	if args := r.last("computerPreview"); args[0] != false || len(r.backend.named("computerPreview")) != 2 {
		t.Fatal("失败不应改变预览状态", args)
	}
	r.click("检查权限")
	r.click("允许 Demo")
	if args := r.last("computerApprove"); args[0] != "test.demo" {
		t.Fatal(args)
	}
	approved := doc{"strictApproval": true, "permissions": doc{"accessibility": "granted", "screenRecording": "denied"}, "approvals": []doc{{"bundleId": "test.demo", "appName": "Demo", "approvedAt": "2026-12-18T00:00:00Z"}}}
	r.backend.set("computerDiagnostics", approved)
	r.backend.set("computerRevoke", approved)
	r.click("检查权限")
	r.click("撤销 Demo")
	if len(r.backend.named("computerRevoke")) != 0 {
		t.Fatal("revoke should ask for confirmation")
	}
	r.click("取消")
	r.click("撤销 Demo")
	r.click("确认撤销")
	if args := r.last("computerRevoke"); args[0] != "test.demo" {
		t.Fatal(args)
	}
}
func TestAppshotTargetPatch(t *testing.T) {
	r := newRig(t, 880, 680)
	r.c.hooks.Shared = true
	r.backend.set("appshotsState", doc{"settings": doc{"target": "current", "hotkey": "double-cmd"}, "active": true})
	r.backend.set("appshotsSettings", doc{"settings": doc{"target": "new", "hotkey": "double-cmd"}, "active": true})
	r.open("Appshots")
	if len(r.backend.named("appshotsPrewarm")) != 0 || len(r.backend.named("appshotsCapture")) != 0 {
		t.Fatal("打开设置不应主动截图或开监听")
	}
	r.click("新对话")
	patch := r.last("appshotsSettings")[0].(map[string]any)
	if len(patch) != 1 || patch["target"] != "new" {
		t.Fatal(patch)
	}
}

func TestAppshotPermissionLink(t *testing.T) {
	r := newRig(t, 960, 730)
	r.c.hooks.Shared = true
	r.backend.set("appshotsState", doc{"settings": doc{"target": "current"}, "error": "tap_unavailable"})
	r.backend.set("appshotsPrewarm", doc{"settings": doc{"target": "current"}, "active": true})
	r.open("Appshots")
	r.click("授权")
	if !slices.Equal(r.granting, []string{accessibility}) || len(r.backend.named("appshotsPrewarm")) != 1 {
		t.Fatal("应引导辅助功能授权，结束后重新预热", r.granting)
	}
}
func TestNativeSettingsBounds(t *testing.T) {
	for _, tab := range []string{"Computer Use", "Appshots"} {
		for _, dark := range []bool{false, true} {
			for _, size := range []float32{10, 13, 32} {
				t.Run(tab, func(t *testing.T) {
					r := newRig(t, 800, 600)
					r.SetDark(dark)
					kit.FontSize.Set(size)
					t.Cleanup(func() { kit.FontSize.Set(13) })
					r.c.hooks.Shared = true
					r.backend.set("computerStatus", doc{"state": "ready"})
					r.backend.set("appshotsState", doc{"settings": doc{"target": "current"}})
					r.open(tab)
					labels := []string{"暂停控制", "接管控制", "停止控制"}
					if tab == "Appshots" {
						labels = []string{"立即截图", "预热与重试"}
					}
					// 控制状态位于审批列表之后。滚到底部，再从同一帧读取整组按钮。
					if tab == "Computer Use" {
						master, ok := r.AccessByRole(ui.RoleSwitch, "桌面控制")
						if !ok || master.Bounds.W < 20 || master.Bounds.H < 15 || master.Bounds.X+master.Bounds.W > 800 {
							t.Fatalf("开关不可见 %v", master.Bounds)
						}
						r.Scroll(ui.Point{X: 600, Y: 350}, 0, 10000)
						r.Advance(300 * time.Millisecond)
					}
					var prev ui.Rect
					for _, label := range labels {
						a, ok := r.AccessByRole(ui.RoleButton, label)
						b := a.Bounds
						if !ok || b.W < 20 || b.H < 15 || b.X < 0 || b.Y < 0 || b.X+b.W > 800 || b.Y+b.H > 600 || prev.X+prev.W > b.X+1 && prev.Y+prev.H > b.Y+1 {
							t.Fatalf("不可操作或重叠 %v %v size=%v dark=%v", prev, b, size, dark)
						}
						prev = b
					}
				})
			}
		}
	}
}

func TestComputerDiagnosticsAndSwitches(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.c.hooks.Shared = true
	status := doc{"state": "disabled"}
	report := doc{"workerPath": "/tmp/Biny.app", "helperPresent": true, "driverVersion": "1.2.3", "focusGuard": "unavailable", "permissions": doc{"accessibility": "denied", "screenRecording": "granted"}}
	r.backend.set("computerStatus", func([]any) any { return status })
	r.backend.set("computerDiagnostics", report)
	r.backend.set("computerEnable", func([]any) any { status = doc{"state": "ready"}; return status })
	r.backend.set("computerControl", doc{"state": "disabled"})
	r.backend.set("computerLogging", doc{"state": "ready", "actionLogging": true})
	r.backend.set("computerStrict", report)
	r.backend.set("computerTest", doc{"sdkLoaded": true, "runtimeReady": true, "driverVersion": "1.2.3", "uptimeSeconds": 23, "permissions": report["permissions"]})
	r.open("Computer Use")
	r.click("检查权限")
	r.click("授权辅助功能")
	if !slices.Equal(r.granting, []string{accessibility}) || len(r.backend.named("computerDiagnostics")) != 2 {
		t.Fatal("授权结束后应重新检查权限", r.granting)
	}
	r.want("焦点保护未生效", "已安装 · v1.2.3", "严格应用审批", "画中画")
	r.click("桌面控制")
	r.last("computerEnable")
	r.click("记录操作日志")
	if args := r.last("computerLogging"); args[0] != true {
		t.Fatal(args)
	}
	r.click("严格应用审批")
	if args := r.last("computerStrict"); args[0] != true {
		t.Fatal(args)
	}
	r.click("测试我的配置")
	r.want("桌面控制组件 v1.2.3 已运行 23 秒", "✗ 辅助功能未授权", "✓ 屏幕录制已授权")
	r.click("桌面控制")
	if args := r.last("computerControl"); args[0] != "stop" {
		t.Fatal(args)
	}
	r.open("Appshots")
	calls := len(r.backend.named("computerDiagnostics"))
	r.Advance(16 * time.Second)
	r.settle()
	if len(r.backend.named("computerDiagnostics")) != calls {
		t.Fatal("离开页面应停止诊断")
	}
}
