package settings

import (
	"fmt"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type computerStatus struct {
	State, Owner, Diagnostic, LastOutcome string
	Preview, ActionLogging                bool
}

type computerReport struct {
	HelperPresent, SDKLoaded, RuntimeReady, StrictApproval bool
	FocusGuard                                             string
	UptimeSeconds                                          float64
	WorkerPath, DriverVersion, Error                       string
	Permissions                                            struct{ Accessibility, ScreenRecording string }
	Approvals                                              []struct {
		AppName, BundleID, ApprovedAt, RevokedAt, LastUsedAt string
		UseCount                                             int
	}
	Audit []struct {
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

var computerField = st.Of(st.Width(st.Fill), st.Background(kit.Surface), st.BorderColor(kit.BorderSubtle), st.BorderWidth(1), st.Radius(12), st.Align(st.Center), st.Gap(px(8)), pad(5.6, 12.6), st.MinHeight(px(36)))

func (c *Center) computerPage() {
	if !kit.Mac {
		note("桌面控制目前只支持 macOS。")
		return
	}
	if !c.hooks.Shared {
		note("电脑控制需要共享模式下的桌面辅助进程。请使用 pnpm mygo:shared 启动。")
		return
	}
	// 只读取状态。权限诊断、授权和可能截图的测试均由用户主动触发。
	status := fetch[computerStatus](c, "computerStatus")
	diagnostics := newRemote[computerReport](c, computerDiagnostics, nil)
	work := c.task()
	tested := ui.NewSignal(false)
	change := func(method string, args ...any) {
		work.run(method, func(next computerStatus) { status.use(next); c.draft.reload() }, method, args...)
	}
	inspect := func(method string, args ...any) {
		if work.busy() {
			return
		}
		tested.Set(false)
		work.run(method, func(d computerReport) {
			diagnostics.use(d)
			if method == "computerTest" {
				tested.Set(true)
			}
			if method == "computerTest" || method == computerAccessibility {
				status.load()
			}
		}, method, args...)
	}
	refresh := func() { inspect(computerDiagnostics) }
	poll(fixed(1500*time.Millisecond), func(done func()) {
		if !work.busy() && !status.loading.Peek() {
			status.load()
		}
		done()
	})
	disabled := func() bool { return work.busy() || !status.ready.Get() }
	desktopSection("cpu", "Computer Use", nil, func() {
		form(func() {
			ui.Row().Style(st.Width(st.Fill), st.Gap(px(16)), st.Align(st.Center), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle), st.PaddingBottom(px(12))).Children(func() {
				ui.Column().Style(kit.Grow, st.Gap(4)).Children(func() {
					ui.Text("桌面控制").Style(kit.Font(14), st.FontWeight(st.Medium), st.LineHeight(1.4))
					ui.Text("在后台操作原生 Mac 应用，需要桌面控制组件及 macOS 权限；截图会发送给当前模型。关闭会停止控制。").Style(kit.Font(12), st.TextColor(kit.Secondary), st.LineHeight(1.4), st.LetterSpacing(.08), st.Y(-1))
				})
				toggle("桌面控制", func() bool { return status.ready.Get() && status.get().State != "disabled" }, func(on bool) {
					if on {
						change("computerEnable")
					} else {
						change("computerControl", "stop")
					}
				}, disabled)
			})
			failure(status.err.Get, status.load)
			ui.Text("桌面控制组件").Style(desktopHeading, st.LineHeight(1.45))
			ui.Dynamic(func() {
				d := diagnostics.get()
				present := d.HelperPresent || d.SDKLoaded
				path, icon, tone := "点击检查权限查看组件状态", "help", kit.Tertiary
				if present {
					path, icon, tone = d.WorkerPath, "circle-check", kit.Green
				} else if diagnostics.ready.Get() {
					path = "未找到"
				} else if diagnostics.err.Get() != "" {
					path = "检查失败"
				} else if work.doing(computerDiagnostics) {
					path = "正在检查…"
				}
				ui.Row().Style(computerField).Children(func() {
					kit.Icon(icon, 16).Style(st.TextColor(tone))
					ui.Text(path).Selectable().Style(kit.Grow, st.Font("SF Mono, Menlo, monospace"), kit.Font(12.25), st.LineHeight(1.4), st.LetterSpacing(-.04))
					if present {
						label := "已安装"
						if d.DriverVersion != "" {
							label += " · v" + d.DriverVersion
						}
						ui.Text(label).Style(kit.Font(11.2), st.TextColor(kit.Secondary), st.NoShrink(true))
					}
				})
			})
			ui.Text("权限").Style(desktopHeading, st.LineHeight(1.4))
			ui.Dynamic(func() {
				d := diagnostics.get()
				ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Gap(px(12))).Children(func() {
					permission := func(label, state string) {
						icon, tone := "help", kit.Tertiary
						if state == "granted" {
							icon, tone = "circle-check", kit.Green
						} else if state == "denied" {
							icon, tone = "close", kit.Red
						}
						ui.Row().Role(ui.RoleStatus).Label(label+" · "+permissionState(state)).Style(computerField, kit.Grow, st.MinWidth(px(150))).Children(func() {
							ui.Text(label).Style(kit.Grow, kit.Font(13))
							kit.Icon(icon, 16).Style(st.TextColor(tone)).Tooltip(permissionState(state))
						})
					}
					permission("辅助功能", d.Permissions.Accessibility)
					permission("屏幕录制", d.Permissions.ScreenRecording)
				})
				if d.FocusGuard == "unavailable" {
					ui.Column().Style(computerField, st.Align(st.Start), st.BorderColor(kit.Red), st.TextColor(kit.Red)).Children(func() {
						ui.Text("焦点保护未生效").Style(kit.Font(12), st.FontWeight(st.Semibold))
						ui.Text("后台输入不可用。请重新授予辅助功能权限后重试。").Style(kit.Font(12))
					})
				}
			})
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(px(10)), st.Wrap(true)).Children(func() {
				iconButton("shield", "授权辅助功能", secondary, func() { inspect(computerAccessibility) }).Disabled(work.busy)
				iconButton("refresh", func() string {
					if diagnostics.ready.Get() {
						return "刷新"
					}
					return "检查权限"
				}, secondary, refresh).Label("检查权限").Disabled(work.busy)
				iconButton("eye", "测试我的配置", secondary, func() { inspect("computerTest") }).Disabled(work.busy)
			})
			alert(work.err.Get)
			failure(diagnostics.err.Get, diagnostics.load)
			alert(func() string { return diagnostics.get().Error })
			alert(func() string { return status.get().Diagnostic })
			ui.Show(tested.Get, func() {
				ui.Dynamic(func() {
					d := diagnostics.get()
					if d.SDKLoaded && d.RuntimeReady {
						note(fmt.Sprintf("桌面控制组件 v%s 已运行 %.0f 秒", d.DriverVersion, d.UptimeSeconds))
					} else {
						note("桌面控制组件尚未就绪")
					}
					for _, p := range [][2]string{{"辅助功能", d.Permissions.Accessibility}, {"屏幕录制", d.Permissions.ScreenRecording}} {
						mark := "✗ "
						if p[1] == "granted" {
							mark = "✓ "
						}
						note(mark + p[0] + permissionState(p[1]))
					}
				})
			})
			option := func(icon, title, detail string, value func() bool, set func(bool), busy func() bool) {
				ui.Row().Style(computerField).Children(func() {
					kit.Icon(icon, 14).Style(st.TextColor(kit.Secondary), st.AlignSelf(st.Start), st.Margin(3, 0, 0, 0))
					ui.Column().Style(kit.Grow, st.Gap(4)).Children(func() {
						ui.Text(title).Style(kit.Font(13), st.LineHeight(1.4))
						ui.Text(detail).Style(kit.Font(12), st.TextColor(kit.Secondary), st.LineHeight(1.4))
					})
					toggle(title, value, set, busy)
				})
			}
			option("lock", "严格应用审批", "仅允许已批准的应用；关闭时首次使用自动授权。", func() bool { return diagnostics.get().StrictApproval }, func(on bool) { inspect("computerStrict", on) }, func() bool { return work.busy() || !diagnostics.ready.Get() })
			option("shield", "记录操作日志", "本地记录动作、参数与结果；输入的文字只记长度，不保存截图。", func() bool { return status.get().ActionLogging }, func(on bool) { change("computerLogging", on) }, disabled)
			option("eye", "画中画", "操控时在桌面与全屏空间悬浮显示，空闲自动收起；显示期间暂停活动截图。", func() bool { return status.get().Preview }, func(on bool) { change("computerPreview", on) }, disabled)
		}).Style(st.BorderWidth(0))
	})
	ui.Dynamic(func() {
		d := diagnostics.get()
		ready := diagnostics.ready.Get()
		if !ready {
			return
		}
		sectionWith(fmt.Sprintf("应用授权（%d）", len(d.Approvals)), func() { refreshButton("刷新应用授权", refresh, work.busy) }, func() {
			form(func() {
				note("严格模式下在此批准应用。关闭严格审批后，撤销的应用会在下次使用时自动重新授权。")
				if len(d.Approvals) == 0 {
					note("尚无应用授权记录。")
				}
				for _, app := range d.Approvals {
					approved := app.ApprovedAt != "" && app.RevokedAt == ""
					state := "待批准"
					if approved {
						state = "已批准"
					} else if app.RevokedAt != "" {
						state = "已撤销"
					}
					last := "从未"
					if app.LastUsedAt != "" {
						last = formatActivityRelative(app.LastUsedAt)
					}
					extensionToolbar(func() {
						labels(app.AppName, app.BundleID+" · "+state)
						note(fmt.Sprintf("使用 %d 次 · 最近 %s", app.UseCount, last))
						if approved {
							button("撤销授权", danger, func() {
								c.ask(question{title: "撤销该应用的授权？", text: "撤销 " + app.BundleID + " 的授权。严格审批开启时，重新批准前将无法操作；关闭严格审批时，下次使用会自动授权。", action: "确认撤销", yes: func() { inspect("computerRevoke", app.BundleID) }})
							}).Label("撤销 " + app.AppName).Disabled(work.busy)
						} else {
							button("批准应用", secondary, func() { inspect("computerApprove", app.BundleID) }).Label("允许 " + app.AppName).Disabled(work.busy)
						}
					})
				}
			})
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
	section("控制状态", func() {
		note(func() string {
			current := status.get()
			label := computerState(current.State)
			if current.Owner != "" {
				label += " · " + current.Owner
			}
			return label
		})
		extensionToolbar(func() {
			ui.DynamicOn(func() string { return status.get().State }, func(state string) {
				control := func(label, op string, k kind) {
					button(label, k, func() { change("computerControl", op) }).Disabled(disabled)
				}
				if state != "" && state != "disabled" {
					if state == "ready" {
						control("暂停控制", "pause", secondary)
					} else {
						control("恢复控制", "resume", secondary)
					}
					if state != "taken-over" {
						control("接管控制", "takeover", secondary)
					}
					control("停止控制", "stop", danger)
				}
			})
			button("屏幕录制设置", secondary, func() { c.OpenURL("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") })
		})
	})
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
	if !kit.Mac {
		note("应用截图目前只支持 macOS。")
		return
	}
	if !c.hooks.Shared {
		note("应用截图需要共享模式下的桌面辅助进程。请使用 pnpm mygo:shared 启动。")
		return
	}
	status := fetch[appshotsState](c, "appshotsState")
	work := c.task()
	patch := func(key string) func(string) {
		return func(value string) {
			work.run(key, func(next appshotsState) { status.use(next); c.draft.reload() }, "appshotsSettings", doc{key: value})
		}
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
