package app

import (
	"fmt"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

type selectionQuote struct {
	owner     ui.Element
	anchor    ui.Element
	messageID string
	text      string
	end       bool
	dismiss   func()
}

type timelineView struct {
	hovered     *ui.Signal[*Row]
	activeQuote *ui.Signal[*selectionQuote]
	scope       activityScope
	s           *Store
	list        *ui.ListElement[*Row, string]
	md          *markdown.Options
	stream      *ui.Memo[stream]
}

func (s *Store) timelineView() {
	view := &timelineView{s: s, hovered: ui.NewSignal[*Row](nil), activeQuote: ui.NewSignal[*selectionQuote](nil), stream: ui.NewMemoFunc(s.stream, stream.equal)}
	ui.ZStack().Style(st.Grow(1), st.MinHeight(0), st.Width(st.Fill)).Children(func() {
		// 字号、字体、代码字体或数学公式开关变化时重建正文样式；切换会话时重建列表，让新会话从末尾开始显示。
		ui.DynamicOn(func() string {
			return fmt.Sprintf("%s|%v|%s|%s|%t", s.session.Get(), kit.FontSize.Get(), kit.FontFamily.Get(), kit.CodeFont.Get(), s.dollarMath.Get())
		}, func(string) {
			view.md = s.markdownOptions(kit.ProseSize(kit.FontSize.Peek()))
			view.list = ui.List(func() []*Row { return view.stream.Get().rows }, func(row *Row) string { return row.Key }, func(row *Row, _ ui.ListRow) { view.row(row) }).
				RowStyle(st.Of(st.Padding(0), st.Width(st.Fill), st.Align(st.Center), st.Direction(st.Vertical))).
				EstimatedRowHeight(72).FollowEnd().Label("对话")
			view.list.Style(st.Width(st.Fill), st.Height(st.Fill), st.PaddingTop(8), st.PaddingBottom(32), st.PaddingRight(s.railInset))
		})
		c, sent := ui.Current(), s.toEnd.Peek()
		type focusTarget struct {
			sourceLocation
			row *Row
		}
		ui.Watch(func() focusTarget {
			location := s.referenceTarget.Get()
			if location.message == "" {
				return focusTarget{}
			}
			return focusTarget{location, sourceRow(s.rows.Get(), location.message)}
		}, func(target, _ focusTarget) {
			if target.row == nil {
				return
			}
			c.After(0, func() {
				if !view.list.Valid() || s.referenceTarget.Peek() != target.sourceLocation || s.nav != target.nav {
					return
				}
				for i, current := range ui.Untrack(view.stream.Get).rows {
					if current == target.row {
						view.list.ScrollTo(i, st.Center)
						c.After(2400*time.Millisecond, func() {
							if s.referenceTarget.Peek() == target.sourceLocation {
								s.referenceTarget.Set(sourceLocation{})
							}
						})
						return
					}
				}
			})
		})
		ui.Watch(s.toEnd.Get, func(now, _ int) {
			if now != sent {
				sent = now
				// 等列表先收下新行，否则只会滚到上一条。
				c.After(0, func() { view.list.ScrollToEnd() })
			}
		})
		view.selectionQuoteBar()
		ui.Show(s.loading, func() {
			// 与 Electron 的加载态一致：静态文字配 connecting 球，不做扫光，也不做退场过渡；
			// 内容到齐后加载提示直接消失，避免和正文叠在一起淡出。
			ui.Row().Style(st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.TextColor(kit.Secondary)).Role(ui.RoleStatus).Children(func() {
				kit.Orb(kit.OrbConnecting, 20)
				ui.Text("正在恢复会话…").Style(kit.Font(13))
			})
		})
		ui.Show(func() bool { return view.list.Valid() && len(s.rows.Get()) > 0 && !view.list.AtEnd() }, func() {
			ui.Column().PassThrough(true).Style(st.Width(st.Fill), st.Height(st.Fill), st.Align(st.Center), st.Justify(st.End), st.PaddingBottom(10), st.PaddingRight(s.railInset)).Children(func() {
				busy := func() bool { return s.state.Get().Busy }
				ui.ButtonBase().Label("回到底部").Tooltip("回到底部").FocusRing(false).Style(
					st.Size(34), st.Radius(17), st.Align(st.Center), st.Justify(st.Center),
					st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.Border),
					st.TextColor(kit.Secondary),
					kit.Lift,
					st.Hover(st.Background(kit.Hover), st.BorderColor(kit.BorderStrong), st.TextColor(kit.Text)),
					st.Pressed(st.Scale(0.93)), kit.FocusRing, kit.Interactive(kit.Quick), kit.PopIn(kit.Base),
				).OnClick(func() { view.list.ScrollToEnd() }).Children(func() {
					ui.Show(busy, func() {
						kit.Orb(kit.OrbSolving, 18)
					}, func() {
						kit.Icon("arrow-down", 16)
					})
				})
			})
		})
	})
}

// rowFrame 的宽度跟随「聊天宽度」设置，两侧各留 16 的内边距。
var rowFrame = st.Of(st.Width(st.Fill), st.MaxWidth(func() float32 { return kit.ReadingWidth() + 32 }), st.Padding(5, 16))

func (v *timelineView) row(row *Row) {
	frame := rowFrame
	if row.Kind == "task" || row.Kind == "work" || row.Kind == "project" {
		frame = st.Of(rowFrame, st.Padding(3, 16))
	}
	if row.Kind == "assistant" {
		frame = st.Of(rowFrame, st.PaddingTop(9))
	}
	if row.Kind == "reply" {
		frame = st.Of(rowFrame, st.PaddingTop(4), st.PaddingBottom(5))
	}
	if row.Kind == "label" {
		frame = st.Of(rowFrame, st.PaddingTop(7), st.PaddingBottom(0))
	}
	if row.Kind == "reactions" {
		frame = st.Of(rowFrame, st.Padding(0, 16))
	}
	container := ui.Column().Style(frame).OnScroll(func(ui.ScrollEvent) bool {
		if q := v.activeQuote.Peek(); q != nil {
			q.dismiss()
		}
		return false
	})
	if row.Kind == "user" || row.Kind == "assistant" {
		container.Style(st.When(func() bool { id := v.s.referenceTarget.Get().message; return id != "" && v.messageID(row) == id }, st.Background(kit.AccentSoft), st.Radius(8)))
	}
	if row.Kind != "user" {
		// 同一条回复的正文、思考和操作栏分别是虚拟列表里的独立行。
		leave := func() {
			if v.hovered.Peek() == row {
				v.hovered.Set(nil)
			}
		}
		container.OnHover(func(inside bool) {
			if inside {
				v.hovered.Set(row)
			} else {
				leave()
			}
		})
		ui.OnCleanup(leave)
	}
	container.Children(func() {
		// 入口放在首行内部而不是单独一行：列表以顶部的行为锚点，补入历史后正在读的消息留在原处。
		ui.Show(func() bool {
			rows := v.stream.Get().rows
			return v.s.hasEarlier.Get() && len(rows) > 0 && rows[0] == row
		}, func() {
			ui.Row().Style(st.Justify(st.Center), st.Padding(2, 0)).Children(func() { kit.Button("显示更早的消息", v.s.ShowEarlier).Disabled(v.s.earlierBusy.Get) })
		})
		plain := ui.Untrack(v.s.viewingMain)
		if plain {
			v.stamp(row)
		}
		switch row.Kind {
		case "user":
			v.user(row)
		case "reactions":
			v.reactionStrip(row)
		case "assistant":
			v.assistant(row)
		case "activity":
			scoped := *v
			scoped.scope.turn = row.data.Peek().Turn
			if plain {
				scoped.quietActivity(row)
			} else {
				scoped.activity(row)
			}
		case "permission":
			v.permission(row)
		case "task":
			if !plain {
				v.s.taskCard(row, nil)
			}
			v.permission(row)
		case "work":
			if row.data.Peek().WorkFollowUp {
				v.s.work.handoff(row)
			} else {
				v.s.work.card(row)
			}
		case "project":
			v.handedProject(row)
		case "note":
			v.note(row)
		case "question":
			v.permission(row)
			v.question(row)
		case "versions":
			ui.Row().Style(st.Align(st.Center), st.Gap(5)).Children(func() { v.versions(row) })
		case "label":
			v.source(row)
		case "reply":
			ui.Row().Style(st.Width(st.Fill)).Children(func() { v.replyTo(row) })
		case "compaction":
			v.compactionRow(row)
		case "notice", "empty", "saved", "steering":
			v.notice(row)
		case "outcome":
			v.notice(row)
			ui.Show(func() bool {
				return !v.s.remote && !v.s.state.Get().Busy && (row.data.Get().CanContinue || row.data.Get().CanRetry || row.data.Get().Settings)
			}, func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Padding(6, 0, 2, 22)).Children(func() {
					ui.Show(func() bool { return row.data.Get().Settings }, func() { kit.Button("检查模型设置", func() { v.s.OpenSettings("模型") }) })
					ui.Show(func() bool { return row.data.Get().CanContinue }, func() { kit.PrimaryButton("继续执行", v.s.Resume) })
					ui.Show(func() bool { return row.data.Get().CanRetry }, func() {
						kit.Button("重试", func() { v.s.Retry(firstOf(row.data.Peek().RetryID, row.data.Peek().MessageID)) })
					})
				})
			})
		case "footer", "files", "actions":
			v.footer(row)
		case "working", "status":
			v.runStatus(row)
		}
	})
}

