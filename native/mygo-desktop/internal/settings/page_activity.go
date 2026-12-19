package settings

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type activitySessionSummary struct {
	ID                  string   `json:"id"`
	StartedAt           string   `json:"startedAt"`
	EndedAt             string   `json:"endedAt"`
	SnapshotCount       int      `json:"snapshotCount"`
	EventCount          int      `json:"eventCount"`
	Applications        []string `json:"applications"`
	AnalysisTitle       string   `json:"analysisTitle"`
	AnalysisDescription string   `json:"analysisDescription"`
}

type activityRuntime struct {
	State                  string                   `json:"state"`
	CollectorAvailable     bool                     `json:"collectorAvailable"`
	ScreenRecordingGranted bool                     `json:"screenRecordingGranted"`
	AccessibilityGranted   bool                     `json:"accessibilityGranted"`
	FallbackAvailable      bool                     `json:"fallbackAvailable"`
	ScreenLocked           bool                     `json:"screenLocked"`
	Sessions               int                      `json:"sessions"`
	Events                 int                      `json:"events"`
	FallbackCaptures       int                      `json:"fallbackCaptures"`
	StorageBytes           int64                    `json:"storageBytes"`
	RecentSessions         []activitySessionSummary `json:"recentSessions"`
	CurrentSessionID       string                   `json:"currentSessionId"`
	CurrentApplication     string                   `json:"currentApplication"`
	Error                  string                   `json:"error"`
}

type activityPermissions struct {
	Platform            string `json:"platform"`
	ScreenRecording     string `json:"screenRecording"`
	Accessibility       bool   `json:"accessibility"`
	OpenSettingsCapable bool   `json:"openSettingsCapable"`
}

type activityApplication struct {
	BundleID string `json:"bundleId"`
	Name     string `json:"name"`
	Path     string `json:"path"`
}

type activitySearchResult struct {
	ID           string `json:"id"`
	SessionID    string `json:"sessionId"`
	OccurredAt   string `json:"occurredAt"`
	Source       string `json:"source"`
	EventType    string `json:"eventType"`
	Application  string `json:"application"`
	WindowTitle  string `json:"windowTitle"`
	Summary      string `json:"summary"`
	OCRText      string `json:"ocrText"`
	URL          string `json:"url"`
	FallbackText string `json:"fallbackReason"`
}

type activityReport struct {
	Date         string `json:"date"`
	Markdown     string `json:"markdown"`
	SessionCount int    `json:"sessionCount"`
	Message      string `json:"message"`
}

type activityPage struct {
	*Center
	draft        *draft
	runtime      *remote[activityRuntime]
	permissions  *remote[activityPermissions]
	applications *remote[[]activityApplication]
	work         *task
	clear        *task
	picker       *ui.Signal[bool]
	appQuery     *ui.Signal[string]
	query        *ui.Signal[string]
	results      *ui.Signal[[]activitySearchResult]
	report       *ui.Signal[string]
}

func (c *Center) activityPage() {
	a := &activityPage{
		Center: c, draft: c.draft,
		runtime:      newRemote[activityRuntime](c, "activitySnapshot", func() []any { return []any{false} }),
		permissions:  newRemote[activityPermissions](c, "activityPermissions", nil),
		applications: newRemote[[]activityApplication](c, "activityApplications", nil),
		work:         c.task(), clear: c.task(),
		picker: ui.NewSignal(false), appQuery: ui.NewSignal(""), query: ui.NewSignal(""),
		results: ui.NewSignalFunc[[]activitySearchResult](nil, nil), report: ui.NewSignal(""),
	}
	ui.Current().After(0, func() {
		a.runtime.load()
		a.permissions.load()
		a.applications.load()
	})
	poll(fixed(5*time.Second), func(done func()) {
		a.runtime.load()
		done()
	})
	ui.Watch(c.activityVersion.Get, func(_, _ int) { a.runtime.load() })
	a.view()
}

func (a *activityPage) update(patch doc, after func()) {
	if !a.work.start("update") {
		return
	}
	a.draft.updateActivity(patch, func(err error) {
		a.work.finish(err)
		if err == nil {
			a.runtime.load()
			if after != nil {
				after()
			}
		}
	})
}

