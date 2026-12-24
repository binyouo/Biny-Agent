package app

import (
	"fmt"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	logPageBytes  = 32 << 10
	logKeepRunes  = 64 << 10
	logPoll       = time.Second
	logPollMore   = 50 * time.Millisecond
	logStickiness = 24
)

func (p Process) active() bool { return p.State == "starting" || p.State == "running" }

func (p Process) title() string { return firstOf(strings.TrimSpace(p.Description), p.Command) }

func (p Process) status() string {
	switch p.State {
	case "starting":
		return "启动中"
	case "running":
		return "运行中"
	case "exited":
		return "已完成"
	case "stopped":
		return "已停止"
	}
	switch {
	case p.ExitCode != nil:
		return fmt.Sprintf("失败 (退出码 %d)", *p.ExitCode)
	case p.Signal != "":
		return "失败 (" + p.Signal + ")"
	}
	return "失败"
}

func (p Process) readiness() string {
	if p.Readiness == nil {
		return ""
	}
	return map[string]string{"ready": "已就绪", "pending": "等待就绪", "timed_out": "就绪超时", "failed": "就绪失败"}[p.Readiness.Status]
}

func (p Process) duration(now time.Time) string {
	if p.StartedAt.IsZero() {
		return ""
	}
	if p.ExitedAt != nil && !p.ExitedAt.IsZero() {
		now = *p.ExitedAt
	}
	seconds := max(0, int(now.Sub(p.StartedAt)/time.Second))
	minutes, hours := seconds/60, seconds/3600
	switch {
	case seconds < 60:
		return fmt.Sprintf("%ds", seconds)
	case minutes < 60 && seconds%60 > 0:
		return fmt.Sprintf("%dm %ds", minutes, seconds%60)
	case minutes < 60:
		return fmt.Sprintf("%dm", minutes)
	case minutes%60 > 0:
		return fmt.Sprintf("%dh %dm", hours, minutes%60)
	}
	return fmt.Sprintf("%dh", hours)
}

// sortProcesses 先列正在运行的，再按开始时间从新到旧。
func sortProcesses(processes []Process) []Process {
	sorted := slices.Clone(processes)
	slices.SortStableFunc(sorted, func(a, b Process) int {
		if a.active() != b.active() {
			if a.active() {
				return -1
			}
			return 1
		}
		return b.StartedAt.Compare(a.StartedAt)
	})
	return sorted
}

// backgroundSummary 是任务条上的一句话。
func backgroundSummary(processes []Process) (label string, running, failed int) {
	for _, p := range processes {
		if p.active() {
			running++
		} else if p.State == "failed" {
			failed++
		}
	}
	switch {
	case running > 0:
		return fmt.Sprintf("%d 个后台任务运行中", running), running, failed
	case failed > 0:
		return fmt.Sprintf("%d 个后台任务失败", failed), running, failed
	}
	return fmt.Sprintf("%d 个后台任务已结束", len(processes)), running, failed
}

type backgroundBar struct {
	*Composer
	open     *ui.Signal[bool]
	expanded *ui.Signal[string]
	stopping *ui.Set[string]
	errors   *ui.Signal[map[string]string]
	now      *ui.Signal[time.Time]
}

func newBackgroundBar(c *Composer) *backgroundBar {
	return &backgroundBar{
		Composer: c, open: ui.NewSignal(false), expanded: ui.NewSignal(""), stopping: ui.NewSet[string](),
		errors: ui.NewSignalFunc[map[string]string](nil, nil), now: ui.NewSignal(time.Now()),
	}
}

func (b *backgroundBar) processes() []Process { return sortProcesses(b.state().Processes) }

func (b *backgroundBar) running() bool {
	_, running, _ := backgroundSummary(b.processes())
	return running > 0
}

// signature 标识当前这批已结束的任务，收起后有新变化时重新出现。
func (b *backgroundBar) signature() string {
	var parts strings.Builder
	parts.WriteString(b.sessionID)
	for _, p := range b.processes() {
		fmt.Fprintf(&parts, "|%s:%s", p.ID, p.State)
		if p.ExitedAt != nil {
			parts.WriteString(p.ExitedAt.String())
		}
	}
	return parts.String()
}