// streamOptions 让挂载时已有的正文立即出现，只对之后到达的增量做渐显；
// 否则每次切回正在输出的会话，或把它滚回视野，都会从头重播一遍。
func (v *timelineView) streamOptions(row *Row) *markdown.Options {
	if row.done.Peek() {
		return v.md
	}
	options, reveal := v.s.markdownOptions(kit.ProseSize(kit.FontSize.Peek())), &markdown.Reveal{Unit: markdown.AtOnce, Fade: -1}
	options.Reveal = reveal
	ui.Current().After(50*time.Millisecond, func() { *reveal = markdown.DefaultReveal })
	return options
}

// selectedQuoteText 把跨段选中的文字拼成一段引用。
func selectedQuoteText(parts []ui.SelectedText) string {
	lines := make([]string, 0, len(parts))
	for _, part := range parts {
		runes := []rune(part.Text)
		start, end := max(0, min(part.Start, len(runes))), max(0, min(part.End, len(runes)))
		if start < end {
			lines = append(lines, string(runes[start:end]))
		}
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// messageID 取这条消息在运行记录里的编号；正文行本身没有编号时从同一轮的版本或操作行回退。
func (v *timelineView) messageID(row *Row) string {
	if data := row.data.Peek(); data.MessageID != "" {
		return data.MessageID
	}
	turn := row.data.Peek().Turn
	if turn == "" {
		return ""
	}
	for _, other := range v.s.rows.Peek() {
		data := other.data.Peek()
		if data.Turn == turn && data.MessageID != "" && (other.Kind == "actions" || other.Kind == "footer" || other.Kind == "versions" || other.Kind == "assistant") {
			return data.MessageID
		}
	}
	return ""
}

// selectableMessage 给一条消息建立共享选择区，松开选中后在浮层显示引用与复制动作，不撑开正文布局。
func (v *timelineView) selectableMessage(row *Row, end bool, content func()) ui.Element {
	dismissed := ui.NewSignal("")
	var box ui.Element
	clearMine := func() {
		if v.activeQuote == nil {
			return
		}
		if cur := v.activeQuote.Peek(); cur != nil && cur.owner == box {
			v.activeQuote.Set(nil)
		}
	}
	box = ui.Column().Style(st.Width(st.Fill)).Selectable().CopyData(markdown.CopyData).Children(content)
	type selSnap struct {
		focused   bool
		selecting bool
		text      string
		anchor    ui.Element
		mid       string
	}
	ui.Watch(func() selSnap {
		selecting := box.Selecting()
		focused := box.FocusWithin()
		parts := box.SelectedTexts()
		if selecting || !focused || len(parts) == 0 {
			return selSnap{focused: focused, selecting: selecting}
		}
		mid := v.messageID(row)
		if mid == "" {
			return selSnap{focused: focused}
		}
		return selSnap{
			focused: focused,
			text:    selectedQuoteText(parts),
			anchor:  parts[0].Element,
			mid:     mid,
		}
	}, func(snap, prev selSnap) {
		if v.activeQuote == nil {
			return
		}
		if snap.selecting {
			dismissed.Set("")
			clearMine()
			return
		}
		if !snap.focused || snap.text == "" || snap.mid == "" {
			if !snap.focused {
				dismissed.Set("")
			}
			clearMine()
			return
		}
		if snap.text != prev.text {
			dismissed.Set("")
		}
		if snap.text == dismissed.Peek() {
			clearMine()
			return
		}
		v.activeQuote.Set(&selectionQuote{
			owner:     box,
			anchor:    snap.anchor,
			messageID: snap.mid,
			text:      snap.text,
			end:       end,
			dismiss: func() {
				dismissed.Set(snap.text)
				clearMine()
			},
		})
	})
	ui.OnCleanup(clearMine)
	return box
}

// selectionQuoteBar 在选中的文字附近悬浮显示「引用所选文字」与「复制」胶囊，不挤压对话流且不抢夺选区焦点。
func (v *timelineView) selectionQuoteBar() {
	if v.activeQuote == nil {
		return
	}
	c := ui.Current()
	ui.Show(func() bool { return v.activeQuote.Get() != nil }, func() {
		ui.Overlay(func() {
			ui.Shortcut(0, ui.KeyEscape, func() {
				if q := v.activeQuote.Peek(); q != nil {
					q.dismiss()
				}
			})
			ui.Dynamic(func() {
				q := v.activeQuote.Get()
				if q == nil {
					return
				}
				anchor := q.anchor
				if !anchor.Valid() {
					anchor = q.owner
				}
				bounds := anchor.Bounds()
				if bounds.W <= 0 && bounds.H <= 0 {
					bounds = q.owner.Bounds()
				}
				win := c.Size().Get()
				const barW, barH = float32(196), float32(34)
				top := bounds.Y - barH - 8
				if top < titlebarHeight+6 {
					top = bounds.Y + bounds.H + 8
				}
				top = clamp(top, titlebarHeight+6, max(titlebarHeight+6, win.Height-barH-12))
				left := bounds.X
				if q.end {
					left = bounds.X + bounds.W - barW
				}
				left = clamp(left, 12, max(12, win.Width-barW-12))

				actionBtn := st.Of(
					st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Center), st.Gap(5),
					st.Height(26), st.Padding(0, 9), st.Radius(7), kit.Font(12), st.FontWeight(st.Medium),
					st.TextColor(kit.Text), st.Hover(st.Background(kit.Hover)), st.Pressed(st.Scale(0.96)),
					kit.FocusRing, kit.Interactive(kit.Quick),
				)
				ui.Row().KeepFocus().Role(ui.RoleToolbar).Label("选区操作").Material(kit.Glass{}).Style(
					st.Position(st.Absolute), st.Left(left), st.Top(top),
					st.Align(st.Center), st.Gap(2), st.Padding(4), st.Radius(10),
					kit.Float,
					kit.PopIn(kit.Quick),
				).Children(func() {
					if !v.s.remote {
						ui.ButtonBase().KeepFocus().Label("引用所选文字").Tooltip("引用所选文字到输入框").FocusRing(false).OnClick(func() {
							text, mid := q.text, q.messageID
							q.dismiss()
							v.s.quoteMessage(mid, text)
						}).Style(actionBtn).Children(func() {
							kit.Icon("quote", 13).Style(st.TextColor(kit.Accent))
							ui.Text("引用所选文字").Style(st.NoWrap(true))
						})
						ui.Box().Style(st.Width(1), st.Height(14), st.Background(kit.BorderSubtle))
					}
					ui.ButtonBase().KeepFocus().Label("复制所选文字").Tooltip("复制所选文字").FocusRing(false).OnClick(func() {
						c.WriteClipboard(q.text)
						q.dismiss()
					}).Style(actionBtn, st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover))).Children(func() {
						kit.Icon("copy", 13)
						ui.Text("复制").Style(st.NoWrap(true))
					})
				})
			})
		})
	})
}

