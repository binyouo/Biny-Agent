package settings

import (
	"fmt"
	"math"
	"path/filepath"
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
	AnalysisStatus      string   `json:"analysisStatus"`
	AnalysisError       string   `json:"analysisError"`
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
	Analysis               struct {
		Failed int `json:"failed"`
	} `json:"analysis"`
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
	SnapshotID   string `json:"snapshotId"`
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

// ActivityReport 是活动报告的生成结果。
type ActivityReport struct {
	Date         string `json:"date"`
	Markdown     string `json:"markdown"`
	SessionCount int    `json:"sessionCount"`
	Message      string `json:"message"`
	Blocked      bool   `json:"blocked"`
	PendingModel int    `json:"pendingModel"`
}

// Text 是展示用的报告正文。报告不完整时在末尾说明原因，避免把部分内容当成全天记录。
func (r ActivityReport) Text() string {
	text := r.Markdown
	if text == "" {
		text = r.Message
	} else if r.Blocked && r.Message != "" {
		text += "\n\n" + r.Message
	}
	if text == "" {
		text = "今天还没有可汇总的活动记录。"
	}
	if r.PendingModel > 0 {
		text += fmt.Sprintf("\n\n还有 %d 个已结束会话尚未分析，报告只覆盖已分析的部分。", r.PendingModel)
	}
	return text
}

type activityPage struct {
	*Center
	draft        *draft
	runtime      *remote[activityRuntime]
	permissions  *remote[activityPermissions]
	applications *remote[[]activityApplication]
	work         *task
	clear        *task
	analysis     *task
	picker       *ui.Signal[bool]
	appQuery     *ui.Signal[string]
	query        *ui.Signal[string]
	results      *remote[[]activitySearchResult]
	reading      *ui.Signal[activityReading]
	report       *ui.Signal[string]
}

func (c *Center) activityPage() {
	a := &activityPage{
		Center: c, draft: c.draft,
		runtime:      newRemote[activityRuntime](c, "activitySnapshot", func() []any { return []any{false} }),
		permissions:  newRemote[activityPermissions](c, "activityPermissions", nil),
		applications: newRemote[[]activityApplication](c, "activityApplications", nil),
		work:         c.task(), clear: c.task(), analysis: c.task(),
		picker: ui.NewSignal(false), appQuery: ui.NewSignal(""), query: ui.NewSignal(""),
		report: ui.NewSignal(""), reading: ui.NewSignal(activityReading{}),
	}
	a.results = newRemote[[]activitySearchResult](c, "activitySearch", func() []any { return []any{strings.TrimSpace(a.query.Peek()), 50} })
	ui.Watch(a.query.Get, func(string, string) { a.results.reset() })
	ui.Current().After(0, func() {
		a.runtime.load()
		a.permissions.load()
		a.applications.load()
	})
	poll(fixed(5*time.Second), func(done func()) {
		if !a.runtime.loading.Peek() {
			a.runtime.load()
		}
		// 用户在系统设置里授权后，回到这里就能看到结果，不用手动刷新。
		c.Client.Invoke(func(next activityPermissions, err error) {
			if err == nil {
				a.permissions.use(next)
			}
			done()
		}, "activityPermissions")
	})
	// 推送已包含完整快照，直接替换并使较早发出的轮询失效。
	ui.OnCleanup(c.Client.On("activityEvent", a.runtime.use))
	a.view()
}

// update 保存依赖当前内容的改动，完成前不接受下一次操作。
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

// change 保存一项独立的设置。上一项还在保存时排在它后面，填完数字接着点开关也不会丢。
func (a *activityPage) change(key string, value any) {
	a.work.err.Set("")
	a.draft.updateActivity(doc{key: value}, func(err error) {
		if err != nil {
			a.work.fail(err)
			return
		}
		a.runtime.load()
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

const activityRecording = "正在记录"

// recordingPill 是正在截屏时的红色标签，圆点缓慢闪动。
func recordingPill() {
	pulse := ui.Keyframes([]ui.Keyframe{{Value: 1}, {At: time.Second, Value: 0.4, Ease: ui.EaseInOut}, {At: 2 * time.Second, Value: 1, Ease: ui.EaseInOut}}, ui.KeyframeOptions{Repeat: ui.RepeatForever})
	ui.Row().Style(st.NoShrink(true), st.Height(18), st.Align(st.Center), st.Gap(4), st.Padding(0, 7), st.Radius(999), st.Background(kit.RedBg)).Children(func() {
		ui.Box().Style(st.Size(5), st.Radius(999), st.Background(kit.Red), ui.LiveOpacity(pulse))
		ui.Text(activityRecording).Style(kit.Font(10), st.FontWeight(st.Semibold), st.NoWrap(true), st.TextColor(kit.Red))
	})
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
		if !runtime.ScreenRecordingGranted {
			return "仅记录活动事件", "warn"
		}
		return activityRecording, "ok"
	case "permission_required":
		return "需要系统权限", "warn"
	case "unavailable":
		return "采集不可用", "warn"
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
		a.recentSessions()
		a.permissionsSection()
		a.capture()
		a.recognition()
		a.sensitiveApps()
		a.storage()
		a.searchSection()
		a.dangerZone()
		ui.Show(func() bool { return yes(a.draft.activity(), "enabled") && a.runtime.get().State == "running" }, func() {
			note("运行中 · 多数设置立即生效，会话和空闲计时的改动从下个会话开始生效。")
		})
	})
	ui.DynamicOn(a.reading.Get, a.readingDialog)
}

func (a *activityPage) overview() {
	enabled := func() bool { return yes(a.draft.activity(), "enabled") }
	statePill := func() [2]string {
		label, tone := activityStateLabel(a.draft.activity(), a.runtime.get())
		return [2]string{label, tone}
	}
	ui.Column().Style(st.Width(st.Fill), st.Gap(px(8))).Children(func() {
		rows(func() {
			spot("启用 Computer History", line(func() {
				ui.Column().Style(kit.Grow, st.Gap(px(3))).Children(func() {
					ui.Row().Style(st.Align(st.Center), st.Gap(px(8)), st.Wrap(true)).Children(func() {
						ui.Text("启用 Computer History").Style(heading)
						ui.DynamicOn(statePill, func(p [2]string) {
							if p[0] == activityRecording {
								recordingPill()
							} else if p[0] != "" {
								pill(p[0], p[1])
							}
						})
					})
					note("定期截屏并在本机识别文字，让 Biny 能回答“我刚才在做什么”。")
				})
				toggle("启用 Computer History", enabled, func(on bool) {
					a.update(doc{"enabled": on}, nil)
				}, a.work.busy)
			}))
			ui.Show(a.missingScreen, func() {
				line(func() {
					ui.Column().Style(kit.Grow).Children(func() { note("没有屏幕录制权限，现在只记录活动事件，不截图。") })
					button("授权", primary, func() { a.requestPermission(screenRecording) }).Label("现在授权屏幕录制")
				})
			})
			ui.Show(a.runtime.ready.Get, func() {
				activityStats(a.runtime.get)
			})
		})
		failure(a.runtime.err.Get, a.runtime.load)
		ui.Show(func() bool { return a.runtime.get().Error != "" }, func() {
			ui.Text(func() string { return a.runtime.get().Error }).Role(ui.RoleAlert).Style(caption, st.TextColor(kit.Red), st.Padding(4, 2))
		})
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(px(16)), st.Padding(4, 20)).Children(func() {
			ui.Column().Style(kit.Grow, st.Gap(px(6))).Children(func() {
				limit := func() int64 { return int64(num(a.draft.activity(), "maxStorageMb")) * 1024 * 1024 }
				ui.Show(func() bool { return a.runtime.ready.Get() && limit() > 0 }, func() {
					used := func() float64 {
						l := limit()
						if l <= 0 {
							return 0
						}
						return math.Min(100, 100*float64(a.runtime.get().StorageBytes)/float64(l))
					}
					note(func() string {
						return fmt.Sprintf("已用 %s / %s（%.0f%%） · 超过上限时自动清理旧截图", formatActivityBytes(a.runtime.get().StorageBytes), formatActivityBytes(limit()), used())
					})
					ui.Box().Style(st.Width(st.Fill), st.Height(4), st.Radius(999), st.Background(kit.BorderSubtle)).Children(func() {
						ui.Box().Style(st.Width(func() st.Length { return st.Percent(float32(used())) }), st.Height(st.Fill), st.Radius(999), st.Background(kit.Accent))
					})
				})
			})
		})
		alert(a.work.err.Get)
		ui.Column().Style(st.Width(st.Fill), st.Padding(0, 20)).Children(func() {
			note("截图不会离开本机；每段会话的文字、窗口标题和网址会发给工具模型，总结后写入记忆。")
		})
	})
}

func (a *activityPage) dangerZone() {
	desktopSection("trash", "危险区", nil, func() {
		rows(func() {
			row("清除全部 Computer History 数据", "删除会话、事件、截图、识别文字和分析。此操作无法撤销。", func() {
				button("清除全部数据", danger, func() {
					a.ask(question{title: "清除全部 Computer History 数据？", text: fmt.Sprintf("将删除全部 %d 个会话，以及它们的事件、截图、识别文字和分析。记录设置不变。此操作无法撤销。", a.runtime.get().Sessions), action: "清除", yes: func() {
						a.clear.run("clear", func(next activityRuntime) {
							a.runtime.use(next)
							a.results.reset()
							a.query.Set("")
							a.report.Set("")
							a.reading.Set(activityReading{})
						}, "activityClear")
					}})
				}).Disabled(func() bool { return a.clear.busy() || a.work.busy() || a.runtime.get().Sessions == 0 })
			})
		})
		alert(a.clear.err.Get)
	})
}

func activityStats(get func() activityRuntime) {
	stat := func(icon, label string, value func() string) {
		ui.Column().Style(kit.Grow, st.Gap(px(3))).Children(func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(px(5)), st.TextColor(kit.Tertiary)).Children(func() {
				kit.Icon(icon, 12)
				ui.Text(label).Style(faint)
			})
			ui.Text(value).Style(st.Width(st.Fill), st.SingleLine(true), kit.Font(15), st.FontWeight(st.Semibold))
		})
	}
	// 窄窗口或大字号时按两列换行，同一行各列等宽。
	pair := func(content func()) {
		ui.Row().Style(kit.Grow, st.Basis(px(200)), st.Gap(px(10))).Children(content)
	}
	line(func() {
		pair(func() {
			stat("clock", "会话数", func() string { return fmt.Sprint(get().Sessions) })
			stat("database", "截图存储", func() string { return formatActivityBytes(get().StorageBytes) })
		})
		pair(func() {
			stat("zap", "当前会话", func() string {
				runtime := get()
				if runtime.ScreenLocked {
					return "已锁屏"
				}
				if runtime.CurrentSessionID != "" {
					return "活跃"
				}
				return "空闲"
			})
			stat("display", "前台应用", func() string {
				if app := get().CurrentApplication; app != "" {
					return app
				}
				return "—"
			})
		})
	}).Style(st.Gap(px(10)), st.Wrap(true))
}