func (b *backgroundBar) view() {
	s := b.s
	ui.Watch(b.running, func(now, _ bool) {
		if now {
			s.dismissedTasks.Set("")
		}
	})
	shown := func() bool {
		return len(b.processes()) > 0 && (b.open.Get() || b.running() || s.dismissedTasks.Get() != b.signature())
	}
	ui.Show(shown, func() {
		c := ui.Current()
		var tick func()
		cancel := func() {}
		tick = func() {
			b.now.Set(time.Now())
			cancel = c.After(time.Second, tick)
		}
		ui.Watch(func() bool { return b.open.Get() && b.running() }, func(now, _ bool) {
			cancel()
			if now {
				tick()
			}
		})
		label := func() string { label, _, _ := backgroundSummary(b.processes()); return label }
		failed := func() bool { _, running, failed := backgroundSummary(b.processes()); return running == 0 && failed > 0 }
		bar := ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.MinHeight(24), st.Margin(6, 0, 0, 0), st.Padding(0, 12))
		bar.Children(func() {
			ui.ButtonBase().Label(label).Expanded(b.open).HasPopup(ui.PopupDialog).FocusRing(false).OnClick(func() {
				next := !b.open.Peek()
				if processes := ui.Untrack(b.processes); next && len(processes) == 1 {
					b.expanded.Set(processes[0].ID)
				}
				b.open.Set(next)
			}).Style(
				st.Margin(0, 0, 0, -4), st.Padding(2, 4), st.Radius(8), st.TextColor(kit.Secondary), kit.Font(13), st.FontWeight(st.Medium), st.FixedLineHeight(18), kit.Tabular,
				st.Hover(st.TextColor(kit.Text)), st.When(failed, st.TextColor(kit.Red)), kit.FocusRing, kit.Colors(kit.Quick),
			).Children(func() {
				ui.Show(b.running, func() { kit.Shimmer(label) }, func() { ui.Text(label) })
			})
			ui.Show(func() bool { return !b.running() && !b.open.Get() }, func() {
				ui.ButtonBase().Label("收起后台任务提示").Tooltip("收起").FocusRing(false).OnClick(func() { s.dismissedTasks.Set(ui.Untrack(b.signature)) }).Style(roundIcon(20)).Children(func() { kit.Icon("close", 12) })
			})
		})
		kit.Popover(bar, b.open, "后台任务", 520, ui.Placement{Side: ui.SideTop}, func(panel ui.Element) {
			panel.Style(st.Padding(0), st.MaxHeight(440))
			b.panel()
		})
	})
}

// roundIcon 是只有图标的圆形按钮。
func roundIcon(size float32) st.Attr {
	return st.Of(st.Size(size), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(size/2), st.TextColor(kit.Tertiary), st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), kit.FocusRing, kit.Colors(kit.Quick))
}

func (b *backgroundBar) panel() {
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8), st.Padding(10, 12), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		ui.Row().Style(st.MinWidth(0), st.Align(st.Center), st.Gap(7), kit.Font(13)).Children(func() {
			kit.Icon("terminal", 14)
			ui.Text("后台任务").Style(st.FontWeight(st.Semibold))
			ui.Text(func() string {
				processes := b.processes()
				if _, running, _ := backgroundSummary(processes); running > 0 {
					return fmt.Sprintf("%d 运行中", running)
				}
				return fmt.Sprintf("共 %d 个", len(processes))
			}).Style(st.TextColor(kit.Tertiary), kit.Font(12), kit.Tabular)
		})
		ui.ButtonBase().Label("关闭后台任务列表").Tooltip("关闭").FocusRing(false).OnClick(func() { b.open.Set(false) }).Style(roundIcon(26)).Children(func() { kit.Icon("close", 14) })
	})
	ui.ScrollView().Style(st.Width(st.Fill), st.MinHeight(0), st.Padding(6), st.Gap(4)).Children(func() {
		ui.For(func() []string {
			var ids []string
			for _, p := range b.processes() {
				ids = append(ids, p.ID)
			}
			return ids
		}, func(id string) string { return id }, b.row)
	})
}

func (b *backgroundBar) stop(id string) {
	if b.stopping.PeekHas(id) {
		return
	}
	b.stopping.Add(id)
	b.setError(id, "")
	b.s.client.Invoke(func(_ any, err error) {
		b.stopping.Delete(id)
		if err != nil {
			b.setError(id, err.Error())
			b.s.fail(err)
		}
	}, "stopBackgroundProcess", b.projectID, b.sessionID, id)
}

func (b *backgroundBar) setError(id, text string) {
	next := map[string]string{id: text}
	for key, value := range b.errors.Peek() {
		if key != id {
			next[key] = value
		}
	}
	b.errors.Set(next)
}

func (b *backgroundBar) process(id string) Process {
	for _, p := range b.state().Processes {
		if p.ID == id {
			return p
		}
	}
	return Process{}
}

