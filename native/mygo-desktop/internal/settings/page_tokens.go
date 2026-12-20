package settings

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/parts"
)

var savingTones = map[string]st.Color{
	"emerald": st.RGB(16, 185, 129), "cyan": st.RGB(6, 182, 212), "blue": st.RGB(59, 130, 246), "violet": st.RGB(139, 92, 246),
	"fuchsia": st.RGB(217, 70, 239), "amber": st.RGB(245, 158, 11), "rose": st.RGB(244, 63, 94), "teal": st.RGB(20, 184, 166),
}

type savingSum struct {
	Date, Command                          string
	Runs, BeforeTokens, AfterTokens, Saved float64
}

func (s *savingSum) UnmarshalJSON(body []byte) error {
	var raw struct {
		Date, Command                                string
		Runs, BeforeTokens, AfterTokens, SavedTokens float64
	}
	err := json.Unmarshal(body, &raw)
	*s = savingSum{raw.Date, raw.Command, raw.Runs, raw.BeforeTokens, raw.AfterTokens, raw.SavedTokens}
	return err
}

// rate 是节省的百分比。
func (s savingSum) rate() float64 {
	if s.BeforeTokens == 0 {
		return 0
	}
	return s.Saved / s.BeforeTokens * 100
}

type callOrigin struct{ ProjectID, SessionID, ToolCallID string }

type savingRecord struct {
	Optimization struct {
		ID, Command, OriginalCommand string
		BeforeTokens, SavedTokens    float64
	}
	Time   time.Time
	Origin *callOrigin
}

func (r savingRecord) command() string {
	for _, text := range []string{r.Optimization.OriginalCommand, r.Optimization.Command} {
		if text != "" {
			return text
		}
	}
	return "未知命令"
}

type savingStats struct {
	PTC, RTK                                                               savingSum
	ToolCalls, Average, DurationCount, TotalDurationMs, IncompleteSessions float64
	Daily, Commands                                                        []savingSum
	Recent                                                                 []savingRecord
	Stale                                                                  bool
}

// savings 是命令压缩和脚本处理的统计。统计要扫描会话记录，短时间内再次打开直接用上一次的结果。
type savings struct {
	*remote[savingStats]
}

const savingsFresh = time.Minute

func (s *savings) refresh(force bool) {
	if s.loading.Peek() || !force && s.err.Peek() == "" && time.Since(s.at) < savingsFresh {
		return
	}
	full := force || s.ready.Peek()
	s.args = func() []any {
		if full {
			return []any{"all", nil, nil, true}
		}
		return []any{"all"}
	}
	s.load()
}

func (c *Center) tokensPage() {
	s := keep(c, "tokens", func() *savings {
		s := &savings{remote: newRemote[savingStats](c, "toolOptimizationStats", nil)}
		return s
	})
	detail := ui.NewSignal[*savingRecord](nil)
	forced := false
	ui.Current().After(0, func() { s.refresh(false) })
	ui.Watch(func() int { s.get(); return s.seq }, func(int, int) {
		if s.value.Peek().Stale && !s.loading.Peek() && !forced {
			forced = true
			s.refresh(true)
		}
	})
	narrow := c.narrower(696)
	count := func(value func(savingStats) float64) func() string {
		return func() string {
			if !s.ready.Get() {
				return "—"
			}
			return compact(value(s.get()))
		}
	}
	sectionAbout("编程式工具调用", "在沙箱内筛选工具结果，减少上下文占用。", func() {
		form(func() {
			metrics(func() int {
				if narrow() {
					return 2
				}
				return 4
			}, func() {
				metric("zap", "emerald", "节省 Token", count(func(s savingStats) float64 { return s.PTC.Saved }), "")
				metric("spark", "cyan", "脚本运行次数", count(func(s savingStats) float64 { return s.PTC.Runs }), "")
				metric("layers", "blue", "工具调用次数", count(func(s savingStats) float64 { return s.ToolCalls }), "")
				metric("trending-down", "violet", "已处理结果", count(func(s savingStats) float64 { return s.PTC.BeforeTokens }), "")
			})
		})
	})
	ui.Show(s.ready.Get, func() {
		ui.DynamicOn(func() int { s.get(); return s.seq }, func(int) {
			stats := ui.Untrack(s.get)
			if stats.RTK.Runs == 0 {
				savingsEmpty()
				return
			}
			ui.Column().Style(st.Width(st.Fill), st.Gap(px(24))).Children(func() {
				savingsOverview(stats, narrow)
				savingsDaily(stats.Daily)
				savingsCommands(stats.Commands)
				savingsRecent(stats.Recent, detail.Set)
			})
		})
	})
	notice := st.Of(kit.Font(12), st.LineHeight(1.6), st.TextColor(kit.Secondary))
	ui.Show(func() bool { return s.get().IncompleteSessions > 0 }, func() {
		ui.Text(func() string {
			return fmt.Sprintf("有 %.0f 个会话或项目无法读取，当前显示部分统计。", s.get().IncompleteSessions)
		}).Role(ui.RoleStatus).Style(notice)
	})
	ui.Text("全部项目累计估算；负数表示上下文增加。不含脚本生成、缓存和原文回查，不代表账单节省。").Style(notice)
	failure(func() string {
		switch message := s.err.Get(); {
		case message == "":
			return ""
		case s.ready.Get():
			return "更新失败：" + message
		default:
			return "统计读取失败：" + message
		}
	}, func() { s.refresh(true) })
	ui.DynamicOn(detail.Get, func(record *savingRecord) {
		if record != nil {
			c.savingDetail(*record, func() { detail.Set(nil) })
		}
	})
}