// bulkToggle 一次展开或收起这一轮的全部执行过程，放在这一轮开头的消息或来源说明旁边。
// 它不随操作栏淡出：图标配上文字，单独一个图标放在末尾容易被忽略。
func (v *timelineView) bulkToggle(row *Row) {
	s := v.s
	if ui.Untrack(s.viewingMain) {
		return
	}
	members := func(rows []*Row, turn string) []*Row {
		var activities []*Row
		for _, other := range rows {
			if (other.Kind == "activity" || other.Kind == "task") && other.data.Peek().Turn == turn {
				activities = append(activities, other)
			}
		}
		return activities
	}
	ui.Show(func() bool {
		d := row.data.Get()
		return d.Turn != "" && !d.Inline && len(members(s.rows.Get(), d.Turn)) != 0
	}, func() {
		open := func() bool { o := row.bulkOpen.Get(); return o != nil && *o }
		label := func() string {
			if open() {
				return "收起全部"
			}
			return "展开全部"
		}
		ui.ButtonBase().Label(label).FocusRing(false).OnClick(func() {
			next := !ui.Untrack(open)
			v.holdPlace(next)
			row.bulkOpen.Set(&next)
			for _, other := range members(s.rows.Peek(), row.data.Peek().Turn) {
				other.bulkOpen.Set(&next)
			}
		}).Style(
			st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(4), st.Height(msgToolSize), st.Padding(0, 7), st.Radius(12), st.NoShrink(true), st.TextColor(kit.Tertiary),
			st.Hover(st.Background(kit.HoverTint), st.TextColor(kit.Text)), kit.FocusRing, kit.Colors(hoverTime),
		).Children(func() {
			kit.IconOf(func() string {
				if open() {
					return "chevrons-down-up"
				}
				return "chevrons-up-down"
			}, 12)
			ui.Text(label).Style(kit.Font(11), st.LineHeight(1.4), st.NoWrap(true))
		})
	})
}

// userBubble 是用户消息的气泡：卡片底色、正文颜色，右上角收成小圆角指向发送方，最宽占八成。
// 浅色下白底贴在浅灰背景上，加一圈发丝线才不会融进去。
var userBubble = st.Of(
	st.Background(kit.Raised), st.TextColor(kit.Text), st.Shadow(st.BoxShadow{Spread: 0.5, Color: bubbleEdge}),
	st.Padding(9, 15), st.Radius(24, 4, 24, 24), st.MaxWidth(st.Percent(80)), kit.Font(kit.SizeProse), st.LineHeight(1.625),
)

var bubbleEdge = st.LightDark(st.RGBA(0, 0, 0, 0.08), st.RGBA(255, 255, 255, 0.05))

// userFloatIn 让刚发出的消息从下方浮入：从低 18、缩到 0.95 处淡入，略冲过头再落定。
var userFloatIn = st.Of(
	ui.Animate(&ui.Transition{Animation: ui.Animation{Spring: ui.SpringOptions{Duration: 450 * time.Millisecond, Bounce: 0.22}}, Opacity: true, Pose: true}),
	st.Enter(st.Opacity(0), st.Y(18), st.Scale(0.95)),
)

func (v *timelineView) user(row *Row) {
	s := v.s
	menuOpen, reactionsOpen := ui.NewSignal(false), ui.NewSignal(false)
	bubble := userBubble
	if row.data.Peek().Pending {
		bubble = st.Of(userBubble, userFloatIn)
	}
	ui.Column().Group().Style(st.Width(st.Fill), st.Align(st.End), st.Gap(5), st.Padding(7, 0, 0, 0)).Children(func() {
		ui.Dynamic(func() {
			if files := row.data.Get().Attachments; len(files) > 0 {
				ui.Row().Style(st.Wrap(true), st.Gap(6), st.Justify(st.End), st.MaxWidth(st.Percent(86))).Children(func() {
					for _, file := range files {
						s.attachmentCard(s.project.Peek(), file, nil)
					}
				})
			}
		})
		ui.Show(func() bool { return row.text.Get() != "" }, func() {
			v.selectableMessage(row, true, func() {
				ui.Row().Style(st.Width(st.Fill), st.Justify(st.End)).Children(func() {
					menu := func(m *ui.Menu) {
						m.Item("复制").OnClick(func() { ui.Current().WriteClipboard(row.text.Peek()) })
						if data := row.data.Peek(); data.MessageID != "" && !s.remote {
							m.Item("引用消息").OnClick(func() { s.referenceMessage(data.MessageID) })
						}
						m.EditItems()
					}
					ui.Show(func() bool { return strings.ContainsAny(row.text.Get(), "[*_`#>$\n") }, func() {
						opts := s.markdownOptions(kit.ProseSize(kit.FontSize.Peek()))
						// 自己写的标题不放大加粗，与正文同字号，气泡里只保留分段和列表。
						for i := range opts.Theme.Headings {
							opts.Theme.Headings[i].Size = 1
						}
						ui.Column().Style(bubble).ContextMenu(menu).Children(func() {
							body := s.newChatDoc()
							body.plainTables = true
							body.document(opts, func(o *markdown.Options) { markdown.View(func() string { return groupHTML(row.text.Get()) }, o) })
						})
					}, func() { ui.Text(row.text).Style(bubble).ContextMenu(menu) })
				})
			})
		})
		ui.Show(func() bool { return !row.data.Get().Pending }, func() {
			v.reactionStrip(row)
		})
		if q := s.quick; q != nil {
			ui.Show(func() bool { return q.attached.Has(row.data.Get().MessageID) }, func() {
				ui.Text("已附带前台上下文").Style(kit.Font(11), st.TextColor(kit.Tertiary))
			})
		}
		// 操作栏：发送时间和各个动作悬停时淡入，「展开全部」常驻在末尾。
		ui.Row().Style(st.Align(st.Center), st.Justify(st.End), st.Gap(3), st.Padding(0, 6)).Children(func() {
			ui.Show(func() bool {
				data := row.data.Get()
				return data.MessageID != "" && !data.Inline && !data.Pending && data.Delivery == ""
			}, func() {
				keepShown := func() bool { return menuOpen.Get() || reactionsOpen.Get() }
				ui.Row().Role(ui.RoleGroup).Label("消息工具栏").Style(
					st.Align(st.Center), st.Gap(3),
					st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)),
					st.When(keepShown, st.Opacity(1)), hoverFade,
				).Children(func() {
					msgTime(row, func() string { return fullTime(row.data.Get().Time) })
					v.reactionMenu(row, reactionsOpen)
					copyButton("复制消息", row.text.Peek)
					ui.Show(func() bool { return row.data.Get().RetryID != "" && s.canRewrite() }, func() {
						msgIconButton("refresh", "重新生成此消息的回复", func() { s.Retry(row.data.Peek().RetryID) })
					})
					ui.Show(func() bool { data := row.data.Get(); return !data.Pending && data.Delivery == "" && s.canEdit() }, func() {
						msgIconButton("edit", "编辑消息", func() {
							data := row.data.Peek()
							s.EditMessage(data.MessageID, row.text.Peek(), data.Attachments)
						})
					})
					v.userMenu(row, menuOpen)
				})
			})
			ui.Show(func() bool { data := row.data.Get(); return data.Pending || data.Delivery != "" }, func() {
				ui.Text(func() string {
					switch data := row.data.Get(); {
					case data.Pending:
						return "正在发送…"
					case data.Delivery == "steer":
						return "插话"
					}
					return "排队后发送"
				}).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.Padding(0, 3))
			})
			v.bulkToggle(row)
		})
	})
}

