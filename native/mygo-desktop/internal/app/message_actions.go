package app

import (
	"fmt"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const messageReactionLimit = 12

type reactionChoice struct {
	emoji   string
	meaning string
}

// 与 src/session/reactions.ts 的 reactionLibrary 保持一致。
var reactionLibrary = []reactionChoice{
	{"😂", "好笑"}, {"🤣", "笑翻"}, {"🔥", "厉害"}, {"❤️", "暖心"}, {"👍", "同意、支持"},
	{"😢", "难过、同情"}, {"😮", "意外"}, {"🥺", "可爱、感动"}, {"💪", "鼓励"}, {"🎉", "庆祝"},
	{"👀", "好奇"}, {"😏", "调侃"}, {"🤔", "值得想想"}, {"😆", ""}, {"🥰", ""},
	{"💕", ""}, {"💯", ""}, {"😔", ""}, {"🥳", ""}, {"👏", ""},
}

func (v *timelineView) react(id, emoji string, remove bool) {
	if id == "" {
		return
	}
	in := v.s.target()
	in["messageId"], in["emoji"], in["remove"] = id, emoji, remove
	v.s.run("message.react", in)
}

func reactionsKey(id string, all map[string][]Reaction) string {
	reactions := all[id]
	if id == "" || len(reactions) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString(id)
	for _, r := range reactions {
		b.WriteByte('\x00')
		b.WriteString(r.By)
		b.WriteByte(':')
		b.WriteString(r.Emoji)
	}
	return b.String()
}

// reactionStrip 在消息下方显示已有表情回应；用户侧右对齐紧贴气泡，助手侧左对齐。
func (v *timelineView) reactionStrip(row *Row) {
	isUser := row.Kind == "user"
	justify := st.Justify(st.Start)
	margin := st.Padding(2, 0, 4, 0)
	if isUser {
		justify = st.Justify(st.End)
		margin = st.MarginTop(2)
	}
	ui.DynamicOn(func() string {
		return reactionsKey(row.data.Get().MessageID, v.s.state.Get().Reactions)
	}, func(key string) {
		if key == "" {
			return
		}
		id := row.data.Peek().MessageID
		reactions := v.s.state.Peek().Reactions[id]
		if len(reactions) == 0 {
			return
		}
		ui.Row().Role(ui.RoleGroup).Label("消息回应").Style(st.Width(st.Fill), st.Wrap(true), st.Align(st.Center), justify, st.Gap(5), margin).Children(func() {
			for _, reaction := range reactions {
				reaction := reaction
				mine := reaction.By == "user"
				tip := "Biny 加的，点击移除"
				if mine {
					tip = "你加的，点击移除"
				}
				bg, border := kit.Soft, kit.Border
				if mine {
					bg = kit.Fade(kit.Text, 0.09)
					border = kit.Fade(kit.Text, 0.24)
				}
				ui.ButtonBase().Label("移除回应 "+reaction.Emoji).Tooltip(tip).FocusRing(false).OnClick(func() {
					v.react(id, reaction.Emoji, true)
				}).Style(
					st.MinWidth(32), st.Height(24), st.Padding(0, 8), st.Radius(999),
					st.Align(st.Center), st.Justify(st.Center),
					st.BorderWidth(1), st.BorderColor(border), st.Background(bg),
					kit.Font(13), st.LineHeight(1),
					st.Hover(st.BorderColor(kit.Secondary), st.Background(kit.Hover)),
					st.Pressed(st.Scale(0.95)), kit.FocusRing, kit.Interactive(kit.Quick), kit.PopIn(kit.Base),
				).Children(func() {
					ui.Text(reaction.Emoji).Style(st.NoWrap(true))
				})
			}
		})
	})
}

// reactionMenu 打开 20 表情网格选择弹窗，对应 MessageReactions.tsx 的 Picker。
func (v *timelineView) reactionMenu(row *Row, open *ui.Signal[bool]) {
	size, icon := float32(28), float32(15)
	align := st.Start
	if row.Kind == "user" {
		size, icon = 26, 14
		align = st.End
	}
	anchor := kit.FilledIconButton("smile", size, icon, "添加回应", func() { open.Set(!open.Peek()) }).
		Style(st.Radius(8), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.When(open, st.Background(kit.Hover), st.TextColor(kit.Text)))
	place := ui.Placement{Side: ui.SideBottom, Align: align, Offset: 6, EdgeMargin: 8}
	kit.Popover(anchor, open, "表情回应", 268, place, func(panel ui.Element) {
		panel.Style(st.Padding(6), st.Radius(14))
		ui.Dynamic(func() {
			id := row.data.Get().MessageID
			current := v.s.state.Get().Reactions[id]
			full := len(current) >= messageReactionLimit
			has := func(emoji string) bool {
				for _, r := range current {
					if r.Emoji == emoji {
						return true
					}
				}
				return false
			}
			ui.Column().Style(st.Width(st.Fill), st.Gap(4)).Children(func() {
				const cols = 5
				for i := 0; i < len(reactionLibrary); i += cols {
					end := min(i+cols, len(reactionLibrary))
					ui.Row().Style(st.Width(st.Fill), st.Gap(2), st.Justify(st.SpaceBetween)).Children(func() {
						for _, choice := range reactionLibrary[i:end] {
							selected := has(choice.emoji)
							disabled := full && !selected
							verb := "添加"
							if selected {
								verb = "移除"
							}
							label := verb + " " + choice.emoji
							if choice.meaning != "" {
								label += " " + choice.meaning
							}
							ui.ButtonBase().Label(label).Tooltip(label).Checked(selected).Disabled(disabled).FocusRing(false).OnClick(func() {
								v.react(id, choice.emoji, selected)
								open.Set(false)
							}).Style(
								st.Grow(1), st.Basis(0), st.Height(32), st.Radius(8),
								st.Align(st.Center), st.Justify(st.Center),
								st.BorderWidth(1), st.BorderColor(st.RGBA(0, 0, 0, 0)),
								st.When(selected, st.Background(kit.Fade(kit.Text, 0.10)), st.BorderColor(kit.Fade(kit.Text, 0.24))),
								st.Hover(st.Background(kit.Hover)), st.Pressed(st.Scale(0.92)),
								st.Disabled(st.Opacity(0.38)), kit.FocusRing, kit.Interactive(kit.Quick),
							).Children(func() {
								ui.Text(choice.emoji).Style(kit.Font(16), st.LineHeight(1))
							})
						}
					})
				}
				if full {
					ui.Text(fmt.Sprintf("最多添加 %d 个表情，点击已有表情可移除", messageReactionLimit)).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.Padding(2, 4))
				}
			})
		})
	})
}

