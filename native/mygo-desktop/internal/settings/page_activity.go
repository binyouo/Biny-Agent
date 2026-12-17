package settings

import (
	"fmt"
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
	draft       *draft
	runtime     *remote[activityRuntime]
	permissions *remote[activityPermissions]
	work        *task
	clear       *task
	newApp      *ui.Signal[string]
	query       *ui.Signal[string]
	results     *ui.Signal[[]activitySearchResult]
	report      *ui.Signal[string]
}

func (c *Center) activityPage() {
	a := &activityPage{
		Center: c, draft: c.draft,
		runtime:     newRemote[activityRuntime](c, "activitySnapshot", func() []any { return []any{true} }),
		permissions: newRemote[activityPermissions](c, "activityPermissions", nil),
		work:        c.task(), clear: c.task(),
		newApp: ui.NewSignal(""), query: ui.NewSignal(""),
		results: ui.NewSignalFunc[[]activitySearchResult](nil, nil), report: ui.NewSignal(""),
	}
	ui.Current().After(0, func() {
		a.runtime.load()
		a.permissions.load()
	})
	poll(fixed(2*time.Second), func(done func()) {
		a.runtime.load()
		done()
	})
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
						a.clear.run("clear", func(next activityRuntime) { a.runtime.use(next) }, "activityClear")
					}})
				}).Disabled(func() bool { return a.clear.busy() })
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
							status, tone = "检查中", ""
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
	sectionAbout("不记录的应用", "这些应用的截图与窗口文本不会被采集。", func() {
		ui.Dynamic(func() {
			apps := activityStringList(a.draft.activity(), "sensitiveApplications")
			if len(apps) == 0 {
				note("尚未排除任何应用。")
			} else {
				rows(func() {
					for _, bundle := range apps {
						bundle := bundle
						row(bundle, "", func() {
							button("移除", quiet, func() {
								next := slices.DeleteFunc(slices.Clone(apps), func(item string) bool { return item == bundle })
								a.update(doc{"sensitiveApplications": next}, nil)
							}).Disabled(func() bool { return a.work.busy() })
						})
					}
				})
			}
		})
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			input("添加排除的应用", "应用 Bundle ID，例如 com.example.app", a.newApp).Style(kit.Grow)
			button("添加应用", secondary, func() {
				value := strings.TrimSpace(a.newApp.Peek())
				if value == "" {
					return
				}
				apps := activityStringList(a.draft.activity(), "sensitiveApplications")
				if slices.Contains(apps, value) {
					a.newApp.Set("")
					return
				}
				apps = append(apps, value)
				a.update(doc{"sensitiveApplications": apps}, func() { a.newApp.Set("") })
			}).Disabled(func() bool { return a.work.busy() || strings.TrimSpace(a.newApp.Get()) == "" })
		})
	})
}

func (a *activityPage) numberField(label, key string, low, high, step float64) *ui.TextInputElement {
	pending := ui.NewSignal(0.0)
	field, _ := numberText(label, "", func() (float64, bool) {
		return num(a.draft.activity(), key), true
	}, func(value float64, ok bool) {
		if ok {
			pending.Set(value)
		}
	}, low, high, step)
	commit := func() {
		value := pending.Peek()
		if value == 0 || value == num(a.draft.activity(), key) {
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
	return field
}

func (a *activityPage) storage() {
	section("存储配额", func() {
		rows(func() {
			row("最大存储（MB）", "只限制截图 JPEG；10240 = 10 GB。事件和脱敏摘要不受容量上限影响。", func() {
				a.numberField("最大存储（MB）", "maxStorageMb", 100, 200000, 100)
			})
			row("输出目录", "全局目录，不写入当前项目。", func() {
				ui.Text(func() string { return str(a.draft.activity(), "outputDirectory") }).Selectable().Style(fieldBase, st.Width(260), st.SingleLine(true), st.TextColor(kit.Secondary))
			})
		})
	})
}

func (a *activityPage) ocrSection() {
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
				a.numberField("每 N 张快照 OCR 一次", "ocrEveryNFrames", 1, 20, 1)
			})
		})
	})
}

func (a *activityPage) captureSection() {
	section("采集参数", func() {
		rows(func() {
			row("截屏防抖（毫秒）", "", func() { a.numberField("截屏防抖（毫秒）", "captureDebounceMs", 0, 30000, 100) })
			row("心跳间隔（毫秒）", "", func() { a.numberField("心跳间隔（毫秒）", "heartbeatMs", 0, 300000, 1000) })
			row("空闲超时（毫秒）", "", func() { a.numberField("空闲超时（毫秒）", "idleTimeoutMs", 0, 600000, 1000) })
			row("输入暂停（毫秒）", "", func() { a.numberField("输入暂停（毫秒）", "inputPauseMs", 0, 5000, 100) })
			row("画面轮询（毫秒）", "0 表示关闭。", func() { a.numberField("画面轮询（毫秒）", "visualPollMs", 0, 30000, 1000) })
			row("浏览器轮询（毫秒）", "0 表示关闭。", func() { a.numberField("浏览器轮询（毫秒）", "browserPollIntervalMs", 0, 600000, 1000) })
			row("JPEG 质量", "", func() { a.numberField("JPEG 质量", "jpegQuality", 30, 95, 5) })
			row("直方图变化阈值", "", func() { a.numberField("直方图变化阈值", "histogramChangeThreshold", 0, 1, 0.01) })
			row("像素差异阈值", "", func() { a.numberField("像素差异阈值", "pixelDiffThreshold", 0, 1, 0.01) })
			row("像素容差", "", func() { a.numberField("像素容差", "pixelTolerance", 0, 255, 1) })
		})
	})
}

func (a *activityPage) searchSection() {
	search := func() {
		query := strings.TrimSpace(a.query.Peek())
		if query == "" || !a.work.start("search") {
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
		if !a.work.start("report") {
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
			button("搜索", secondary, search).Disabled(func() bool { return a.work.busy() || strings.TrimSpace(a.query.Get()) == "" })
			button("生成今日报告", secondary, loadReport).Disabled(a.work.busy)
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