// runStatus 渲染带 3D 思考球与扫光文字的运行态指示行。
func (v *timelineView) runStatus(row *Row) {
	suppressed := func() bool { return row.data.Get().Suppressed }
	following := func() bool { return row.data.Get().Following }
	orbState := func() string { return firstOf(row.data.Get().Orb, kit.OrbSolving) }
	label := func() string { return firstOf(row.text.Get(), "思考中") }
	ui.Show(func() bool { return !suppressed() }, func() {
		ui.Row().Role(ui.RoleStatus).Style(
			st.Align(st.Center), st.Gap(8), st.When(following, st.Gap(10)), st.Padding(4, 0),
			kit.FadeRise(kit.Base, 4),
		).Children(func() {
			ui.Show(following, func() {
				kit.ThinkingOrb(orbState, 20, suppressed)
			}, func() {
				kit.ThinkingOrb(orbState, 16, suppressed)
			})
			kit.Shimmer(label, kit.Font(kit.SizeBody), st.When(following, st.FontWeight(st.Medium)), st.SingleLine(true), st.MinWidth(0))
		})
	}, func() {
		// 正文输出时留出操作栏的高度，回合结束换成操作栏时正文不会往上跳。
		ui.Column().Style(st.Height(msgToolSize + 14))
	})
}

func chevron(open func() bool) {
	kit.Chevron90(open, 13).Style(st.TextColor(kit.Tertiary))
}

// holdPlace 让正在看的位置留在原处，不跟着列表末尾滚动。
// HoldPlace 只管下一次排版，而内容是逐帧撑开的，刚开始还没超出底部时列表又会跟随末尾，所以展开期间每帧都要保持，直到末尾移出画面。
func (v *timelineView) holdPlace(opening bool) {
	list := v.list
	if list == nil {
		return
	}
	list.HoldPlace()
	if !opening {
		return
	}
	const frame = 8 * time.Millisecond
	c, left := ui.Current(), kit.UnfoldTime
	var hold func()
	hold = func() {
		if left -= frame; left <= 0 || !list.Valid() || !ui.Untrack(list.AtEnd) {
			return
		}
		list.HoldPlace()
		c.After(frame, hold)
	}
	c.After(frame, hold)
}

// toggle 展开或收起内容，并让点击的那一行留在原处。
func (v *timelineView) toggle(key string) {
	v.holdPlace(!v.s.expanded.PeekHas(key))
	if v.s.expanded.PeekHas(key) {
		v.s.expanded.Delete(key)
	} else {
		v.s.expanded.Add(key)
	}
}

// autoExpandedTools 是「自动」模式下执行时直接显示输出或改动的工具。
var autoExpandedTools = []string{"Bash", "Edit", "Write", "apply_patch"}

// expandsByItself 决定执行中的一步是否自动展开：正在执行和最新的一步展开，下一步开始后收成一行；
// 没有成功的一步一直展开，直到同类步骤成功。
func (v *timelineView) expandsByItself(d RowData, id string) bool {
	mode := v.s.toolDetailExpansion.Get()
	at := slices.IndexFunc(d.Items, func(item ActivityItem) bool { return item.ID == id })
	if !d.Live || at < 0 || d.Items[at].Status == "waiting" {
		return false
	}
	if mode != "auto" {
		return mode == "always"
	}
	item := d.Items[at]
	return slices.Contains(autoExpandedTools, item.Type) && (item.Running || at == len(d.Items)-1 || unresolvedFailure(d, at))
}

// itemOpen 返回一步是否展开，以及切换它的动作。用户点过之后以用户的选择为准。
func (v *timelineView) itemOpen(key string, byItself func() bool) (open func() bool, toggle func()) {
	open = func() bool {
		if v.s.expanded.Has(key + "#closed") {
			return false
		}
		return v.s.expanded.Has(key) || byItself()
	}
	return open, func() {
		wasOpen := ui.Untrack(open)
		v.holdPlace(!wasOpen)
		v.s.expanded.Delete(key)
		v.s.expanded.Delete(key + "#closed")
		if wasOpen {
			v.s.expanded.Add(key + "#closed")
		} else {
			v.s.expanded.Add(key)
		}
	}
}

var stepLook = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(7), st.Width(st.Fill), st.MinWidth(0), st.MinHeight(stepSize), st.Padding(3, 0), st.Radius(5),
	kit.FocusRing, kit.Font(13),
)

// stepChevron 平时隐藏，指到这一步、键盘聚焦或已展开时出现。
func stepChevron(open func() bool) {
	kit.Chevron180(open, 13).Style(st.TextColor(kit.Tertiary), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), st.When(open, st.Opacity(1)))
}

func (v *timelineView) activityItem(row *Row, id string) {
	item := ui.NewMemo(func() ActivityItem { return activityByID(row, id) })
	if item.Peek().Type == "reasoning" {
		v.thinking(row, item)
		return
	}
	open, toggle := v.itemOpen(v.itemKey(row, id), func() bool { return v.expandsByItself(row.data.Get(), id) })
	running := func() bool { return item.Get().Running }
	waiting := func() bool { return item.Get().Status == "waiting" && awaitsApproval(row.data.Get(), id) }
	ui.Column().Style(st.Width(st.Fill), st.MinWidth(0)).Children(func() {
		ui.ButtonBase().Group().Label(func() string { return itemLabel(item.Get()) }).Expanded(open).FocusRing(false).OnClick(toggle).Style(stepLook).Children(func() {
			kit.Roll(func() string { return item.Get().Verb }, st.TextColor(kit.Fade(kit.Text, 0.88))).Style(st.NoShrink(true))
			ui.Text(func() string { return item.Get().Object }).TruncateMiddle().Tooltip(func() string { return item.Get().Object }).Style(
				st.TextColor(kit.Tertiary), st.GroupHover(st.TextColor(kit.Secondary)), kit.Colors(120*time.Millisecond), st.SingleLine(true), st.MinWidth(0), st.Grow(1))
			change := func(count func() int, sign string, color st.Color) {
				ui.Show(func() bool { return count() > 0 }, func() {
					ui.Text(func() string { return fmt.Sprintf("%s%d", sign, count()) }).Style(kit.Font(12), kit.Mono, kit.Tabular, st.NoShrink(true), st.NoWrap(true), st.TextColor(kit.Fade(color, 0.8)), kit.FadeRise(kit.Base, 4))
				})
			}
			change(func() int { return item.Get().Plus }, "+", kit.Green)
			change(func() int { return item.Get().Minus }, "−", kit.Red)
			ui.Show(func() bool { return waiting() || showToolStatus(item.Get()) }, func() {
				ui.Text(func() string {
					if waiting() {
						return "等你同意"
					}
					return toolStatusLabel(item.Get().Status)
				}).Style(kit.Font(12), st.NoShrink(true), st.NoWrap(true), st.TextColor(kit.Tertiary), st.When(waiting, st.TextColor(kit.Amber)), kit.FadeRise(kit.Base, 4))
			})
			ui.Show(func() bool { return !running() && item.Get().Duration != "" }, func() {
				ui.Text(func() string { return item.Get().Duration }).Style(kit.Font(12), kit.Tabular, st.NoShrink(true), st.NoWrap(true), st.TextColor(kit.Tertiary), kit.FadeRise(kit.Base, 4))
			})
			stepChevron(open)
		})
		kit.Reveal(open, func() { v.itemDetail(item) })
	})
}

// thinkingPreview 是收起的思考显示的第一行，去掉行首的标题和强调符号。
func thinkingPreview(text string) string {
	for line := range strings.Lines(text) {
		if line = strings.ReplaceAll(strings.TrimLeft(strings.TrimSpace(line), "#>- "), "**", ""); line != "" {
			return line
		}
	}
	return ""
}