func (a *activityPage) permissionsSection() {
	if !kit.Mac {
		return
	}
	ready := func() bool { return a.permissions.ready.Get() && a.permissions.err.Get() == "" }
	desktopSection("shield-check", "macOS 权限", func() {
		refreshButton("刷新权限状态", a.permissions.load, a.permissions.loading.Get)
	}, func() {
		ui.Show(func() bool { return !ready() && a.permissions.err.Get() == "" }, func() { note("正在检查系统权限…") })
		failure(a.permissions.err.Get, a.permissions.load)
		ui.Show(func() bool { return ready() && a.permissions.get().OpenSettingsCapable }, func() {
			permission := func(title, detail, pane string, granted func() bool) {
				line(func() {
					ui.Column().Style(kit.Grow, st.Gap(px(3))).Children(func() {
						ui.Row().Style(st.Align(st.Center), st.Gap(px(8)), st.Wrap(true)).Children(func() {
							ui.Text(title).Style(heading)
							ui.DynamicOn(granted, func(ok bool) {
								if ok {
									pill("已授权", "ok")
								} else {
									pill("需授权", "warn")
								}
							})
						})
						note(detail)
					})
					ui.Show(func() bool { return !granted() }, func() {
						button("授权", secondary, func() { a.requestPermission(pane) }).Label("授权" + title)
					})
				})
			}
			rows(func() {
				permission("屏幕录制", "用于截屏和识别画面中的文字。", screenRecording, func() bool { return a.permissions.get().ScreenRecording == "granted" })
				permission("辅助功能", "用于统计按键和点击。", accessibility, func() bool { return a.permissions.get().Accessibility })
			})
			ui.Show(func() bool {
				return yes(a.draft.activity(), "enabled") && a.runtime.get().CollectorAvailable && a.permissions.get().ScreenRecording != "granted"
			}, func() { note("未授权屏幕录制，截图与 OCR 暂不可用。") })
			ui.Show(a.needsRelaunch, func() {
				note("屏幕录制已授权，但记录程序还没有生效。退出并重新打开 Biny 后恢复截图。")
			})
		})
	})
}