func (b *backgroundBar) row(id string) {
	process := func() Process { return b.process(id) }
	open := func() bool { return b.expanded.Get() == id }
	toggle := func() {
		if b.expanded.Peek() == id {
			b.expanded.Set("")
		} else {
			b.expanded.Set(id)
		}
	}
	active := func() bool { return process().active() }
	title := func() string { return process().title() }
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Radius(12), st.Overflow(st.Clip), st.BorderWidth(1), st.BorderColor(kit.Fade(kit.Border, 0.6)), st.Background(kit.Fade(kit.Soft, 0.55))).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(6, 8)).Children(func() {
			ui.ButtonBase().Label(title).Expanded(open).FocusRing(false).OnClick(toggle).Style(st.Direction(st.Horizontal), kit.Grow, st.Align(st.Start), st.Justify(st.Start), st.Gap(8), st.Padding(2), st.Radius(8), kit.FocusRing).Children(func() {
				ui.Row().Style(st.Width(16), st.Height(18), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center)).Children(func() {
					ui.DynamicOn(func() string { return process().State }, func(state string) {
						switch state {
						case "starting", "running":
							kit.Spinning("loader", 14, ui.NewSignal(true), 900*time.Millisecond).Style(st.TextColor(kit.Accent))
						case "exited":
							kit.Icon("circle-check", 14).Style(st.TextColor(kit.Green))
						case "failed":
							kit.Icon("circle-close", 14).Style(st.TextColor(kit.Red))
						default:
							kit.Icon("stop", 12).Style(st.TextColor(kit.Tertiary))
						}
					})
				})
				ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
					ui.Text(title).Tooltip(title).Style(st.Width(st.Fill), st.SingleLine(true), kit.Font(13), st.FontWeight(st.Medium), st.FixedLineHeight(18))
					ui.Show(func() bool { return title() != process().Command }, func() {
						command := func() string { return process().Command }
						ui.Text(command).Tooltip(command).Style(st.Width(st.Fill), st.SingleLine(true), st.Font(kit.MonoFont), kit.Font(12), st.FixedLineHeight(16), st.TextColor(kit.Secondary))
					})
					ui.Row().Style(st.Wrap(true), st.Align(st.Center), st.Gap(8), kit.Font(12), st.FixedLineHeight(16), st.TextColor(kit.Tertiary), kit.Tabular).Children(func() {
						ui.Text(func() string { return process().status() }).Style(st.When(func() bool { return process().State == "failed" }, st.TextColor(kit.Red)))
						for _, text := range []func() string{func() string { return process().duration(b.now.Get()) }, func() string { return process().readiness() }} {
							ui.Show(func() bool { return text() != "" }, func() { ui.Text(text) })
						}
					})
				})
			})
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(4)).Children(func() {
				ui.Show(func() bool { return process().URL != "" }, func() {
					url := ui.Untrack(process).URL
					ui.ButtonBase().Label("打开 " + url).Tooltip(url).FocusRing(false).OnClick(func() { b.s.platform.OpenURL(url) }).Style(roundIcon(26)).Children(func() { kit.Icon("external", 14) })
				})
				ui.Show(active, func() {
					stopping := func() bool { return b.stopping.Has(id) }
					ui.ButtonBase().Label(func() string { return "停止 " + title() }).FocusRing(false).Disabled(stopping).OnClick(func() { b.stop(id) }).Style(
						st.Padding(4, 10), st.BorderWidth(1), st.BorderColor(kit.StopBorder), st.Radius(999), st.TextColor(kit.Red), kit.Font(12), st.FontWeight(st.Medium), st.FixedLineHeight(16),
						st.Hover(st.Background(kit.Fade(kit.Red, 0.12)), st.BorderColor(kit.Red)), st.Disabled(st.Opacity(0.55)), kit.FocusRing, kit.Colors(kit.Quick),
					).Children(func() {
						ui.Show(stopping, func() { ui.Text("停止中…").Style(st.NoWrap(true)) }, func() { ui.Text("停止").Style(st.NoWrap(true)) })
					})
				})
				hint := func() string {
					if open() {
						return "收起日志"
					}
					return "查看日志"
				}
				ui.ButtonBase().Label(hint).Tooltip(hint).Expanded(open).FocusRing(false).OnClick(toggle).Style(roundIcon(26)).Children(func() {
					ui.Box().Style(st.Size(14), st.When(open, st.Rotate(180)), ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: kit.Quick, Ease: ui.EaseInOut}, Pose: true})).Children(func() { kit.Icon("chevron", 14) })
				})
			})
		})
		failure := func() string { return b.errors.Get()[id] }
		ui.Show(func() bool { return failure() != "" }, func() {
			ui.Text(failure).Role(ui.RoleAlert).Style(st.Margin(0, 10, 8, 10), st.TextColor(kit.Red), kit.Font(12), st.FixedLineHeight(17))
		})
		ui.Show(open, func() { b.log(id) })
	})
}