func (v *timelineView) thinking(row *Row, item *ui.Memo[ActivityItem]) {
	id := item.Peek().ID
	last := func() bool { d := row.data.Get(); return len(d.Items) > 0 && d.Items[len(d.Items)-1].ID == id }
	// 组头已在展示“思考中”，不在末尾的实时思考段重复标题。
	showLabel := func() bool {
		d := row.data.Get()
		return !isThinkingOnly(d) && !(d.Live && item.Get().Running && last())
	}
	// 执行中，想完的一段在下一步开始后收成一行；整组结束后再展开时显示全文。
	folds := func() bool {
		bulk := row.bulkOpen.Get()
		return showLabel() && row.data.Get().Live && !item.Get().Running && !last() && (bulk == nil || !*bulk)
	}
	open, toggle := v.itemOpen(v.itemKey(row, id), func() bool { return !folds() })
	ui.Column().Style(st.Width(st.Fill), st.MinWidth(0), st.When(func() bool { return !showLabel() }, st.PaddingTop(4))).Children(func() {
		ui.Show(showLabel, func() {
			ui.ButtonBase().Group().Label("已思考").Expanded(open).FocusRing(false).OnClick(toggle).Style(stepLook).Children(func() {
				ui.Text("已思考").Style(st.NoShrink(true), st.TextColor(kit.Fade(kit.Text, 0.88)))
				ui.Show(func() bool { return item.Get().Duration != "" }, func() {
					ui.Text(func() string { return item.Get().Duration }).Style(kit.Tabular, st.NoShrink(true), st.TextColor(kit.Tertiary))
				})
				ui.Row().Style(kit.Grow).Children(func() {
					ui.Show(func() bool { return !open() }, func() {
						ui.Text(func() string { return thinkingPreview(item.Get().Object) }).Style(st.SingleLine(true), st.MinWidth(0), st.TextColor(kit.Tertiary), kit.FadeRise(kit.Base, 2))
					})
				})
				stepChevron(open)
			})
		})
		kit.Reveal(open, func() {
			ui.Column().Style(st.Width(st.Fill), st.PaddingBottom(6)).Children(func() { v.thinkingBody(item) })
		})
	})
}

func (v *timelineView) thinkingBody(item *ui.Memo[ActivityItem]) {
	// 时间线只带开头一段，长思考显示时再读全文，读到之前先显示开头。
	full := ui.NewSignal[*detail](nil)
	ui.Watch(func() string {
		if item := item.Get(); item.Truncated {
			return item.Revision
		}
		return ""
	}, func(revision, _ string) {
		if revision != "" {
			full.Set(v.loadedDetail(item))
		}
	})
	ui.Show(func() bool { entry := full.Get(); return entry != nil && entry.failed() }, func() { v.detailFailure(full.Peek(), item) }, func() {
		v.thinkingMarkdown(ui.NewMemo(func() string {
			if entry := full.Get(); entry != nil {
				if value := entry.value.Get(); len(value.Sections) > 0 {
					return value.Sections[0].Text
				}
			}
			return item.Get().Object
		}), func() bool { return !item.Get().Running })
	})
}

func (v *timelineView) thinkingMarkdown(content *ui.Memo[string], done func() bool) {
	s := v.s
	opts := s.markdownOptions(kit.FontSize.Peek())
	opts.Theme.Text, opts.Theme.Strong = kit.Tertiary, kit.Secondary
	opts.Theme.LineHeight, opts.Theme.BlockSpacing = 1.55, 0.35
	for i := range opts.Theme.Headings {
		opts.Theme.Headings[i].Size = 1
		opts.Theme.Headings[i].Color = kit.Secondary
		opts.Theme.Headings[i].Top = 0.7
		opts.Theme.Headings[i].Bottom = 0.25
	}
	ui.Column().Role(ui.RoleGroup).Label("思考正文").Selectable().CopyData(markdown.CopyData).Style(st.Width(st.Fill)).Children(func() {
		ui.DynamicOn(done, func(done bool) {
			if done {
				ui.Dynamic(func() { s.markdownView(content.Get(), opts) })
				return
			}
			// 边写边追加，不重排已经显示的内容。
			opts.Reveal = &markdown.Reveal{Unit: markdown.AtOnce, Fade: -1}
			s.newChatDoc().stream(opts, func() bool { return true }, func(o *markdown.Options) { markdown.Stream(content, false, o) })
		})
	})
}

func showToolStatus(item ActivityItem) bool {
	return !item.Running && item.Status != "" && item.Status != "success" && item.Status != "completed" && item.Status != "failed"
}

var toolStatuses = map[string]string{"success": "成功", "failed": "失败", "denied": "已拒绝", "cancelled": "已取消", "aborted": "已中止", "skipped": "已跳过", "unknown": "结果未知", "waiting": "等待中", "running": "进行中"}

func toolStatusLabel(status string) string { return firstOf(toolStatuses[status], status) }

func itemLabel(item ActivityItem) string {
	label := strings.TrimSpace(item.Verb + " " + item.Object)
	if showToolStatus(item) {
		label += "，" + toolStatusLabel(item.Status)
	} else if item.Running {
		label += "，进行中"
	}
	return label
}

// loadedDetail 读取一项的详情，内容到达或失败时让点击的那一行留在原处。
func (v *timelineView) loadedDetail(item *ui.Memo[ActivityItem]) *detail {
	entry := v.s.itemDetail(v.scope, item.Peek())
	ui.Watch(entry.state.Get, func(now, before string) {
		if now != before && now != "loading" {
			v.holdPlace(true)
		}
	})
	return entry
}

func (v *timelineView) detailFailure(entry *detail, item *ui.Memo[ActivityItem]) {
	ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
		ui.Text(entry.state).Style(kit.Font(12), st.TextColor(kit.Red))
		kit.Button("重试", func() {
			entry.state.Set("loading")
			v.s.loadDetail(v.scope, entry, item.Peek())
		})
	})
}

// detailPart 是详情里的一段。内容没变的部分在更新时保持不动。
type detailPart struct {
	DetailSection
	index   int
	heading bool
}

func detailParts(value ItemDetail) []detailPart {
	parts := make([]detailPart, len(value.Sections))
	for i, section := range value.Sections {
		parts[i] = detailPart{section, i, section.Kind == "parameters" && (i == 0 || value.Sections[i-1].Kind != "parameters")}
	}
	return parts
}

func (v *timelineView) itemDetail(item *ui.Memo[ActivityItem]) {
	entry := v.loadedDetail(item)
	ui.Watch(func() string { return item.Get().Revision }, func(string, string) { v.s.itemDetail(v.scope, item.Peek()) })
	waiting := func(text string) {
		ui.Row().Role(ui.RoleStatus).Style(st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary)).Children(func() {
			kit.Ring(12, 1.5, kit.Tertiary, kit.Border, 800*time.Millisecond)
			ui.Text(text).Style(kit.Font(12))
		})
	}
	output := &outputFollow{}
	ui.Column().Style(st.Width(st.Fill), st.Gap(8), st.Padding(4, 0, 10, 0)).Children(func() {
		ui.DynamicOn(entry.state.Get, func(state string) {
			if state == "loading" {
				waiting("正在读取…")
				return
			}
			if state != "ready" {
				v.detailFailure(entry, item)
				return
			}
			ui.Show(func() bool { return entry.value.Get().Error != "" }, func() {
				ui.Text(func() string { return entry.value.Get().Error }).Selectable().Style(kit.Font(12), st.TextColor(kit.Red))
			})
			ui.Show(func() bool { value := entry.value.Get(); return value.Error == "" && len(value.Sections) == 0 }, func() {
				ui.Show(func() bool { return item.Get().Running }, func() { waiting("等待输出…") }, func() {
					ui.Text("没有更多内容").Style(kit.Font(12), st.TextColor(kit.Tertiary))
				})
			})
			ui.For(func() []detailPart { return detailParts(entry.value.Get()) }, func(part detailPart) int { return part.index }, func(part detailPart) {
				if part.heading {
					ui.Text("参数").Style(kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
				}
				v.section(item.Peek().ID, part.DetailSection, output)
			})
		})
	})
}