func activityStringList(value doc, key string) []string {
	var out []string
	for _, item := range list(value, key) {
		if text, ok := item.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

func formatActivityBytes(size int64) string {
	switch {
	case size < 1024:
		return fmt.Sprintf("%d B", size)
	case size < 1024*1024:
		return fmt.Sprintf("%.1f KB", float64(size)/1024)
	case size < 1024*1024*1024:
		return fmt.Sprintf("%.1f MB", float64(size)/(1024*1024))
	default:
		return fmt.Sprintf("%.1f GB", float64(size)/(1024*1024*1024))
	}
}

func activityStateLabel(activity doc, runtime activityRuntime) (string, string) {
	if !yes(activity, "enabled") {
		return "已暂停", ""
	}
	switch runtime.State {
	case "running":
		if runtime.ScreenLocked {
			return "运行中 · 已锁屏", "ok"
		}
		return "正在记录", "ok"
	case "permission_required":
		return "需要系统权限", "warn"
	case "unavailable":
		return "采集组件未接入", "warn"
	case "error":
		return "采集出错", "error"
	case "paused", "stopped":
		return "已暂停", ""
	default:
		return runtime.State, ""
	}
}

func (a *activityPage) view() {
	ui.Column().Style(st.Width(st.Fill), st.Gap(kit.Scaled(24))).Children(func() {
		a.overview()
		a.permissionsSection()
		a.sensitiveApps()
		a.storage()
		a.ocrSection()
		a.captureSection()
		a.recentSessions()
		a.searchSection()
	})
}

func (a *activityPage) overview() {
	ui.Dynamic(func() {
		activity := a.draft.activity()
		runtime := a.runtime.get()
		label, tone := activityStateLabel(activity, runtime)
		sectionWith("Computer History", func() { pill(label, tone) }, func() {
			rows(func() {
				switchRow("启用 Computer History", "开启后定期截屏，使用本地 OCR 生成时间线。原始截图只保存在本机。", func() bool { return yes(a.draft.activity(), "enabled") }, func(on bool) {
					a.update(doc{"enabled": on}, nil)
				}, func() bool { return a.work.busy() })
			})
			ui.Show(func() bool { return runtime.Error != "" }, func() {
				ui.Text(runtime.Error).Role(ui.RoleAlert).Style(caption, st.TextColor(kit.Red), st.Padding(4, 2))
			})
			ui.Show(func() bool { return !runtime.CollectorAvailable && yes(activity, "enabled") }, func() {
				note("当前 MyGo 适配器尚未接入屏幕采集与输入监听，只保存采集设置；截屏和 OCR 仍需原版 Electron。")
			})
			form(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(24), st.Wrap(true)).Children(func() {
					stat := func(label string, value func() string) {
						ui.Column().Style(st.Gap(2), st.MinWidth(110)).Children(func() {
							ui.Text(label).Style(faint)
							ui.Text(value).Style(kit.Font(15), st.FontWeight(st.Semibold))
						})
					}
					stat("会话数", func() string { return fmt.Sprintf("%d", runtime.Sessions) })
					stat("截图存储", func() string { return formatActivityBytes(runtime.StorageBytes) })
					stat("当前会话", func() string {
						switch {
						case runtime.ScreenLocked:
							return "已锁屏"
						case runtime.CurrentSessionID != "":
							return "活跃"
						default:
							return "空闲"
						}
					})
					stat("前台应用", func() string {
						if runtime.CurrentApplication != "" {
							return runtime.CurrentApplication
						}
						return "—"
					})
				})
			})
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8)).Children(func() {
				note("超过存储上限时会自动清理旧截图。")
				button("清除全部数据", danger, func() {
					a.ask(question{title: "清除全部 Computer History 数据？", text: "会删除本机采集的会话、截图、OCR 与事件记录，此操作无法撤销。", action: "清除", yes: func() {
						a.clear.run("clear", func(next activityRuntime) {
							a.runtime.use(next)
							a.results.Set(nil)
							a.query.Set("")
							a.report.Set("")
						}, "activityClear")
					}})
				}).Disabled(func() bool { return a.clear.busy() || a.work.busy() || runtime.Sessions == 0 })
			})
			alert(func() string {
				if message := a.work.err.Get(); message != "" {
					return message
				}
				return a.clear.err.Get()
			})
		})
	})
}

