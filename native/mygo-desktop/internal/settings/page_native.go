package settings

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo/ui"
)

type computerStatus struct {
	State, Owner, Diagnostic, LastOutcome string
	Preview, ActionLogging                bool
}
type computerReport struct {
	HelperPresent, RuntimeReady, StrictApproval bool
	WorkerPath, DriverVersion, Error            string
	Permissions                                 struct{ Accessibility, ScreenRecording string }
	Approvals                                   []struct{ AppName, BundleID, ApprovedAt, RevokedAt string }
	Audit                                       []struct {
		Action, Outcome, BundleID, ErrorCode string
		DurationMs                           int64
	}
}

func computerState(state string) string {
	switch state {
	case "disabled":
		return "已停用"
	case "ready":
		return "已就绪"
	case "paused":
		return "已暂停"
	case "taken-over":
		return "已由用户接管"
	}
	return "状态未知"
}

func permissionState(state string) string {
	switch state {
	case "granted":
		return "已授权"
	case "denied":
		return "未授权"
	}
	return "未知"
}

func (c *Center) computerPage() {
	if !c.hooks.Shared {
		note("电脑控制需要共享模式下的桌面辅助进程。请使用 pnpm mygo:shared 启动。")
		return
	}
	status := fetch[computerStatus](c, "computerStatus")
	diagnostics := newRemote[computerReport](c, computerDiagnostics, nil)
	work := c.task()
	change := func(method string, args ...any) { work.run(method, status.use, method, args...) }
	inspect := func(method string, args ...any) { work.run(method, diagnostics.use, method, args...) }
	failure(status.err.Get, status.load)
	ui.Show(status.ready.Get, func() {
		section("桌面控制", func() {
			ui.Dynamic(func() {
				current := status.get()
				note(computerState(current.State))
				if current.Owner != "" {
					note("当前会话 · " + current.Owner)
				}
				if current.Diagnostic != "" {
					alert(fixed(current.Diagnostic))
				}
				extensionToolbar(func() {
					control := func(label, op string, k kind) {
						button(label, k, func() { change("computerControl", op) }).Disabled(work.busy)
					}
					if current.State == "disabled" {
						button("启用控制", primary, func() { change("computerEnable") }).Disabled(work.busy)
					} else {
						if current.State == "ready" {
							control("暂停控制", "pause", secondary)
						} else {
							control("恢复控制", "resume", secondary)
						}
						if current.State != "taken-over" {
							control("接管控制", "takeover", secondary)
						}
						control("停止控制", "stop", danger)
					}
					button("刷新状态", quiet, status.load).Disabled(func() bool { return work.busy() || status.loading.Get() })
				})
			})
			rows(func() {
				switchRow("实时预览", "通过画中画显示当前操作的窗口。", func() bool { return status.get().Preview }, func(on bool) { change("computerPreview", on) }, work.busy)
				switchRow("记录操作", "保留动作、应用和结果，输入文字只记录长度。", func() bool { return status.get().ActionLogging }, func(on bool) { change("computerLogging", on) }, work.busy)
			})
		})
		sectionAbout("系统权限", "请为 Biny Computer Use 辅助应用授权。只有在检查权限或使用相关功能时才会启动它。", func() {
			extensionToolbar(func() {
				button("检查权限", secondary, func() { inspect(computerDiagnostics) }).Disabled(work.busy)
				button("测试组件", secondary, func() { inspect("computerTest") }).Disabled(work.busy)
				button("设置辅助功能", secondary, func() { inspect(computerAccessibility) }).Disabled(work.busy)
				button("屏幕录制设置", secondary, func() { c.OpenURL("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") })
			})
			ui.Dynamic(func() {
				if !diagnostics.ready.Get() {
					return
				}
				d := diagnostics.get()
				if !d.HelperPresent {
					note("未找到辅助应用，请重新构建安装包。")
				} else if d.RuntimeReady {
					note("组件已连接 · " + d.DriverVersion)
				} else {
					note("组件尚未就绪")
				}
				note("辅助功能 · " + permissionState(d.Permissions.Accessibility) + "    屏幕录制 · " + permissionState(d.Permissions.ScreenRecording))
				if d.Error != "" {
					alert(fixed(d.Error))
				}
				rows(func() {
					switchRow("逐个应用授权", "只允许已明确授权的应用。", fixed(d.StrictApproval), func(on bool) { inspect("computerStrict", on) }, work.busy)
					for _, app := range d.Approvals {
						app := app
						row(app.AppName, app.BundleID, func() {
							if app.ApprovedAt != "" && app.RevokedAt == "" {
								button("撤销", danger, func() {
									c.ask(question{title: "撤销该应用的授权？", text: "撤销 " + app.BundleID + " 的授权。严格审批开启时，重新批准前将无法操作；关闭严格审批时，下次使用会自动授权。", action: "确认撤销", yes: func() { inspect("computerRevoke", app.BundleID) }})
								}).Label("撤销 " + app.AppName).Disabled(work.busy)
							} else {
								button("允许", secondary, func() { inspect("computerApprove", app.BundleID) }).Label("允许 " + app.AppName).Disabled(work.busy)
							}
						})
					}
				})
				if len(d.Audit) > 0 {
					section("最近操作", func() {
						rows(func() {
							for _, entry := range d.Audit {
								row(entry.Action+" · "+entry.BundleID, fmt.Sprintf("%s · %d ms %s", entry.Outcome, entry.DurationMs, entry.ErrorCode), func() {})
							}
						})
					})
				}
			})
		})
	})
	alert(work.err.Get)
}