func (v *timelineView) section(id string, section DetailSection, output *outputFollow) {
	s := v.s
	if section.Script != nil {
		v.scriptDetails(id, *section.Script)
		return
	}
	if section.Scalar {
		ui.Row().Style(st.Gap(16), st.Align(st.Start), kit.Font(12), st.MinWidth(0)).Children(func() {
			if section.Title != "" {
				ui.Text(section.Title).Style(st.MaxWidth(st.Percent(40)), st.TextColor(kit.Tertiary))
			}
			ui.Text(section.Text).PreserveSpaces().Selectable().Style(kit.Grow, kit.Mono)
		})
		return
	}
	if section.Kind == "markdown" {
		s.markdownView(section.Text, v.md)
		return
	}
	if section.Kind == "search" && section.Target == "" && section.Query != "" {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.TextColor(kit.Tertiary), kit.Font(12)).Children(func() {
			kit.Icon("search", 14)
			ui.Text(section.Query).Selectable().Style(kit.Grow, st.TextColor(kit.Text), st.FontWeight(st.Medium))
			ui.Text(section.Title).Style(st.NoShrink(true), kit.Tabular)
		})
		return
	}
	if section.Kind == "search" && section.Target != "" {
		ui.ButtonBase().Label(section.Title).Tooltip(section.Target).Style(listRow).OnClick(func() { s.openLink(section.Target) }).Children(func() {
			kit.Icon("arrow-up-right", 14)
			ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Baseline), st.Gap(8)).Children(func() {
					ui.Text(section.Title).Style(kit.Grow, st.TextColor(kit.Accent), st.SingleLine(true))
					if address, err := url.Parse(section.Target); err == nil {
						ui.Text(strings.TrimPrefix(address.Hostname(), "www.")).Style(kit.Font(11), st.NoShrink(true), st.TextColor(kit.Tertiary))
					}
				})
				if section.Text != "" {
					ui.Text(section.Text).Style(kit.Font(12), st.MaxLines(3), st.TextColor(kit.Secondary))
				}
			})
		})
		return
	}
	if section.Kind == "note" {
		ui.Text(section.Text).Selectable().Style(kit.Font(12), st.TextColor(kit.Secondary))
		return
	}
	if section.Text != "" && section.Diff == nil && section.Kind != "diff" {
		v.codeSection(id, section, output)
		return
	}
	ui.Column().Group().Style(st.Gap(6), st.When(section.Kind == "command", st.MarginTop(12), st.Gap(8))).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			title := section.Title
			if section.Truncated {
				title += "（内容过长，仅显示一部分）"
			}
			if path, ok := s.localPath(section.Target); section.Kind == "file" && ok {
				kit.FilledIconButton("file", 22, 14, "预览 "+path, func() { s.PreviewFile(path) })
			}
			ui.Text(title).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true), st.MinWidth(0), st.Grow(1))
			if change := section.Diff; change != nil {
				s.diffFiles(change.Files)
				ui.Text(fmt.Sprintf("+%d", change.Additions)).Style(kit.Font(11), st.TextColor(kit.Green))
				ui.Text(fmt.Sprintf("−%d", change.Deletions)).Style(kit.Font(11), st.TextColor(kit.Red))
			}
			if section.Text == "" {
				return
			}
			showCopy := st.Of(st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)))
			kit.FilledIconButton("copy", 22, 14, "复制"+section.Title, func() { ui.Current().WriteClipboard(section.Text) }).Style(showCopy)
		})
		if section.Text != "" {
			if section.Diff != nil {
				ui.Show(s.showEditDiffPreview.Get, func() {
					diffBlock(section.Text, section.Diff.Marks, firstOf(append(section.Diff.Files, section.Target)...), 340)
				})
				return
			}
			s.codeBlock(section.Text, section.Kind == "diff", "", 340)
		}
	})
}

// diffFiles 列出补丁涉及的文件，项目内的可以点开预览。
func (s *Store) diffFiles(files []string) {
	shown := files[:min(2, len(files))]
	for _, name := range shown {
		label := ui.Text(filepath.Base(name)).Style(kit.Font(11), kit.Mono, st.TextColor(kit.Secondary), st.NoWrap(true))
		if target, ok := s.localPath(name); ok {
			label.Role(ui.RoleButton).Label("预览 "+target).Tooltip(target).Focusable().OnClick(func() { s.PreviewFile(target) }).Style(st.Radius(4), st.Hover(st.TextColor(kit.Accent)), kit.FocusRing)
		}
	}
	if rest := files[len(shown):]; len(rest) > 0 {
		label := fmt.Sprintf("另 %d 个文件", len(rest))
		more := ui.ButtonBase().Label(label).Style(kit.Font(11), st.Radius(4), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Accent)), kit.FocusRing).Children(func() { ui.Text(label).Style(st.NoWrap(true)) })
		kit.DropMenu(more, ui.NewSignal(false), kit.MenuOption{Label: "其余文件", Width: 320}, func(m *kit.Menu) {
			for _, name := range rest {
				target, ok := s.localPath(name)
				m.Item("file", name, func() { s.PreviewFile(target) }).Tooltip(name).Disabled(!ok)
			}
		})
	}
}

// codeSection 显示参数、命令输出、文件内容和结果这类文本块：
// 上方一行标签，下方是带语法高亮的代码框（参数用虚线框，命令输出没有展开时只给 10 行，错误用红框折行）。
func (v *timelineView) codeSection(id string, section DetailSection, output *outputFollow) {
	s := v.s
	command, parameter := section.Kind == "command", section.Kind == "parameters"
	failed := section.Kind == "error" || section.Title == "错误"
	ui.Column().Group().Style(st.Gap(6), st.When(command, st.MarginTop(12), st.Gap(8)), st.MinWidth(0)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.MinWidth(0)).Children(func() {
			if path, ok := s.localPath(section.Target); section.Kind == "file" && ok {
				kit.FilledIconButton("file", 22, 14, "预览 "+path, func() { s.PreviewFile(path) })
			}
			if command && section.Status != "" {
				ui.Text("结果").Style(kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
				executionStatus(section.Status)
			}
			title := section.Title
			if section.Truncated {
				title += "（内容过长，仅显示一部分）"
			}
			label := ui.Text(title).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true), st.MinWidth(0), st.Grow(1))
			if parameter {
				label.Style(kit.Mono, kit.Font(12), st.TextColor(kit.Fade(kit.Tertiary, 0.7)))
			} else if failed {
				label.Style(st.TextColor(kit.Red))
			}
		})
		opts := toolCodeOpts{
			Text: section.Text, Language: section.Language, Target: section.Target,
			GroupLabel: section.Title, CopyLabel: "复制" + section.Title,
			MaxHeight: 340, Dashed: parameter, IsError: failed, Wrap: failed,
		}
		if !command {
			s.toolCodeBlock(opts)
			return
		}
		if output.live = output.live || section.Running; output.live {
			opts.Follow = output
		}
		opts.GroupLabel = "命令正文"
		opts.ExpandKey = v.scope.key(id) + "#out"
		if section.Truncated {
			opts.CopyLabel = "复制完整命令输出"
			opts.OnCopy = func() {
				c := ui.Current()
				var output struct{ Text string }
				s.call("item.output", v.scope.request(s, id), &output, func(err error) {
					if err != nil {
						s.fail(err)
						return
					}
					c.WriteClipboard(output.Text)
				})
			}
		}
		if section.Command == "" {
			s.commandOutputBlock(opts)
			return
		}
		ui.Column().Style(st.Width(st.Fill), st.MinWidth(0), st.Background(kit.Fade(kit.Soft, 0.4)), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(8), st.Overflow(st.Clip)).Children(func() {
			s.toolCodeBlock(toolCodeOpts{Text: section.Command, Language: "bash", GroupLabel: "命令", CopyLabel: "复制命令", Wrap: true, Bare: true})
			ui.Box().Style(st.Height(1), st.Width(st.Fill), st.Background(kit.Border))
			opts.Bare = true
			s.commandOutputBlock(opts)
		})
	})
}