func (a *activityPage) requestPermission(pane string) {
	a.grant(pane, func() {
		a.permissions.load()
		a.runtime.load()
	})
}

// missingScreen 表示正在记录，但没有屏幕录制权限。
func (a *activityPage) missingScreen() bool {
	return kit.Mac && yes(a.draft.activity(), "enabled") && a.permissions.ready.Get() && a.permissions.get().OpenSettingsCapable && a.permissions.get().ScreenRecording != "granted"
}

// needsRelaunch 表示系统已经授权，正在运行的记录程序仍按没有权限处理。
func (a *activityPage) needsRelaunch() bool {
	runtime := a.runtime.get()
	return yes(a.draft.activity(), "enabled") && a.permissions.get().ScreenRecording == "granted" && runtime.State == "running" && !runtime.ScreenRecordingGranted
}

func (a *activityPage) sensitiveApps() {
	over := ui.NewSignal(false)
	desktopSection("shield-alert", "不记录的应用", nil, func() {
		note("这些应用在前台时，暂停记录其活动和截图。移除后恢复记录，不影响已有历史。Chrome、Edge 等浏览器的无痕窗口也不截图；Safari 的无痕浏览识别不了，需要时先暂停记录。可以从访达把应用拖到这里。")
		drop := ui.Column().Style(st.Width(st.Fill), st.Gap(px(8)), st.Radius(12), st.When(over.Get, st.Shadow(st.BoxShadow{Spread: 2, Color: kit.FieldFocusRing})))
		drop.OnFileDragOver(over.Set).OnFileDrop(func(files []string) { over.Set(false); a.excludeDropped(files) })
		drop.Children(func() {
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
								squareButton("close", "恢复记录 "+label, quiet, func() {
									next := slices.DeleteFunc(slices.Clone(apps), func(item string) bool { return item == bundle })
									a.update(doc{"sensitiveApplications": next}, nil)
								}).Disabled(func() bool { return a.work.busy() })
							})
						}
					})
				}
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(4)).Children(func() {
					iconButton("add", "添加应用", secondary, func() {
						a.appQuery.Set("")
						a.work.err.Set("")
						a.picker.Set(true)
					}).Disabled(func() bool { return a.work.busy() || len(apps) >= 256 })
					refreshButton("刷新应用列表", a.applications.load, func() bool { return a.applications.loading.Get() || a.work.busy() })
				})
				ui.Show(func() bool { return len(apps) >= 256 }, func() {
					note("最多排除 256 个应用，请先移除已有条目。")
				})
				failure(a.applications.err.Get, a.applications.load)
				alert(func() string { return a.work.err.Get() })
			})
		})
	})
	ui.DynamicOn(a.picker.Get, func(open bool) {
		if !open {
			return
		}
		a.appPicker()
	})
}