type appshotsState struct {
	Active, Capturing bool
	Error             string
	Settings          struct{ Hotkey, Target string }
}

func appshotError(message string) string {
	switch {
	case strings.Contains(message, "tap_unavailable"), strings.Contains(message, "accessibility_not_granted"), strings.Contains(message, "ax_not_granted"):
		return "请在辅助功能设置中允许 Biny Computer Use，然后重试快捷键。"
	case strings.Contains(message, "screen_recording"), strings.Contains(message, "sc_not_granted"):
		return "请在屏幕录制设置中允许 Biny Computer Use，然后重新截图。"
	case strings.Contains(message, "excluded"), strings.Contains(message, "application_excluded"):
		return "当前应用在排除名单里（截图与窗口上下文都不会被采集）。请切到别的应用后重试。"
	case strings.Contains(message, "frontmost_changed"):
		return "截图期间目标应用发生了变化——请先切到你要截的窗口，再触发一次。"
	case strings.Contains(message, "frontmost_unavailable"), strings.Contains(message, "no_window"):
		return "当前没有可捕获的应用窗口。请先切到目标应用。"
	case strings.Contains(message, "capture_busy"):
		return "上一次截图还没结束，请稍候片刻再试。"
	case strings.Contains(message, "capture_expired"):
		return "这一张截图已过期（保留 5 分钟），请重新触发。"
	case strings.Contains(message, "budget_exceeded"):
		return "窗口内容超过 4 MB 上限，无法作为附件。请截一个内容更少的窗口。"
	case strings.Contains(message, "disconnected"):
		return "与桌面控制组件的连接已断开——请点「预热与重试」重新建立。"
	}
	return message
}

func appshotNeedsAccessibility(message string) bool {
	return strings.Contains(message, "tap_unavailable") || strings.Contains(message, "accessibility_not_granted") || strings.Contains(message, "ax_not_granted")
}

func (c *Center) appshotsPage() {
	if !c.hooks.Shared {
		note("应用截图需要共享模式下的桌面辅助进程。请使用 pnpm mygo:shared 启动。")
		return
	}
	status := fetch[appshotsState](c, "appshotsState")
	work := c.task()
	patch := func(key string) func(string) {
		return func(value string) { work.run(key, status.use, "appshotsSettings", doc{key: value}) }
	}
	failure(status.err.Get, status.load)
	ui.Show(status.ready.Get, func() {
		sectionAbout("应用截图", "截取前台窗口和可用的辅助功能上下文，加入聊天草稿。不会自动发送。", func() {
			extensionToolbar(func() {
				button("立即截图", primary, func() { work.run("capture", status.use, "appshotsCapture") }).Disabled(func() bool { return work.busy() || status.get().Capturing || c.hooks.project() == "" })
				button("预热与重试", secondary, func() { work.run("warm", status.use, "appshotsPrewarm") }).Disabled(work.busy)
			})
			form(func() {
				note("截图目标")
				segmented("截图目标", []option{{"current", "当前对话"}, {"new", "新对话"}}, func() string { return status.get().Settings.Target }, patch("target"), work.busy)
				note("截图快捷键")
				choose("截图快捷键", fixed([]option{{"", "关闭"}, {"double-cmd", "双击 ⌘"}, {"double-option", "双击 ⌥"}, {"double-shift", "双击 ⇧"}, {"Control+Alt+C", "⌃ + ⌥ + C"}}), func() string {
					h := status.get().Settings.Hotkey
					switch h {
					case "DoubleCommand":
						return "double-cmd"
					case "DoubleOption":
						return "double-option"
					case "DoubleShift":
						return "double-shift"
					}
					return h
				}, patch("hotkey"), work.busy)
				note(func() string {
					s := status.get()
					if s.Active {
						return "快捷键监听中"
					}
					if s.Settings.Hotkey != "" {
						return "快捷键已保存，监听尚未生效。"
					}
					return "未开启快捷键监听。"
				})
				alert(func() string { return appshotError(status.get().Error) })
				ui.Show(func() bool { return appshotNeedsAccessibility(status.get().Error) }, func() {
					button("打开辅助功能设置", secondary, func() {
						work.run("access", func(_ doc) {
							status.load()
							work.run("warm", status.use, "appshotsPrewarm")
						}, "computerAccessibility")
					}).Disabled(work.busy)
				})
			})
		})
		section("组件权限", func() {
			note("屏幕录制用于截取窗口，辅助功能用于快捷键和窗口上下文。请授权 Biny Computer Use。")
			extensionToolbar(func() {
				button("辅助功能设置", secondary, func() { c.OpenURL("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") })
				button("屏幕录制设置", secondary, func() { c.OpenURL("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") })
			})
		})
	})
	alert(func() string { return appshotError(work.err.Get()) })
	ui.Show(func() bool { return appshotNeedsAccessibility(work.err.Get()) }, func() {
		button("打开辅助功能设置", secondary, func() {
			work.run("access", func(_ doc) {
				status.load()
				work.run("warm", status.use, "appshotsPrewarm")
			}, "computerAccessibility")
		}).Disabled(work.busy)
	})
}