func metrics(columns func() int, content func()) ui.Element {
	return ui.Box().Style(st.Width(st.Fill), st.Columns(func() st.TrackList { return st.Repeat(columns(), st.Fr(1)) }), st.Gap(16)).Children(content)
}

func metric(icon, tone, label string, value func() string, about string) {
	box := ui.Column().Style(st.Padding(8, 0), st.Gap(4), st.MinWidth(0))
	if about != "" {
		box.Tooltip(about)
	}
	box.Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.TextColor(kit.Secondary)).Children(func() {
			kit.Icon(icon, 16).Style(st.TextColor(savingTones[tone]))
			ui.Text(label).Style(kit.Font(12), st.SingleLine(true))
		})
		ui.Text(value).Style(kit.Font(20), st.LineHeight(1.4), st.FontWeight(st.Semibold), st.SingleLine(true), st.When(func() bool { return strings.HasPrefix(value(), "-") }, st.TextColor(kit.Red)))
	})
}

func savingsEmpty() {
	ui.Column().Style(card, st.Padding(64, 24), st.Align(st.Center), st.TextColor(kit.Secondary)).Children(func() {
		kit.Icon("zap", 48).Style(st.Opacity(0.4), st.MarginBottom(16))
		ui.Text("暂无节省数据").Role(ui.RoleHeading).Style(kit.Font(18), st.LineHeight(1.55), st.FontWeight(st.Medium))
		ui.Text("执行支持的命令后显示统计。").Style(kit.Font(14), st.LineHeight(1.5), st.MarginTop(8), st.Opacity(0.7))
	})
}

func savingsOverview(stats savingStats, narrow func() bool) {
	compression := stats.RTK.rate()
	tone := savingTones[savingTier(compression)]
	section("RTK 压缩概览", func() {
		form(func() {
			ui.Box().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(24), st.Columns(st.Tracks(st.Fr(1), st.Fr(2))), st.When(narrow, st.Columns(st.Repeat(1, st.Fr(1))))).Children(func() {
				ui.Column().Role(ui.RoleImage).Label("压缩率 "+percentText(compression)).Style(st.Align(st.Center), st.TextColor(tone)).Children(func() {
					ui.Box().Style(st.Width(140), st.Height(80), st.NoShrink(true)).Draw(func(p *ui.Painter, r ui.Rect) {
						circle := ui.Rect{X: r.X + 9, Y: r.Y + 9, W: 122, H: 122}
						kit.DrawArc(p, circle, 10, 0.75, 1.25, kit.Soft)
						if part := float32(min(max(compression, 0), 100)) / 200; part > 0 {
							kit.DrawArc(p, circle, 10, 0.75, 0.75+part, tone)
						}
					})
					ui.Text(percentText(compression)).Style(kit.Font(30), st.LineHeight(1.2), st.FontWeight(st.Semibold), st.MarginTop(-40))
					ui.Text("压缩率").Style(kit.Font(12), st.LineHeight(1.33), st.TextColor(kit.Secondary))
				})
				duration, about := "—", fmt.Sprintf("已采集 %.0f / %.0f 次命令耗时；旧记录不补造", stats.DurationCount, stats.RTK.Runs)
				if stats.DurationCount > 0 {
					duration = grouped(stats.TotalDurationMs/stats.DurationCount) + " ms"
				}
				metrics(func() int { return 3 }, func() {
					metric("zap", "emerald", "已节省 Token", fixed(compact(stats.RTK.Saved)), "")
					metric("terminal", "blue", "命令次数", fixed(compact(stats.RTK.Runs)), "")
					metric("trending-down", "cyan", "平均节省", fixed(percentText(stats.Average)), "")
					metric("download", "violet", "输入 Token", fixed(compact(stats.RTK.BeforeTokens)), "")
					metric("upload", "fuchsia", "输出 Token", fixed(compact(stats.RTK.AfterTokens)), "")
					metric("clock", "amber", "平均耗时", fixed(duration), about)
				})
			})
		})
	})
}