// codeBlock 显示只读文本。只排版视口内的行，几十万字的输出也不会卡住界面。
func (s *Store) codeBlock(text string, diff bool, filename string, maxHeight float32) ui.Element {
	if diff {
		return diffBlock(text, "", filename, maxHeight)
	}
	size, _, height, box := codeDimensions(text, maxHeight)
	if filename == "" && len(text) <= 8192 {
		return ui.ScrollView().Style(box, st.MaxHeight(maxHeight), st.Padding(8, 12)).Children(func() {
			ui.Text(text).Selectable().PreserveSpaces().Style(st.Width(st.Fill), kit.Mono, st.FontSize(size), st.LineHeight(codeBlockLineRatio), st.TextColor(kit.Text))
		})
	}
	buffer := editor.NewBuffer(text)
	if filename != "" {
		buffer.SetLanguage(editor.LanguageFor(filename))
	}
	state := &editor.State{
		Buffer: buffer, ReadOnly: true, Font: editor.Font{Family: ui.Untrack(kit.MonoStack), Size: size}, LineHeight: codeBlockLineRatio, NoActiveLine: true, NoFolding: true, NoStickyScroll: true,
		NoScrollPastEnd: true, NoIndentGuides: true, NoInputMethod: true, NoDefinitionClick: true, NoDefinitionLink: true,
		Theme: &editor.Theme{Background: kit.Code, Text: kit.Text},
	}
	return ui.Column().Style(box, st.Height(height), st.Padding(8, 4)).Children(func() {
		editor.View(state).Style(st.Grow(1), st.Width(st.Fill))
	})
}

func codeDimensions(text string, maxHeight float32) (float32, float32, float32, st.Attr) {
	size := max(10, kit.SizeSmall*(kit.FontSize.Peek()/kit.DefaultFontSize))
	lineHeight := size * 1.55
	lines := strings.Count(strings.TrimRight(text, "\n"), "\n") + 1
	height := min(float32(lines)*lineHeight+16, maxHeight)
	box := st.Of(st.Width(st.Fill), st.Radius(10), st.Background(kit.Code), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Overflow(st.Clip))
	return size, lineHeight, height, box
}

func (v *timelineView) replyTo(row *Row) {
	label := func() string { return "回复自「" + row.text.Get() + "」" }
	ui.ButtonBase().Label(label).Tooltip(row.text.Get).Disabled(func() bool { return row.data.Get().ReplyTo == "" }).
		Style(st.AlignSelf(st.Start), st.MaxWidth(st.Fill), st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(4),
			kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Secondary))).
		OnClick(func() {
			s := v.s
			s.openSource(s.project.Peek(), s.session.Peek(), row.data.Peek().ReplyTo)
		}).Children(func() {
		kit.Icon("corner-down-right", 12)
		ui.Text(label).Style(st.MinWidth(0), st.SingleLine(true))
	})
}

func (v *timelineView) notice(row *Row) {
	tone := func() st.Color {
		switch row.data.Get().Tone {
		case "error":
			return kit.Red
		case "warning":
			return kit.Amber
		}
		return kit.Tertiary
	}
	ui.Row().Role(ui.RoleGroup).Style(st.Gap(8), st.Align(st.Start), st.Padding(2, 0)).Children(func() {
		kit.IconOf(func() string {
			if row.data.Get().Tone == "info" {
				return "info"
			}
			return "circle-alert"
		}, 14).Style(st.MarginTop(3), st.TextColor(tone))
		ui.Column().Style(st.Gap(2), st.Grow(1), st.MinWidth(0)).Children(func() {
			ui.Show(func() bool { return row.data.Get().Title != "" }, func() {
				ui.Text(func() string { return row.data.Get().Title }).Style(st.TextColor(tone), st.FontWeight(st.Medium))
			})
			ui.Show(func() bool { return row.text.Get() != "" }, func() {
				ui.Text(row.text).Selectable().Style(kit.Font(12), st.TextColor(kit.Secondary))
			})
		})
	})
}

func (v *timelineView) versions(row *Row) {
	ui.Show(func() bool { d := row.data.Get(); return d.Version != nil && d.Version.Count > 1 && d.MessageID != "" }, func() {
		change := func(direction string) {
			v.s.historyAction("message.version", row.data.Peek().MessageID, params{"direction": direction})
		}
		msgIconButton("arrow-left", "上一版回复", func() { change("prev") }).Disabled(func() bool {
			version := row.data.Get().Version
			return version == nil || version.Index <= 0 || !v.s.canRewrite()
		})
		ui.Text(func() string {
			if version := row.data.Get().Version; version != nil {
				return fmt.Sprintf("%d / %d", version.Index+1, version.Count)
			}
			return ""
		}).Style(kit.Font(11), kit.Tabular, st.TextColor(kit.Tertiary))
		msgIconButton("arrow-right", "下一版回复", func() { change("next") }).Disabled(func() bool {
			version := row.data.Get().Version
			return version == nil || version.Index+1 >= version.Count || !v.s.canRewrite()
		})
	})
}

func (v *timelineView) footer(row *Row) {
	s := v.s
	ui.Column().Group().Style(st.Gap(8), st.PaddingBottom(14), st.When(func() bool { return row.data.Get().Notice }, st.PaddingBottom(0))).Children(func() {
		ui.Dynamic(func() {
			if files := row.data.Get().Files; len(files) > 0 && !s.viewingMain() {
				v.fileGroup(row, files)
			}
		})
		if row.Kind == "files" {
			return
		}
		ui.Show(func() bool {
			text, before := s.workedFor(row.data.Get().Turn)
			return text != "" && before == "" && !s.viewingMain()
		}, func() {
			workedDivider(func() string { text, _ := s.workedFor(row.data.Get().Turn); return text })
		})
		menuOpen, reactionsOpen, memories := ui.NewSignal(false), ui.NewSignal(false), newHoverMenu()
		visible := func() bool {
			hovered := v.hovered.Get()
			return menuOpen.Get() || memories.open.Get() || reactionsOpen.Get() || s.speakingKey.Get() == row.Key ||
				(hovered != nil && hovered.data.Get().Turn == row.data.Get().Turn)
		}
		tip := func() string {
			data := row.data.Get()
			lines := []string{fullTime(data.Time), data.Model}
			if !strings.HasPrefix(data.Duration, workedPrefix) {
				lines = append(lines, data.Duration)
			}
			if s.showTokens.Get() {
				lines = append(lines, data.Tokens)
			}
			return strings.Join(slices.DeleteFunc(lines, func(line string) bool { return line == "" }), "\n")
		}
		// 按钮顺序与 Electron 对齐：表情回应 → 复制 → 朗读 → 重新生成 → 版本切换 → 更多，发送时间在最后。
		// 整行左移半个按钮的空白，让第一个图标与正文左缘对齐；悬停这一轮的任意一行时淡入。
		ui.Row().Role(ui.RoleGroup).Label("回复工具栏").Style(st.Align(st.Center), st.Gap(3), st.Wrap(true), st.MinWidth(0), st.MinHeight(msgToolSize), st.MarginLeft(-(msgToolSize-msgToolIcon)/2),
			st.Opacity(0), st.When(visible, st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), hoverFade).Children(func() {
			ui.Show(func() bool { return row.data.Get().MessageID != "" }, func() {
				v.reactionMenu(row, reactionsOpen)
			})
			copyButton("复制回复", func() string { return s.turnText(row.data.Peek().Turn) })
			v.speakButton(row)
			ui.Show(func() bool { return row.data.Get().CanRetry && s.canRewrite() }, func() {
				msgIconButton("refresh", "重新生成", func() { s.Retry(firstOf(row.data.Peek().RetryID, row.data.Peek().MessageID)) })
			})
			v.versions(row)
			v.memoryButton(row, memories)
			v.replyMenu(row, menuOpen)
			ui.Show(func() bool { return !row.data.Get().Notice }, func() { msgTime(row, tip) })
		})
	})
}

// workedPrefix 是一轮总用时的开头；只有 LLM 用时的旧记录不算一轮完成，放进时间的提示里。
const workedPrefix = "Worked for "