func (a *activityPage) permissionsSection() {
	ui.Dynamic(func() {
		permissions := a.permissions.get()
		ready := a.permissions.ready.Get()
		sectionWith("macOS 权限", func() {
			iconButton("refresh", "刷新权限状态", quiet, func() { a.permissions.load() }).Disabled(a.permissions.loading.Get)
		}, func() {
			ui.Show(func() bool { return !ready && a.permissions.err.Get() == "" }, func() { note("正在检查系统权限…") })
			failure(a.permissions.err.Get, a.permissions.load)
			ui.Show(func() bool { return ready }, func() {
				rows(func() {
					row("屏幕录制", "用于截屏和识别画面中的文字。", func() {
						status := "需授权"
						tone := "warn"
						if permissions.ScreenRecording == "granted" {
							status, tone = "已授权", "ok"
						} else if permissions.ScreenRecording == "unknown" {
							status, tone = "状态未知", ""
						}
						ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
							pill(status, tone)
							ui.Show(func() bool { return permissions.ScreenRecording != "granted" }, func() {
								button("申请并打开设置", secondary, func() { a.requestPermission("screen-recording") }).Disabled(a.work.busy)
							})
						})
					})
					row("辅助功能", "用于统计按键和点击。", func() {
						status := "需授权"
						tone := "warn"
						if permissions.Accessibility {
							status, tone = "已授权", "ok"
						}
						ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
							pill(status, tone)
							ui.Show(func() bool { return !permissions.Accessibility }, func() {
								button("申请并打开设置", secondary, func() { a.requestPermission("accessibility") }).Disabled(a.work.busy)
							})
						})
					})
				})
			})
		})
	})
}

func (a *activityPage) requestPermission(pane string) {
	if !a.work.start("permission") {
		return
	}
	a.Client.Invoke(func(_ struct{}, err error) {
		if err != nil {
			a.work.finish(err)
			return
		}
		a.Client.Invoke(func(_ struct{}, err error) {
			a.work.finish(err)
			a.permissions.load()
			a.runtime.load()
		}, "openSystemSettings", pane)
	}, "activityRequestPermission", pane)
}

func (a *activityPage) sensitiveApps() {
	sectionAbout("不记录的应用", "这些应用在前台时，暂停记录其活动和截图。移除后恢复记录，不影响已有历史。", func() {
		ui.Dynamic(func() {
			apps := activityStringList(a.draft.activity(), "sensitiveApplications")
			catalog := a.applications.get()
			names := map[string]activityApplication{}
			for _, app := range catalog {
				names[app.BundleID] = app
			}
			if len(apps) == 0 {
				note("尚未排除任何应用。")
			} else {
				rows(func() {
					for _, bundle := range apps {
						bundle := bundle
						label := bundle
						detail := "未找到此应用，排除设置仍保留"
						if app, ok := names[bundle]; ok {
							label = app.Name
							detail = app.Path
							if detail == "" {
								detail = app.BundleID
							}
						}
						row(label, detail, func() {
							button("恢复记录 "+label, quiet, func() {
								next := slices.DeleteFunc(slices.Clone(apps), func(item string) bool { return item == bundle })
								a.update(doc{"sensitiveApplications": next}, nil)
							}).Disabled(func() bool { return a.work.busy() })
						})
					}
				})
			}
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
				button("添加应用", secondary, func() {
					a.appQuery.Set("")
					a.work.err.Set("")
					a.picker.Set(true)
				}).Disabled(func() bool { return a.work.busy() || len(apps) >= 256 })
				button("刷新列表", secondary, a.applications.load).Disabled(func() bool { return a.applications.loading.Get() || a.work.busy() })
			})
			ui.Show(func() bool { return len(apps) >= 256 }, func() {
				note("最多排除 256 个应用，请先移除已有条目。")
			})
			failure(a.applications.err.Get, a.applications.load)
			alert(func() string { return a.work.err.Get() })
		})
	})
	ui.DynamicOn(a.picker.Get, func(open bool) {
		if !open {
			return
		}
		a.appPicker()
	})
}