// excludeDropped 把拖进来的应用加入排除列表。应用标识从已读取的应用列表里按路径查找。
func (a *activityPage) excludeDropped(files []string) {
	next := activityStringList(ui.Untrack(a.draft.activity), "sensitiveApplications")
	before, missing := len(next), ""
	for _, file := range files {
		file = strings.TrimRight(file, "/")
		at := slices.IndexFunc(ui.Untrack(a.applications.get), func(app activityApplication) bool { return app.Path == file })
		if at < 0 {
			missing = filepath.Base(file)
		} else if id := ui.Untrack(a.applications.get)[at].BundleID; !slices.Contains(next, id) && len(next) < 256 {
			next = append(next, id)
		}
	}
	report := func() {
		if missing != "" {
			a.work.err.Set("没有识别出「" + missing + "」，请点「添加应用」从列表里选择。")
		}
	}
	if len(next) == before {
		report()
		return
	}
	a.update(doc{"sensitiveApplications": next}, report)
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

const (
	minStorageMB = 100
	maxStorageMB = 200_000
)

func (a *activityPage) numberField(label, key string, low, high, step float64, disabled func() bool) ui.Element {
	pending := ui.NewSignal(0.0)
	dirty := ui.NewSignal(false)
	box, field, _ := numberText(label, "", func() (float64, bool) {
		return num(a.draft.activity(), key), true
	}, func(value float64, ok bool) {
		if ok {
			pending.Set(value)
			dirty.Set(true)
		} else {
			dirty.Set(false)
		}
	}, low, high, step, true)
	commit := func() {
		if !dirty.Peek() {
			return
		}
		dirty.Set(false)
		value := math.Trunc(min(max(pending.Peek(), low), high))
		if value == num(a.draft.activity(), key) {
			return
		}
		a.change(key, value)
	}
	field.OnSubmit(commit)
	field.OnFocus(func(in bool) {
		if !in {
			commit()
		}
	})
	return box.Disabled(disabled).Style(st.Width(140))
}

func (a *activityPage) storage() {
	disabled := func() bool { return !yes(a.draft.activity(), "enabled") }
	desktopSection("database", "存储配额", nil, func() {
		rows(func() {
			row("最大存储（MB）", "只限制截图 JPEG；10240 = 10 GB。事件和脱敏摘要不受容量上限影响。", func() {
				a.numberField("最大存储（MB）", "maxStorageMb", minStorageMB, maxStorageMB, 100, disabled)
			})
			row("输出目录", "全局目录，不写入当前项目。", func() {
				ui.Text(func() string { return str(a.draft.activity(), "outputDirectory") }).Selectable().Style(fieldBase, st.Width(260), st.SingleLine(true), st.TextColor(kit.Secondary))
			})
		})
		note("截图会随时间自动降低分辨率和画质，节省空间。")
	})
}

func (a *activityPage) capture() {
	disabled := func() bool { return !yes(a.draft.activity(), "enabled") }
	interval := func() float64 { return num(a.draft.activity(), "browserPollIntervalMs") }
	// 关闭时原字段写入 0。当前项目内记住自定义间隔，首次开启沿用 activity 默认值。
	previous := keep(a.Center, "activityBrowserInterval", func() *float64 { return new(12_000.0) })
	desktopSection("zap", "采集", nil, func() {
		rows(func() {
			for _, f := range []struct {
				label, hint, key string
				low, high, step  float64
			}{
				{"截图防抖（毫秒）", "两次截图之间的最小间隔。", "captureDebounceMs", 3_000, 30_000, 500},
				{"心跳间隔（毫秒）", "画面不变时也按此间隔截图。", "heartbeatMs", 60_000, 300_000, 5_000},
				{"空闲阈值（毫秒）", "没有输入达到该时长后结束当前会话。", "idleTimeoutMs", 10_000, 600_000, 5_000},
				{"输入停顿（毫秒）", "停止按键多久后截图。", "inputPauseMs", 800, 5_000, 100},
				{"画面变化检查（毫秒）", "没有输入时检查画面变化，0 为关闭。", "visualPollMs", 0, 30_000, 1_000},
				{"JPEG 质量", "30–95，越低文件越小。", "jpegQuality", 30, 95, 5},
			} {
				row(f.label, f.hint, func() { a.numberField(f.label, f.key, f.low, f.high, f.step, disabled) })
			}
			switchRow("定期读取浏览器网址", "关闭后停止定期读取网址和窗口标题，截图中仍可能包含网页内容。", func() bool { return interval() > 0 }, func(on bool) {
				next := 0.0
				if on {
					next = *previous
				} else {
					*previous = interval()
				}
				a.change("browserPollIntervalMs", next)
			}, disabled)
		})
		note("使用电池时会减少截图；低电量模式、过热或 5 分钟没有操作时，暂停定时截图。")
	})
}

func (a *activityPage) recognition() {
	disabled := func() bool { return !yes(a.draft.activity(), "enabled") }
	desktopSection("file-text", "OCR 与输入", nil, func() {
		rows(func() {
			switchRow("本地截图文字识别（OCR）", "在本机识别截图里的文字，供搜索和分析使用。", func() bool { return yes(a.draft.activity(), "ocrEnabled") }, func(on bool) {
				a.change("ocrEnabled", on)
			}, disabled)
			switchRow("全局键盘与鼠标监听", "记录点击和键盘活动类型，不记录键值。需要辅助功能权限。", func() bool { return yes(a.draft.activity(), "inputMonitoringEnabled") }, func(on bool) {
				a.change("inputMonitoringEnabled", on)
			}, disabled)
			row("OCR 语言", "Vision 语言代码，用逗号分隔。", func() {
				text, commit := a.listText("ocrLanguages", ", ", ",", false)
				input("OCR 语言", "en-US, zh-Hans", text).OnSubmit(commit).OnFocus(func(in bool) {
					if !in {
						commit()
					}
				}).Disabled(disabled).Style(st.Width(260))
			})
			row("每 N 张截图识别一次", "1 为每张都识别。数值越大，占用越少。", func() {
				a.numberField("每 N 张截图识别一次", "ocrEveryNFrames", 1, 20, 1, disabled)
			})
			spot("脱敏规则", ui.Column()).Style(st.Width(st.Fill), pad(12, 20), st.Gap(px(8))).Children(func() {
				rule()
				ui.Row().Style(st.Width(st.Fill)).Children(func() {
					labels("脱敏规则", "每行一条正则表达式。匹配到的文字在保存前隐藏。密钥、令牌和银行卡号会自动隐藏。")
				})
				text, commit := a.listText("ocrRedactRules", "\n", "\n", true)
				textArea("脱敏规则", "1[3-9]\\d{9}\n\\d{17}[\\dXx]", text).OnFocus(func(in bool) {
					if !in {
						commit()
					}
				}).Disabled(disabled).Style(st.Font(kit.MonoFont), st.MinHeight(px(72)))
			})
		})
		alert(a.work.err.Get)
	})
}

// listText 用一段文字编辑一组字符串，提交时才写出。empty 为假时，清空会恢复原来的内容。
func (a *activityPage) listText(key, join, split string, empty bool) (*ui.Signal[string], func()) {
	shown := func() string { return strings.Join(activityStringList(a.draft.activity(), key), join) }
	text := bind(shown)
	return text, func() {
		next := []string{}
		for _, item := range strings.Split(text.Peek(), split) {
			if item = strings.TrimSpace(item); item != "" {
				next = append(next, item)
			}
		}
		if len(next) == 0 && !empty {
			text.Set(ui.Untrack(shown))
			return
		}
		if strings.Join(next, join) != ui.Untrack(shown) {
			a.change(key, next)
		}
	}
}

func (a *activityPage) recentSessions() {
	ui.Dynamic(func() {
		runtime := a.runtime.get()
		if len(runtime.RecentSessions) == 0 {
			return
		}
		desktopSection("clock", "最近会话", func() {
			if runtime.Analysis.Failed > 0 {
				plainButton("", fmt.Sprintf("重试失败的（%d）", runtime.Analysis.Failed), quiet, func() {
					a.analysis.run("retry", a.runtime.use, "activityRetryFailed")
				}).Disabled(a.analysis.busy)
			}
			refreshButton("刷新最近会话", a.runtime.load, a.runtime.loading.Get)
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
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
							ui.Text(title).Style(kit.Font(13), st.FontWeight(st.Medium), st.SingleLine(true), kit.Grow)
							if session.ID != "" && session.EndedAt != "" {
								squareButton("refresh", "重新分析 "+title, quiet, func() {
									a.analysis.run(session.ID, a.runtime.use, "activityReanalyze", session.ID)
								}).Disabled(a.analysis.busy)
							}
							a.openSessionButton(activityReading{session: session.ID})
						})
						ui.Text(meta).Style(caption)
						ui.Show(func() bool { return a.analysis.doing(session.ID) }, func() { note("正在重新分析…") })
						if session.AnalysisStatus == "failed" {
							message := "分析失败"
							if session.AnalysisError != "" {
								message += "：" + session.AnalysisError
							}
							ui.Text(message).Style(caption, st.TextColor(kit.Red), st.MaxLines(2))
						} else if session.AnalysisDescription != "" {
							ui.Text(session.AnalysisDescription).Style(caption, st.MaxLines(2))
						}
					})
				}
			})
			alert(a.analysis.err.Get)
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
	loadReport := func() {
		if a.clear.busy() || !a.work.start("report") {
			return
		}
		a.Client.Invoke(func(result ActivityReport, err error) {
			a.work.finish(err)
			if err == nil {
				a.report.Set(result.Text())
			}
		}, "activityReport", "today")
	}
	blocked := func() bool { return a.results.loading.Get() || a.clear.busy() || blank(a.query.Get()) }
	desktopSection("text-search", "历史搜索与报告", nil, func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			input("搜索 Computer History", "搜索活动、窗口标题或 OCR 文本", a.query).OnSubmit(func() {
				if !ui.Untrack(blocked) {
					a.results.load()
				}
			}).Style(kit.Grow)
			button("搜索", secondary, a.results.load).Disabled(blocked)
			button("生成今日报告", secondary, loadReport).Disabled(func() bool { return a.work.busy() || a.clear.busy() })
			button("查看今日记忆", secondary, func() { a.reading.Set(activityReading{daily: true}) }).Disabled(a.clear.busy)
		})
		alert(func() string { return a.work.err.Get() })
		alert(a.results.err.Get)
		ui.Dynamic(func() {
			if a.results.loading.Get() {
				note("正在搜索…")
				return
			}
			if !a.results.ready.Get() || a.results.err.Get() != "" {
				return
			}
			results := a.results.get()
			if len(results) == 0 {
				note("没有匹配的活动记录。")
				return
			}
			rows(func() {
				for _, result := range results {
					row(result.title(), result.meta(), func() {
						a.openSessionButton(activityReading{session: result.SessionID, event: result.ID, snapshot: result.SnapshotID})
					})
				}
			})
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