// workedFor 返回这一轮的总用时，以及它画在哪一行之前：先有思考或工具调用、最后以正文收尾时，
// 画在最后一段正文之前，把过程和答案分开；只有正文或以工具收尾时 before 为空，画在操作栏上方。
// 只订阅同一轮操作栏的数据，其他行的流式更新不会让它重算。
func (s *Store) workedFor(turn string) (text, before string) {
	if turn == "" {
		return "", ""
	}
	// answer 是最后一次思考或工具调用之后的第一段正文。
	worked, answer := false, ""
	for _, other := range s.rows.Get() {
		if other.data.Peek().Turn != turn {
			continue
		}
		switch other.Kind {
		case "activity", "task", "work":
			worked, answer = true, ""
		case "assistant":
			if answer == "" {
				answer = other.Key
			}
		case "footer", "actions":
			if duration := other.data.Get().Duration; strings.HasPrefix(duration, workedPrefix) {
				text = duration
			}
		}
	}
	if worked {
		before = answer
	}
	return text, before
}

// workedDivider 是一轮完成时的分隔：两侧发丝线，中间是用时。
func workedDivider(text func() string) {
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.Margin(4, 0)).Children(func() {
		rule := func() {
			ui.Box().Style(st.Grow(1), st.Basis(0), st.Height(1), st.Background(kit.Fade(kit.Border, 0.6)))
		}
		rule()
		ui.Text(text).Style(kit.Font(11), kit.Tabular, st.LineHeight(1.4), st.TextColor(kit.Tertiary), st.NoShrink(true), st.NoWrap(true))
		rule()
	})
}

const maxFileCards = 4

// fileGroup 列出一轮改动的文件，标题行可以收起。
func (v *timelineView) fileGroup(row *Row, files []ChangedFile) {
	s := v.s
	key := v.scope.key(row.Key + "#files")
	open := func() bool { return !s.expanded.Has(key) }
	title := fmt.Sprintf("%d 个文件已更改", len(files))
	add, del := 0, 0
	for _, file := range files {
		add, del = add+file.Add, del+file.Del
	}
	ui.Column().Role(ui.RoleGroup).Label(title).Style(
		st.Width(st.Fill), st.MinWidth(0), st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), st.Overflow(st.Clip), kit.FadeRise(kit.Base, 4),
	).Children(func() {
		ui.ButtonBase().Label(func() string {
			if open() {
				return "收起改动文件"
			}
			return "展开改动文件"
		}).Expanded(open).FocusRing(false).OnClick(func() { v.toggle(key) }).Style(
			st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Width(st.Fill), st.MinHeight(34), st.Padding(6, 12),
			st.Hover(st.Background(kit.Fade(kit.Soft, 0.6))), st.FocusVisible(st.Background(kit.Soft)), kit.Colors(120*time.Millisecond),
		).Children(func() {
			kit.Chevron90(open, 13).Style(st.TextColor(kit.Tertiary))
			ui.Text(title).Style(kit.Grow, kit.Font(13), st.SingleLine(true))
			changedLines(add, del)
		})
		kit.Reveal(open, func() {
			for i, file := range files {
				// 一轮改动很多文件时只列出前几个，其余在检查器里查看。
				if i == maxFileCards && len(files) > maxFileCards {
					all := fmt.Sprintf("查看全部 %d 个文件", len(files))
					ui.ButtonBase().Label(all).FocusRing(false).OnClick(func() { s.inspect((*panels.Panels).OpenChanges) }).Style(fileRow, st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text))).Children(func() {
						ui.Text(all).Style(kit.Font(12))
					})
					break
				}
				s.fileCard(file)
			}
		})
	})
}

func changedLines(add, del int) {
	count := func(sign string, n int, color st.Color) {
		if n > 0 {
			ui.Text(fmt.Sprintf("%s%d", sign, n)).Style(kit.Font(12), kit.Mono, kit.Tabular, st.NoShrink(true), st.NoWrap(true), st.TextColor(kit.Fade(color, 0.8)))
		}
	}
	count("+", add, kit.Green)
	count("−", del, kit.Red)
}

var fileRow = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Width(st.Fill), st.MinHeight(34), st.Padding(6, 12, 6, 33),
	st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle),
	st.Hover(st.Background(kit.Fade(kit.Soft, 0.6))), st.FocusVisible(st.Background(kit.Soft)), kit.Colors(120*time.Millisecond),
)

func (s *Store) fileCard(file ChangedFile) {
	ui.ButtonBase().Group().Label("预览 " + file.Path).Tooltip(firstOf(file.Description, file.Path)).FocusRing(false).Style(fileRow).OnClick(func() { s.openLink(file.Path) }).Children(func() {
		kit.Icon("file-text", 14).Style(st.TextColor(kit.Tertiary))
		ui.Text(filepath.Base(file.Path)).Style(kit.Font(13), st.SingleLine(true), st.MinWidth(0))
		folder := filepath.Dir(file.Path)
		if folder == "." {
			folder = ""
		}
		ui.Text(folder).TruncateMiddle().Style(kit.Grow, kit.Font(12), st.SingleLine(true), st.TextColor(kit.Tertiary))
		changedLines(file.Add, file.Del)
		kit.Icon("arrow-up-right", 13).Style(st.TextColor(kit.Tertiary), st.GroupHover(st.TextColor(kit.Text)))
	})
}

// clockTime 把时间戳显示为本地的时分，跨天时补上日期。
func clockTime(value string) string {
	at, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return ""
	}
	at = at.Local()
	now := time.Now()
	if at.Year() != now.Year() {
		return at.Format("2006/1/2 15:04")
	}
	if at.YearDay() != now.YearDay() {
		return at.Format("1/2 15:04")
	}
	return at.Format("15:04")
}

// turnText 汇总一轮的全部回复正文。
func (s *Store) turnText(turn string) string {
	var parts []string
	for _, row := range s.rows.Peek() {
		if row.Kind == "assistant" && row.data.Peek().Turn == turn {
			parts = append(parts, row.text.Peek())
		}
	}
	return strings.Join(parts, "\n\n")
}

func (v *timelineView) assistant(row *Row) {
	ui.Show(func() bool { return v.s.streaming.Get() || row.done.Get() }, func() {
		ui.Show(func() bool {
			text, before := v.s.workedFor(row.data.Get().Turn)
			return text != "" && before == row.Key && !v.s.viewingMain()
		}, func() {
			workedDivider(func() string { text, _ := v.s.workedFor(row.data.Get().Turn); return text })
		})
		raw := ui.NewSignal(false)
		v.selectableMessage(row, false, func() {
			v.bubble(row, func() {
				ui.Show(func() bool { return v.s.renderMarkdown.Get() && !raw.Get() }, func() {
					display := ui.NewMemo(func() string {
						text := strings.ReplaceAll(row.text.Get(), "<--Christmas-->", "🎄")
						if row.done.Get() {
							return groupHTML(text)
						}
						return text
					})
					body := v.s.newChatDoc()
					ui.DynamicOn(row.done.Get, func(done bool) {
						opts := v.streamOptions(row)
						show := func(o *markdown.Options) {
							markdown.Stream(display, row.done, o).ContextMenu(func(m *ui.Menu) {
								m.Item("查看 Markdown 源码").OnClick(func() { raw.Set(true) })
								m.Item("复制 Markdown").OnClick(func() { ui.Current().WriteClipboard(row.text.Peek()) })
								m.EditItems()
							})
						}
						if done {
							body.document(opts, show)
						} else {
							body.stream(opts, func() bool { return !row.done.Get() }, show)
						}
					})
				}, func() {
					ui.Text(row.text).PreserveSpaces().Style(st.Width(st.Fill), kit.Font(kit.SizeProse), st.LineHeight(1.625)).ContextMenu(func(m *ui.Menu) {
						if v.s.renderMarkdown.Peek() {
							m.Item("恢复 Markdown 渲染").OnClick(func() { raw.Set(false) })
						}
						m.Item("复制 Markdown").OnClick(func() { ui.Current().WriteClipboard(row.text.Peek()) })
						m.EditItems()
					})
				})
			})
		}).Role(ui.RoleGroup).Label("回复正文")
	})
}