func (a *activityPage) appPicker() {
	closePicker := func() {
		if !a.work.busy() {
			a.picker.Set(false)
		}
	}
	a.layer(detail{label: "添加不记录的应用", width: 520, busy: a.work.busy, close: closePicker}, func() {
		detailHeader("添加不记录的应用", "", closePicker)
		detailBody(func() {
			input("搜索应用", "搜索应用名称", a.appQuery).Style(st.Width(st.Fill))
			ui.Dynamic(func() {
				catalog := a.applications.get()
				excluded := activityStringList(a.draft.activity(), "sensitiveApplications")
				query := strings.ToLower(strings.TrimSpace(a.appQuery.Get()))
				choices := make([]activityApplication, 0, len(catalog))
				for _, app := range catalog {
					if query == "" || strings.Contains(strings.ToLower(app.Name+"\n"+app.BundleID), query) {
						choices = append(choices, app)
					}
				}
				ui.Show(func() bool { return a.applications.loading.Get() }, func() { note("正在加载应用列表…") })
				failure(a.applications.err.Get, a.applications.load)
				alert(func() string { return a.work.err.Get() })
				if len(choices) == 0 && !a.applications.loading.Get() && a.applications.err.Get() == "" {
					if query != "" {
						note("没有匹配的应用。")
					} else {
						note("未找到可添加的应用，请刷新列表。")
					}
				}
				rows(func() {
					for _, app := range choices {
						app := app
						selected := slices.Contains(excluded, app.BundleID)
						detail := app.Path
						if detail == "" {
							detail = app.BundleID
						}
						row(app.Name, detail, func() {
							button(func() string {
								if selected {
									return "已添加"
								}
								return "添加"
							}, secondary, func() {
								if selected || len(excluded) >= 256 {
									return
								}
								next := append(slices.Clone(excluded), app.BundleID)
								a.update(doc{"sensitiveApplications": next}, func() { a.picker.Set(false) })
							}).Label("不记录 " + app.Name + "（" + app.BundleID + "）").Disabled(func() bool {
								return a.work.busy() || selected || len(excluded) >= 256
							})
						})
					}
				})
			})
		})
		detailFooter(func() {
			button("关闭", quiet, closePicker).Disabled(a.work.busy)
		})
	})
}

func (a *activityPage) numberField(label, key string, low, high, step float64, disabled func() bool) *ui.TextInputElement {
	pending := ui.NewSignal(0.0)
	dirty := ui.NewSignal(false)
	field, _ := numberText(label, "", func() (float64, bool) {
		return num(a.draft.activity(), key), true
	}, func(value float64, ok bool) {
		if ok {
			pending.Set(value)
			dirty.Set(true)
		} else {
			dirty.Set(false)
		}
	}, low, high, step)
	commit := func() {
		if !dirty.Peek() {
			return
		}
		dirty.Set(false)
		value := math.Trunc(min(max(pending.Peek(), low), high))
		if value == num(a.draft.activity(), key) {
			return
		}
		a.update(doc{key: value}, nil)
	}
	field.OnSubmit(commit)
	field.OnFocus(func(in bool) {
		if !in {
			commit()
		}
	}).Style(fieldBase, st.Width(140))
	if disabled != nil {
		field.Disabled(disabled)
	}
	return field
}

func (a *activityPage) storage() {
	disabled := func() bool { return a.work.busy() || !yes(a.draft.activity(), "enabled") }
	section("存储配额", func() {
		rows(func() {
			row("最大存储（MB）", "只限制截图 JPEG；10240 = 10 GB。事件和脱敏摘要不受容量上限影响。", func() {
				a.numberField("最大存储（MB）", "maxStorageMb", 100, 200000, 100, disabled)
			})
			row("输出目录", "全局目录，不写入当前项目。", func() {
				ui.Text(func() string { return str(a.draft.activity(), "outputDirectory") }).Selectable().Style(fieldBase, st.Width(260), st.SingleLine(true), st.TextColor(kit.Secondary))
			})
		})
	})
}