const chartHeight = 160

// savingsDaily 画每日节省，负值从零线向下。
func savingsDaily(days []savingSum) {
	var up, down float64
	for _, day := range days {
		up, down = max(up, day.Saved), max(down, -day.Saved)
	}
	span := max(1, up+down)
	zero := float32(chartHeight)
	if down > 0 {
		zero = float32(up / span * chartHeight)
	}
	sectionAbout("每日节省", "最近 30 天", func() {
		form(func() {
			ui.Row().Style(st.Width(st.Fill), st.Height(chartHeight), st.Gap(1), st.Align(st.Start)).Children(func() {
				ui.Box().Style(st.Position(st.Absolute), st.Left(0), st.Right(0), st.Top(zero), st.Height(1), st.Background(kit.BorderStrong)).IgnoreInput(true)
				for _, day := range days {
					height := max(1, float32(math.Abs(day.Saved)/span*chartHeight))
					top := min(chartHeight-1, zero)
					if day.Saved > 0 {
						top = zero - height
					}
					tone := savingTones[savingTier(day.rate())]
					ui.ButtonBase().Role(ui.RoleImage).Label(fmt.Sprintf("%s：%s tokens，%s", day.Date, grouped(day.Saved), percentText(day.rate()))).
						Tooltip(fmt.Sprintf("%s：%s tokens（%s）", day.Date, compact(day.Saved), percentText(day.rate()))).FocusRing(false).Style(
						st.Grow(1), st.Basis(0), st.MinWidth(0), st.Height(height), st.MarginTop(top), st.Radius(4, 4, 0, 0), st.Background(kit.Fade(tone, 0.7)), st.Hover(st.Background(tone)), st.FocusVisible(st.Background(tone)), colors(fast))
				}
			})
			if len(days) > 0 {
				ui.Row().Style(st.Width(st.Fill), st.Justify(st.SpaceBetween), st.MarginTop(8)).Children(func() {
					for _, day := range []savingSum{days[0], days[len(days)-1]} {
						ui.Text(day.Date).Style(caption, st.LineHeight(1.4))
					}
				})
			}
		})
	})
}

func savingsCommands(commands []savingSum) {
	widest := 1.0
	for _, item := range commands {
		widest = max(widest, math.Abs(item.Saved))
	}
	cycle := []string{"emerald", "cyan", "blue", "violet", "fuchsia", "amber", "rose", "teal"}
	sectionAbout("按命令统计", "按节省量排序", func() {
		form(func() {
			for i, item := range commands {
				tone := cycle[i%len(cycle)]
				if item.Saved < 0 {
					tone = "rose"
				}
				ui.Column().Style(st.Width(st.Fill), st.Gap(4)).Children(func() {
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(16)).Children(func() {
						ui.Text(item.Command).Tooltip(item.Command).Style(kit.Grow, st.SingleLine(true), st.Font(kit.MonoFont), kit.Font(kit.SizeSmall), st.TextColor(kit.Secondary))
						ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(4)).Children(func() {
							ui.Text(compact(item.Saved)).Style(kit.Font(14), st.LineHeight(1.5), st.FontWeight(st.Medium))
							ui.Text("("+percentText(item.rate())+")").Style(kit.Font(12), st.TextColor(kit.Secondary))
						})
					})
					ui.Row().Style(st.Width(st.Fill), st.Height(8), st.Radius(999), st.Background(kit.Soft), st.Overflow(st.Clip)).Children(func() {
						ui.Box().Style(st.Width(st.Percent(float32(math.Abs(item.Saved)/widest*100))), st.Height(st.Fill), st.Radius(999), st.Background(savingTones[tone]))
					})
				})
			}
		})
	})
}