func (v *timelineView) copyTurnText(turn, side, format string) {
	s, context := v.s, ui.Current()
	in := s.target()
	in["turn"], in["side"], in["format"] = turn, side, format
	var result struct{ Text string }
	s.call("turn.text", in, &result, func(err error) {
		if err != nil {
			s.fail(err)
			return
		}
		context.WriteClipboard(result.Text)
	})
}

func (v *timelineView) userMenu(row *Row, open *ui.Signal[bool]) {
	s := v.s
	anchor := kit.FilledIconButton("more", 26, 14, "更多消息操作", nil).
		Style(st.Radius(8), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.When(open, st.Background(kit.Hover), st.TextColor(kit.Text)))
	kit.DropMenu(anchor, open, kit.MenuOption{Label: "消息操作", Width: 204, Place: ui.Placement{Side: ui.SideBottom, Align: st.End, Offset: 6, EdgeMargin: 8}}, func(m *kit.Menu) {
		data := row.data.Peek()
		text := row.text.Peek()
		m.Item("copy", "复制为 Markdown", func() { ui.Current().WriteClipboard(text) })
		m.Item("file-text", "复制为纯文本", func() {
			if data.Turn != "" {
				v.copyTurnText(data.Turn, "user", "plain")
				return
			}
			ui.Current().WriteClipboard(text)
		})
		m.Item("copy", "复制整个会话", func() { s.BranchSession(s.here()) }).Disabled(s.state.Peek().Busy)
		if data.MessageID != "" {
			m.Item("at", "引用消息", func() { s.referenceMessage(data.MessageID) })
			m.Item("network", "查看引用来源", func() { s.showMessageReferences(data.MessageID) })
		}
	})
}

func turnContextCount(data RowData) string {
	text := fmt.Sprintf("%d 个工具", len(data.TurnTools))
	if n := len(data.TurnSkills); n > 0 {
		text += fmt.Sprintf(" · %d 个技能", n)
	}
	return text
}

func finishReasonColor(tone string) st.Color {
	switch tone {
	case "ok":
		return kit.Green
	case "limit", "filter":
		return kit.Amber
	case "tool":
		return kit.Accent
	case "error":
		return kit.Red
	default:
		return kit.Fade(kit.Tertiary, 0.5)
	}
}

func contextSection(first bool, title string, lines []string) {
	border := st.BorderWidth(0)
	if !first {
		border = st.BorderWidth(1, 0, 0, 0)
	}
	ui.Column().Style(st.Width(st.Fill), st.Padding(12, 16), st.Gap(4), border, st.BorderColor(kit.Border)).Children(func() {
		ui.Text(title).Style(kit.Font(12), st.TextColor(kit.Secondary), st.MarginBottom(6))
		for _, line := range lines {
			ui.Text(line).Style(kit.Font(13), st.TextColor(kit.Text), st.Wrap(true))
		}
	})
}