func (a *activityPage) ocrSection() {
	disabled := func() bool { return a.work.busy() || !yes(a.draft.activity(), "enabled") }
	languages := ui.NewSignal("")
	ui.Watch(func() string {
		return strings.Join(activityStringList(a.draft.activity(), "ocrLanguages"), ", ")
	}, func(next, _ string) { languages.Set(next) })
	commitLanguages := func() {
		var parsed []string
		for _, part := range strings.Split(languages.Peek(), ",") {
			value := strings.TrimSpace(part)
			if len(value) >= 2 && len(value) <= 32 {
				parsed = append(parsed, value)
			}
		}
		if len(parsed) == 0 {
			languages.Set(strings.Join(activityStringList(a.draft.activity(), "ocrLanguages"), ", "))
			return
		}
		if slices.Equal(parsed, activityStringList(a.draft.activity(), "ocrLanguages")) {
			return
		}
		a.update(doc{"ocrLanguages": parsed}, nil)
	}
	section("OCR 与输入", func() {
		rows(func() {
			switchRow("本地截图文字识别（OCR）", "", func() bool { return yes(a.draft.activity(), "ocrEnabled") }, func(on bool) {
				a.update(doc{"ocrEnabled": on}, nil)
			}, func() bool { return a.work.busy() || !yes(a.draft.activity(), "enabled") })
			switchRow("全局键盘与鼠标监听", "记录点击和键盘活动类型，不记录键值。", func() bool { return yes(a.draft.activity(), "inputMonitoringEnabled") }, func(on bool) {
				a.update(doc{"inputMonitoringEnabled": on}, nil)
			}, func() bool { return a.work.busy() || !yes(a.draft.activity(), "enabled") })
			row("OCR 语言", "Vision 代码，逗号分隔，例如 en-US, zh-Hans。", func() {
				field := input("OCR 语言", "en-US, zh-Hans", languages)
				field.OnSubmit(commitLanguages).OnFocus(func(in bool) {
					if !in {
						commitLanguages()
					}
				}).Disabled(func() bool { return a.work.busy() || !yes(a.draft.activity(), "enabled") })
				field.Style(st.Width(260))
			})
			row("每 N 张快照 OCR 一次", "", func() {
				a.numberField("每 N 张快照 OCR 一次", "ocrEveryNFrames", 1, 20, 1, disabled)
			})
		})
	})
}

func (a *activityPage) captureSection() {
	disabled := func() bool { return a.work.busy() || !yes(a.draft.activity(), "enabled") }
	section("采集参数", func() {
		rows(func() {
			row("截屏防抖（毫秒）", "范围：3000–30000", func() { a.numberField("截屏防抖（毫秒）", "captureDebounceMs", 3000, 30000, 100, disabled) })
			row("心跳间隔（毫秒）", "画面不变时仍按此间隔保留时间锚点", func() { a.numberField("心跳间隔（毫秒）", "heartbeatMs", 60000, 300000, 1000, disabled) })
			row("空闲超时（毫秒）", "无事件达到该时长后关闭当前会话", func() { a.numberField("空闲超时（毫秒）", "idleTimeoutMs", 10000, 600000, 5000, disabled) })
			row("输入暂停（毫秒）", "无输入 N 毫秒后检查是否需要截图", func() { a.numberField("输入暂停（毫秒）", "inputPauseMs", 800, 5000, 100, disabled) })
			row("画面轮询（毫秒）", "定期检查画面并触发截图；0 表示关闭。", func() { a.numberField("画面轮询（毫秒）", "visualPollMs", 0, 30000, 500, disabled) })
			row("浏览器轮询（毫秒）", "0 表示关闭。", func() {
				a.numberField("浏览器轮询（毫秒）", "browserPollIntervalMs", 0, 30000, 1000, disabled)
			})
			row("JPEG 质量", "30–95，越低文件越小", func() { a.numberField("JPEG 质量", "jpegQuality", 30, 95, 5, disabled) })
			row("直方图变化阈值", "", func() { a.numberField("直方图变化阈值", "histogramChangeThreshold", 0, 1, 0.01, disabled) })
			row("像素差异阈值", "", func() { a.numberField("像素差异阈值", "pixelDiffThreshold", 0, 1, 0.01, disabled) })
			row("像素容差", "", func() { a.numberField("像素容差", "pixelTolerance", 0, 255, 1, disabled) })
		})
	})
}

func (a *activityPage) recentSessions() {
	ui.Dynamic(func() {
		activity := a.draft.activity()
		runtime := a.runtime.get()
		if !yes(activity, "enabled") || len(runtime.RecentSessions) == 0 {
			return
		}
		sectionWith("最近会话", func() {
			iconButton("refresh", "刷新最近会话", quiet, a.runtime.load).Disabled(a.runtime.loading.Get)
		}, func() {
			rows(func() {
				for i, session := range runtime.RecentSessions {
					if i >= 8 {
						break
					}
					session := session
					title := session.AnalysisTitle
					if title == "" {
						title = strings.Join(session.Applications, ", ")
					}
					if title == "" {
						title = "会话"
					}
					meta := formatActivityRelative(session.StartedAt)
					if session.EndedAt != "" {
						meta += " · " + formatActivityDuration(session.StartedAt, session.EndedAt)
					} else {
						meta += " · 活跃"
					}
					meta += fmt.Sprintf(" · %d 张快照 · %d 个事件", session.SnapshotCount, session.EventCount)
					ui.Column().Style(st.Width(st.Fill), st.Padding(10, 20), st.Gap(4)).Children(func() {
						ui.Text(title).Style(kit.Font(13), st.FontWeight(st.Medium), st.SingleLine(true))
						ui.Text(meta).Style(caption)
						if session.AnalysisDescription != "" {
							ui.Text(session.AnalysisDescription).Style(caption)
						}
					})
				}
			})
		})
	})
}