func savingsRecent(records []savingRecord, open func(*savingRecord)) {
	widths := []st.Attr{st.Width(px(164)), kit.Grow, st.Width(px(86)), st.Width(px(73))}
	cell := func(column int, content ui.Element) {
		content.Style(widths[column], st.SingleLine(true))
		if column > 1 {
			content.Style(st.TextAlign(st.End), st.NoShrink(true))
		}
	}
	line := st.Of(st.Width(st.Fill), st.Align(st.Center), st.Gap(px(16)), kit.Font(14), st.LineHeight(1.4))
	sectionAbout("最近命令", "最近 20 条", func() {
		form(func() {
			ui.Column().Role(ui.RoleTable).Label("最近命令").Style(st.Width(st.Fill)).Children(func() {
				ui.Row().Style(line, st.PaddingBottom(8), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border), st.FontWeight(st.Medium), st.TextColor(kit.Secondary)).Children(func() {
					for i, title := range []string{"时间", "命令", "已节省", "压缩率"} {
						cell(i, ui.Text(title))
					}
				})
				for i, record := range records {
					item := record.Optimization
					rate := savingSum{BeforeTokens: item.BeforeTokens, Saved: item.SavedTokens}.rate()
					row := ui.Row().Style(line, st.Padding(8, 0), st.BorderColor(kit.BorderSubtle))
					if i < len(records)-1 {
						row.Style(st.BorderWidth(0, 0, 1, 0))
					}
					row.Children(func() {
						cell(0, ui.Text(record.Time.Local().Format("1月2日 15:04")).Style(st.TextColor(kit.Secondary)))
						name := record.command()
						ui.Row().Style(kit.Grow, st.MinWidth(0)).Children(func() {
							text := func() ui.Element {
								return ui.Text(name).Style(st.SingleLine(true), st.MaxWidth(200), st.Font(kit.MonoFont), kit.Font(12))
							}
							if record.Origin == nil {
								text().Tooltip(name)
								return
							}
							ui.ButtonBase().Label(name).Tooltip("查看原调用参数和结果").FocusRing(false).OnClick(func() { open(&record) }).Style(st.TextColor(kit.Accent), st.Hover(st.TextColor(kit.AccentHover)), st.Radius(4), focusOutline).Children(func() { text().Style(st.Underline(true)) })
						})
						cell(2, ui.Text(compact(item.SavedTokens)))
						tone := savingTones[savingTier(rate)]
						if rate < 0 {
							tone = kit.Red
						}
						cell(3, ui.Text(percentText(rate)).Style(st.TextColor(tone)))
					})
				}
			})
		})
	})
}

// savingDetail 显示一次工具调用的原始参数和结果，内容只作为文字显示。
func (c *Center) savingDetail(record savingRecord, close func()) {
	origin := *record.Origin
	events := fetch[struct{ Events []doc }](c, "toolOptimizationDetail", origin.ProjectID, origin.SessionID, origin.ToolCallID)
	type part struct{ title, text string }
	found := func() []part {
		var shown []part
		for _, event := range events.get().Events {
			if str(event, "toolCallId") != origin.ToolCallID {
				continue
			}
			switch str(event, "type") {
			case "tool_call":
				shown = append(shown, part{str(event, "tool") + " 参数", pretty(at(event, "args"))})
			case "tool_result":
				if str(event, "optimization", "id") != record.Optimization.ID {
					continue
				}
				shown = append(shown, part{"结果", pretty(at(event, "result"))})
				if sent := at(event, "modelResult"); sent != nil {
					shown = append(shown, part{"发给模型的内容", pretty(sent)})
				}
			}
		}
		return shown
	}
	c.layer(detail{label: "工具调用详情", width: 720, close: close}, func() {
		detailHeader("工具调用详情", "会话 "+origin.SessionID+" · "+origin.ToolCallID, close)
		detailBody(func() {
			ui.Show(events.ready.Get, func() {
				shown := ui.Untrack(found)
				if len(shown) < 2 {
					ui.Text("对应调用无法还原。").Role(ui.RoleAlert)
					return
				}
				for _, item := range shown {
					ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(8)).Children(func() {
						ui.Text(item.title).Style(heading)
						ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(320), st.Padding(10, 12), st.Radius(8), st.Background(kit.Surface), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle)).Children(func() {
							ui.Text(item.text).Selectable().Style(st.Width(st.Fill), st.Font(kit.MonoFont), kit.Font(kit.SizeSmall), st.LineHeight(1.5), st.BreakAll(true))
						})
					})
				}
			}, func() {
				ui.Show(func() bool { return events.err.Get() != "" }, func() { failure(events.err.Get, events.load) }, func() {
					ui.Text("正在读取调用…").Role(ui.RoleStatus).Style(st.TextColor(kit.Secondary))
				})
			})
		})
	})
}

// pretty 把工具参数或结果转成可读的文字。
func pretty(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	_ = encoder.Encode(value)
	return strings.TrimSpace(out.String())
}

// grouped 把数字四舍五入后加上千分位。
func grouped(value float64) string {
	if value < 0 {
		return "-" + grouped(-value)
	}
	return parts.Grouped(int(math.Round(value)))
}

func percentText(value float64) string { return fmt.Sprintf("%.1f%%", value) }

func savingTier(rate float64) string {
	switch {
	case rate < 0:
		return "rose"
	case rate >= 70:
		return "emerald"
	case rate >= 40:
		return "cyan"
	}
	return "blue"
}

// compact 用 K、M、B 缩写数字，最多一位小数。
func compact(value float64) string {
	unit, size := "", math.Abs(value)
	for _, next := range []string{"K", "M", "B", "T"} {
		if size < 999.95 {
			break
		}
		size, unit = size/1000, next
	}
	text := strings.TrimSuffix(fmt.Sprintf("%.1f", size), ".0") + unit
	if value < 0 && text != "0" {
		return "-" + text
	}
	return text
}