type processOutput struct {
	Output struct {
		Content       string `json:"content"`
		NextOffset    int64  `json:"nextOffset"`
		OmittedBefore bool   `json:"omittedBefore"`
		Gap           *struct {
			StartOffset int64 `json:"startOffset"`
		} `json:"gap"`
		LogError string `json:"logError"`
		HasMore  bool   `json:"hasMore"`
	} `json:"output"`
	Process Process `json:"process"`
}

// log 显示任务输出，运行期间持续读取新增部分。停在末尾时跟随滚动。
func (b *backgroundBar) log(id string) {
	text, failure, warning := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("")
	loading, partial := ui.NewSignal(true), ui.NewSignal(false)
	scroll, stick := ui.NewScrollState(), true
	offset, started, round := int64(0), false, 0
	c := ui.Current()
	cancel, gone := func() {}, false
	ui.OnCleanup(func() { gone = true })
	var pull func()
	pull = func() {
		round++
		at, first := round, !started
		options := map[string]any{"offset": offset, "maxBytes": logPageBytes}
		if first {
			options = map[string]any{"fromEnd": true, "maxBytes": logPageBytes}
		}
		b.s.client.Invoke(func(result processOutput, err error) {
			if at != round || gone {
				return
			}
			loading.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			output := result.Output
			started, offset = true, output.NextOffset
			content := output.Content
			if !first && output.Gap == nil {
				content = text.Peek() + content
			}
			if runes := []rune(content); len(runes) > logKeepRunes {
				content = string(runes[len(runes)-logKeepRunes:])
			}
			if stick = stick || scroll.MaxY()-scroll.Y() < logStickiness; stick {
				c.After(0, func() { scroll.ScrollTo(0, scroll.MaxY()) })
				stick = false
			}
			text.Set(content)
			warning.Set(output.LogError)
			failure.Set("")
			partial.Set(output.OmittedBefore || output.Gap != nil || !first && partial.Peek())
			switch {
			case output.HasMore:
				cancel = c.After(logPollMore, pull)
			case result.Process.active():
				cancel = c.After(logPoll, pull)
			}
		}, "readBackgroundProcessOutput", b.projectID, b.sessionID, id, options)
	}
	ui.Watch(func() string { return b.process(id).State }, func(string, string) { cancel(); pull() })
	line := func(show func() bool, content func(), style ...st.Attr) {
		ui.Show(show, func() {
			ui.Row().Style(st.Width(st.Fill), st.Padding(5, 10), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Fade(kit.Border, 0.35)), kit.Font(11), st.TextColor(kit.Tertiary), st.Of(style...)).Children(content)
		})
	}
	ui.Column().Style(st.Width(st.Fill), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Fade(kit.Border, 0.55)), st.Background(kit.LogBg)).Children(func() {
		line(partial.Get, func() { ui.Text("仅展示最近一段输出") })
		line(func() bool { return warning.Get() != "" }, func() { ui.Text(warning.Get) }, st.TextColor(kit.Red))
		ui.Show(func() bool { return failure.Get() != "" }, func() {
			ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8), st.Padding(8, 10), kit.Font(12), st.TextColor(kit.Red)).Children(func() {
				ui.Text(failure.Get).Style(kit.Grow)
				ui.ButtonBase().Label("重试").FocusRing(false).OnClick(func() {
					started = false
					loading.Set(true)
					failure.Set("")
					pull()
				}).Style(st.NoShrink(true), st.Padding(2, 8), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(8), st.TextColor(kit.Text), kit.FocusRing).Children(func() { ui.Text("重试") })
			})
		}, func() {
			ui.ScrollView().TrackScroll(scroll).Style(st.Width(st.Fill), st.MaxHeight(200), st.Padding(8, 10)).Children(func() {
				ui.Text(func() string {
					switch {
					case text.Get() != "":
						return text.Get()
					case loading.Get():
						return "正在读取日志…"
					}
					return "暂无输出"
				}).Selectable().Style(st.Width(st.Fill), st.Font(kit.MonoFont), kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Secondary))
			})
		})
	})
}