func formatActivityRelative(value string) string {
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		parsed, err = time.Parse(time.RFC3339Nano, value)
	}
	if err != nil {
		return value
	}
	minutes := int(time.Since(parsed).Minutes() + 0.5)
	switch {
	case minutes < 1:
		return "刚刚"
	case minutes < 60:
		return fmt.Sprintf("%d 分钟前", minutes)
	case minutes < 60*24:
		return fmt.Sprintf("%d 小时前", minutes/60)
	default:
		return fmt.Sprintf("%d 天前", minutes/(60*24))
	}
}

func formatActivityDuration(start, end string) string {
	started, err1 := time.Parse(time.RFC3339, start)
	ended, err2 := time.Parse(time.RFC3339, end)
	if err1 != nil || err2 != nil {
		started, err1 = time.Parse(time.RFC3339Nano, start)
		ended, err2 = time.Parse(time.RFC3339Nano, end)
	}
	if err1 != nil || err2 != nil {
		return ""
	}
	minutes := int(ended.Sub(started).Minutes() + 0.5)
	if minutes < 60 {
		return fmt.Sprintf("%d 分钟", minutes)
	}
	return fmt.Sprintf("%d 小时 %d 分钟", minutes/60, minutes%60)
}

func (a *activityPage) searchSection() {
	search := func() {
		query := strings.TrimSpace(a.query.Peek())
		if query == "" || a.clear.busy() || !a.work.start("search") {
			return
		}
		a.Client.Invoke(func(results []activitySearchResult, err error) {
			a.work.finish(err)
			if err == nil {
				a.results.Set(results)
			}
		}, "activitySearch", query, 50)
	}
	loadReport := func() {
		if a.clear.busy() || !a.work.start("report") {
			return
		}
		a.Client.Invoke(func(result activityReport, err error) {
			a.work.finish(err)
			if err == nil {
				text := result.Markdown
				if text == "" {
					text = result.Message
				}
				if text == "" {
					text = "今天还没有可汇总的活动记录。"
				}
				a.report.Set(text)
			}
		}, "activityReport", "today")
	}
	section("历史搜索与报告", func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			searchBox("搜索 Computer History", "搜索活动、窗口标题或 OCR 文本", a.query).Style(kit.Grow)
			button("搜索", secondary, search).Disabled(func() bool { return a.work.busy() || a.clear.busy() || strings.TrimSpace(a.query.Get()) == "" })
			button("生成今日报告", secondary, loadReport).Disabled(func() bool { return a.work.busy() || a.clear.busy() })
		})
		alert(func() string { return a.work.err.Get() })
		ui.Dynamic(func() {
			results := a.results.Get()
			if len(results) > 0 {
				rows(func() {
					for _, result := range results {
						result := result
						detail := result.Summary
						if detail == "" {
							detail = result.WindowTitle
						}
						if detail == "" {
							detail = result.URL
						}
						if detail == "" {
							detail = result.OCRText
						}
						meta := []string{}
						if result.Application != "" {
							meta = append(meta, result.Application)
						}
						if result.OccurredAt != "" {
							meta = append(meta, formatImportTime(result.OccurredAt))
						}
						row(detail, strings.Join(meta, " · "), func() {})
					}
				})
			}
		})
		ui.Dynamic(func() {
			text := a.report.Get()
			if text == "" {
				return
			}
			ui.Column().Style(card, pad(12, 20), st.Gap(8)).Children(func() {
				ui.Text("今日报告").Style(heading)
				ui.Text(text).Selectable().PreserveSpaces().Style(caption, st.LineHeight(1.6))
			})
		})
	})
}