func (v *timelineView) replyMenu(row *Row, open *ui.Signal[bool]) {
	s := v.s
	anchor := kit.FilledIconButton("more", 28, 15, "回复操作", nil).
		Style(st.Radius(8), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.When(open, st.Background(kit.Hover), st.TextColor(kit.Text)))
	kit.DropMenu(anchor, open, kit.MenuOption{Label: "回复菜单", Width: 248}, func(m *kit.Menu) {
		data := row.data.Peek()
		count := turnContextCount(data)
		m.Submenu("本轮上下文", 280, func(item ui.Element) {
			item.Label("上下文").Children(func() {
				kit.Icon("sliders", 16)
				ui.Text("上下文").Style(st.NoWrap(true))
				ui.Box().Style(kit.Grow)
				ui.Text(count).Style(kit.Font(11), st.TextColor(kit.Secondary), st.NoWrap(true), st.NoShrink(true))
			})
		}, func(panel ui.Element) {
			panel.Style(st.Padding(0))
			tools := data.TurnTools
			if len(tools) == 0 {
				tools = []string{"未调用工具"}
			}
			contextSection(true, fmt.Sprintf("%d 个工具", len(data.TurnTools)), tools)
			if len(data.TurnSkills) > 0 {
				contextSection(false, fmt.Sprintf("%d 个技能", len(data.TurnSkills)), data.TurnSkills)
			}
			if data.TurnMemory != "" {
				contextSection(false, "记忆召回", []string{data.TurnMemory})
			}
		})
		hasUsage := len(data.TurnUsage) > 0 || strings.TrimSpace(data.Tokens) != ""
		if hasUsage && s.showTokens.Peek() {
			m.Submenu("用量", 240, func(item ui.Element) {
				item.Label("用量").Children(func() {
					kit.Icon("info", 16)
					ui.Text("用量").Style(st.MinWidth(0))
				})
			}, func(panel ui.Element) {
				panel.Style(st.Padding(10, 14, 12, 14))
				ui.Text("用量").Style(kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Tertiary), st.LetterSpacing(0.4))
				ui.Column().Style(st.Width(st.Fill), st.MarginTop(8), st.Gap(8)).Children(func() {
					if len(data.TurnUsage) > 0 {
						for _, item := range data.TurnUsage {
							ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
								ui.Text(item.Label).Style(kit.Font(13), st.TextColor(kit.Tertiary), st.NoWrap(true))
								ui.Text(item.Value).Style(kit.Font(13), kit.Mono, kit.Tabular, st.TextColor(kit.Text), st.NoWrap(true))
							})
						}
						return
					}
					for _, line := range strings.Split(data.Tokens, "\n") {
						if line = strings.TrimSpace(line); line != "" {
							ui.Text(line).Style(kit.Font(13), kit.Mono, kit.Tabular, st.TextColor(kit.Text), st.Wrap(true))
						}
					}
				})
			})
		}
		if finish := data.TurnFinish; finish != nil && finish.Reason != "" {
			// 纯展示行，不加入菜单焦点循环，避免方向键停在不可操作项上。
			ui.Row().Role(ui.RoleMenuItem).Label("结束原因 "+finish.Reason).Style(
				st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(8), st.Width(st.Fill),
				st.Padding(6, 10), st.MinHeight(32), kit.Font(13),
			).Children(func() {
				ui.Row().Style(st.Size(16), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center)).Children(func() {
					ui.Box().Style(st.Size(8), st.Radius(4), st.Background(finishReasonColor(finish.Tone)))
				})
				ui.Text("结束原因").Style(st.TextColor(kit.Tertiary), st.NoWrap(true), st.NoShrink(true))
				ui.Box().Style(kit.Grow)
				ui.Text(finish.Reason).Style(kit.Font(12), kit.Mono, kit.Tabular, st.TextColor(kit.Text), st.SingleLine(true), st.MinWidth(0))
			})
		}
		m.Separator()
		m.Item("copy", "复制为 Markdown", func() { v.copyTurnText(data.Turn, "assistant", "markdown") })
		m.Item("file-text", "复制为纯文本", func() { v.copyTurnText(data.Turn, "assistant", "plain") })
		m.Item("activity", "执行详情", func() { s.showTrace(data.Turn) })
		m.Item("copy", "复制整个会话", func() { s.BranchSession(s.here()) }).Disabled(s.state.Peek().Busy)
		if data.MessageID != "" {
			m.Item("at", "引用消息", func() { s.referenceMessage(data.MessageID) })
			m.Item("network", "查看引用来源", func() { s.showMessageReferences(data.MessageID) })
		}
	})
}

func (s *Store) showTrace(turn string) {
	in, nav := s.target(), s.nav
	in["turn"] = turn
	var trace struct {
		Model, Reason, Totals, Error string
		Steps                        []struct {
			Reason, Usage, Preview, Error string
			Calls                         []string
		}
	}
	s.call("turn.trace", in, &trace, func(err error) {
		if nav != s.nav {
			return
		}
		if err != nil {
			s.fail(err)
			return
		}
		var lines []string
		lines = append(lines, trace.Totals, "结束原因  "+trace.Reason)
		if trace.Error != "" {
			lines = append(lines, trace.Error)
		}
		for i, step := range trace.Steps {
			lines = append(lines, "", fmt.Sprintf("%d  %s  ·  %s", i+1, step.Reason, step.Usage))
			for _, text := range []string{strings.Join(step.Calls, "、"), step.Preview, step.Error} {
				if text != "" {
					lines = append(lines, text)
				}
			}
		}
		s.slashResult.Set(&slashResult{Title: "执行详情", Command: trace.Model, Content: strings.Join(lines, "\n")})
	})
}
