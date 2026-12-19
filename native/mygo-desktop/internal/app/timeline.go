package app

import (
	"fmt"
	"path/filepath"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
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
}

func (s *Store) timelineView() {
	view := &timelineView{s: s, hovered: ui.NewSignal[*Row](nil), activeQuote: ui.NewSignal[*selectionQuote](nil)}
	ui.ZStack().Style(st.Grow(1), st.MinHeight(0), st.Width(st.Fill)).Children(func() {
		// 字号、字体或数学公式开关变化时重建正文样式；切换会话时重建列表，让新会话从末尾开始显示。
		ui.DynamicOn(func() string {
			return fmt.Sprintf("%s|%v|%s|%t", s.session.Get(), kit.FontSize.Get(), kit.FontFamily.Get(), s.dollarMath.Get())
		}, func(string) {
			view.md = s.markdownOptions(kit.ProseSize(kit.FontSize.Peek()))
			view.list = ui.List(s.rows, func(row *Row) string { return row.Key }, func(row *Row, _ ui.ListRow) { view.row(row) }).
				RowStyle(st.Of(st.Padding(0), st.Width(st.Fill), st.Align(st.Center), st.Direction(st.Vertical))).
				EstimatedRowHeight(72).FollowEnd().Label("对话")
			view.list.Style(st.Width(st.Fill), st.Height(st.Fill), st.PaddingTop(titlebarHeight+8), st.PaddingBottom(32), st.PaddingRight(s.panels.RailInset))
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
				for i, current := range s.rows.Peek() {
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
			ui.Row().Style(st.Align(st.Center), st.Justify(st.Center), st.Gap(10), st.TextColor(kit.Tertiary), kit.FadeRise(kit.Base, 4)).Role(ui.RoleStatus).Children(func() {
				kit.Orb(kit.OrbConnecting, 20)
				kit.Shimmer(func() string { return "正在恢复会话…" }, kit.Font(13))
			})
		})
		ui.Box().IgnoreInput(true).Style(st.Position(st.Absolute), st.Top(0), st.Left(0), st.Right(0), st.Height(titlebarHeight+10)).Material(kit.EdgeFade{Solid: titlebarHeight - 6})
		ui.Box().IgnoreInput(true).Style(st.Position(st.Absolute), st.Bottom(0), st.Left(0), st.Right(0), st.Height(28)).Material(kit.EdgeFade{Bottom: true})
		ui.Show(func() bool { return view.list.Valid() && len(s.rows.Get()) > 0 && !view.list.AtEnd() }, func() {
			ui.Column().PassThrough(true).Style(st.Width(st.Fill), st.Height(st.Fill), st.Align(st.Center), st.Justify(st.End), st.PaddingBottom(10), st.PaddingRight(s.panels.RailInset)).Children(func() {
				busy := func() bool { return s.state.Get().Busy }
				ui.ButtonBase().Label("回到底部").Tooltip("回到底部").FocusRing(false).Style(
					st.Size(34), st.Radius(17), st.Align(st.Center), st.Justify(st.Center),
					st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.Border),
					st.TextColor(kit.Secondary),
					st.Shadow(st.BoxShadow{Y: 4, Blur: 14, Color: kit.ShadowSoft}),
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

var rowFrame = st.Of(st.Width(st.Fill), st.MaxWidth(contentWidth+32), st.Padding(5, 16))

func (v *timelineView) row(row *Row) {
	frame := rowFrame
	if row.Kind == "task" {
		frame = st.Of(rowFrame, st.Padding(3, 16))
	}
	if row.Kind == "assistant" {
		frame = st.Of(rowFrame, st.PaddingTop(9))
	}
	if row.Kind == "reply" {
		frame = st.Of(rowFrame, st.PaddingTop(0), st.PaddingBottom(5))
	}
	if row.Kind == "label" {
		frame = st.Of(rowFrame, st.PaddingTop(7), st.PaddingBottom(16))
	}
	if row.Kind == "reactions" {
		frame = st.Of(rowFrame, st.Padding(0, 16))
	}
	container := ui.Column().Style(frame)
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
		ui.Show(func() bool { rows := v.s.rows.Get(); return v.s.hasEarlier.Get() && len(rows) > 0 && rows[0] == row }, func() {
			ui.Row().Style(st.Justify(st.Center), st.Padding(2, 0)).Children(func() { kit.Button("显示更早的消息", v.s.ShowEarlier).Disabled(v.s.earlierBusy.Get) })
		})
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
			scoped.activity(row)
			ui.For(func() []Permission { return row.data.Get().Approvals }, func(p Permission) Permission { return p }, func(p Permission) {
				if p.Resolved {
					v.s.resolvedPermission(p)
				} else {
					v.s.pendingPermission(p)
				}
			})
		case "permission":
			v.permission(row)
		case "task":
			v.s.taskCard(row, nil)
			v.permission(row)
		case "question":
			v.permission(row)
			v.question(row)
		case "versions":
			ui.Row().Style(st.Align(st.Center), st.Gap(5)).Children(func() { v.versions(row) })
		case "label":
			ui.Row().Role(ui.RoleGroup).Label("消息来源").Style(st.Width(st.Fill)).Children(func() {
				ui.Text(func() string {
					if stamp := clockTime(row.data.Get().Time); stamp != "" {
						return row.text.Get() + " · " + stamp
					}
					return row.text.Get()
				}).Style(kit.Font(12), st.LineHeight(1.4), st.TextColor(kit.Secondary))
			})
		case "reply":
			ui.Row().Style(st.Width(st.Fill)).Children(func() { v.replyTo(row) })
		case "notice", "compaction", "empty", "saved", "steering":
			v.notice(row)
		case "outcome":
			v.notice(row)
			ui.Show(func() bool { return !v.s.state.Get().Busy && (row.data.Get().CanContinue || row.data.Get().CanRetry) }, func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Padding(6, 0, 2, 22)).Children(func() {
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
	options.Block = func(doc *parser.Document, i int) bool {
		return v.s.chatBlockStream(doc, i, func() bool { return !row.done.Get() })
	}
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
				ui.Row().KeepFocus().Role(ui.RoleToolbar).Label("选区操作").Style(
					st.Position(st.Absolute), st.Left(left), st.Top(top),
					st.Align(st.Center), st.Gap(2), st.Padding(4), st.Radius(10),
					st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.Border),
					st.Shadow(st.BoxShadow{Y: 6, Blur: 20, Color: kit.ShadowHeavy}),
					kit.PopIn(kit.Quick),
				).Children(func() {
					ui.ButtonBase().KeepFocus().Label("引用所选文字").Tooltip("引用所选文字到输入框").FocusRing(false).OnClick(func() {
						text, mid := q.text, q.messageID
						q.dismiss()
						v.s.quoteMessage(mid, text)
					}).Style(actionBtn).Children(func() {
						kit.Icon("quote", 13).Style(st.TextColor(kit.Accent))
						ui.Text("引用所选文字").Style(st.NoWrap(true))
					})
					ui.Box().Style(st.Width(1), st.Height(14), st.Background(kit.BorderSubtle))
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

func (v *timelineView) user(row *Row) {
	s := v.s
	menuOpen, reactionsOpen := ui.NewSignal(false), ui.NewSignal(false)
	copied := ui.NewSignal(false)
	entering := row.data.Peek().Pending
	enterAttr := st.Of()
	if entering {
		enterAttr = kit.FadeRise(260*time.Millisecond, 10)
	}
	ui.Column().Group().Style(st.Width(st.Fill), st.Align(st.End), st.Gap(5), st.Padding(7, 0, 0, 0), enterAttr).Children(func() {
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
					style := st.Of(
						st.Background(kit.ChatUserBg), st.TextColor(kit.ChatUserText),
						st.Padding(11, 16), st.Radius(18, 4, 18, 18), st.MaxWidth(st.Percent(80)), kit.Font(kit.SizeProse), st.LineHeight(1.62),
						st.Shadow(st.BoxShadow{Y: 2, Blur: 10, Color: kit.ShadowSoft}),
					)
					menu := func(m *ui.Menu) {
						m.Item("复制").OnClick(func() { ui.Current().WriteClipboard(row.text.Peek()) })
						if data := row.data.Peek(); data.MessageID != "" {
							m.Item("引用消息").OnClick(func() { s.referenceMessage(data.MessageID) })
						}
						m.EditItems()
					}
					ui.Show(func() bool { return strings.ContainsAny(row.text.Get(), "[*_`#>$\n") }, func() {
						opts := s.documentOptions(kit.ProseSize(kit.FontSize.Peek()))
						opts.Theme.Text, opts.Theme.Link, opts.Theme.Code = kit.ChatUserText, kit.ChatUserText, kit.ChatUserText
						opts.Theme.CodeBackground = st.RGBA(255, 255, 255, 0.14)
						ui.Column().Style(style).ContextMenu(menu).Children(func() { v.s.withMath(opts, func(o *markdown.Options) { markdown.View(row.text, o) }) })
					}, func() { ui.Text(row.text).Style(style).ContextMenu(menu) })
				})
			})
		})
		ui.Show(func() bool { return !row.data.Get().Pending }, func() {
			v.reactionStrip(row)
		})
		ui.Show(func() bool {
			data := row.data.Get()
			return data.MessageID != "" && !data.Inline && !data.Pending && data.Delivery == ""
		}, func() {
			keepShown := func() bool { return menuOpen.Get() || reactionsOpen.Get() }
			btnStyle := st.Of(st.Radius(8), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)))
			ui.Row().Style(
				st.Align(st.Center), st.Justify(st.End), st.Gap(4),
				st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)),
				st.When(keepShown, st.Opacity(1)), hoverFade,
			).Children(func() {
				ui.Show(func() bool { return clockTime(row.data.Get().Time) != "" }, func() {
					ui.Text(func() string { return clockTime(row.data.Get().Time) }).Style(kit.Font(11), kit.Tabular, st.TextColor(kit.Tertiary), st.MarginRight(4))
				})
				v.reactionMenu(row, reactionsOpen)
				ui.ButtonBase().Label("复制消息").Tooltip(func() string {
					if copied.Get() {
						return "已复制"
					}
					return "复制消息"
				}).FocusRing(false).OnClick(func() {
					c := ui.Current()
					c.WriteClipboard(row.text.Peek())
					copied.Set(true)
					c.After(1200*time.Millisecond, func() { copied.Set(false) })
				}).Style(
					st.Size(26), st.NoShrink(true), st.Radius(8), st.Align(st.Center), st.Justify(st.Center),
					st.TextColor(kit.Tertiary), st.When(copied, st.TextColor(kit.Green)),
					st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.94)),
					kit.FocusRing, kit.Interactive(kit.Quick),
				).Children(func() {
					kit.IconOf(func() string {
						if copied.Get() {
							return "check"
						}
						return "copy"
					}, 14)
				})
				ui.Show(s.canRewrite, func() {
					ui.Show(func() bool { return row.data.Get().RetryID != "" }, func() {
						kit.FilledIconButton("refresh", 26, 14, "重新生成此消息的回复", func() { s.Retry(row.data.Peek().RetryID) }).Style(btnStyle)
					})
					kit.FilledIconButton("edit", 26, 14, "编辑消息", func() {
						data := row.data.Peek()
						s.EditMessage(data.MessageID, row.text.Peek(), data.Attachments)
					}).Style(btnStyle)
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
			}).Style(kit.Font(11), st.TextColor(kit.Tertiary))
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
	})
}

// activityMaxWidth 按字号放大活动卡片宽度（56em，默认 13px 下约 728px），减少路径与摘要截断并受对话列宽限制。
func activityMaxWidth() float32 {
	width := 56 * kit.FontSize.Get()
	if width < 420 {
		width = 420
	}
	return min(width, contentWidth)
}

// activityIcon 取这一组里最能代表动作的图标：改动优先，其次是工具，最后是思考。
func activityIcon(items []ActivityItem) string {
	found := "brain"
	for _, item := range items {
		if item.Plus > 0 || item.Minus > 0 {
			return "edit"
		}
		if item.Type != "reasoning" {
			found = "wrench"
		}
	}
	return found
}

func chevron(open func() bool) {
	kit.Chevron90(open, 13).Style(st.TextColor(kit.Tertiary))
}

// toggle 展开或收起内容，并让点击的那一行留在原处。
func (v *timelineView) toggle(key string) {
	if v.list != nil {
		v.list.HoldPlace()
	}
	if v.s.expanded.PeekHas(key) {
		v.s.expanded.Delete(key)
	} else {
		v.s.expanded.Add(key)
	}
}

func (v *timelineView) activityItem(row *Row, id string) {
	s := v.s
	item := ui.NewMemo(func() ActivityItem { return activityByID(row, id) })
	key := v.itemKey(row, id)
	open := func() bool { return s.expanded.Has(key) }
	isReasoning := func() bool { return item.Get().Type == "reasoning" }
	isTool := func() bool { return item.Get().Type != "reasoning" }
	ui.Column().Group().Style(
		st.Width(st.Fill), st.MinWidth(0), st.Radius(9), st.Overflow(st.Clip),
		st.When(func() bool { return item.Get().Nested }, st.PaddingLeft(16)),
		st.When(func() bool { return isTool() && open() }, st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Surface)),
		kit.Colors(kit.Quick),
	).Children(func() {
		ui.ButtonBase().Label(func() string { return itemLabel(item.Get()) }).Expanded(open).FocusRing(false).
			Style(
				st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(8), st.Width(st.Fill), st.MinWidth(0), st.Radius(8),
				st.MinHeight(34), st.Padding(5, 8),
				st.When(isReasoning, st.MinHeight(28), st.Padding(4, 8), st.Gap(6)),
				st.Hover(st.Background(kit.Soft)), kit.FocusRing, kit.Colors(kit.Quick),
			).
			Disabled(func() bool { it := item.Get(); return it.Type == "reasoning" && !it.Expandable }).OnClick(func() { v.toggle(key) }).Children(func() {
			// 思考行用克制的轻量图标，工具行用带底色的紧凑图标徽章以清晰分层。
			ui.Show(isReasoning, func() {
				kit.Icon("brain", 13).Style(st.TextColor(kit.Tertiary), st.Opacity(0.78), st.NoShrink(true))
			}, func() {
				failed := func() bool { it := item.Get(); return !it.Running && !toolSucceeded(it) }
				running := func() bool { return item.Get().Running }
				ui.Box().Style(
					st.Size(22), st.Radius(6), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center),
					st.Background(kit.Soft), st.TextColor(kit.Secondary),
					st.When(running, st.Background(kit.AccentSoft), st.TextColor(kit.Accent)),
					st.When(failed, st.Background(kit.RedBg), st.TextColor(kit.Red)),
					kit.Colors(kit.Quick),
				).Children(func() {
					kit.IconOf(func() string { return itemIcon(item.Get()) }, 13)
				})
			})
			ui.Show(func() bool { return isReasoning() && item.Get().Running }, func() {
				kit.Shimmer(func() string { return item.Get().Verb }, kit.Font(kit.SizeSmall), st.NoWrap(true), st.NoShrink(true), st.FontWeight(st.Medium))
			}, func() {
				ui.Text(func() string { return item.Get().Verb }).Style(
					kit.Font(kit.SizeSmall), st.NoWrap(true), st.NoShrink(true), st.FontWeight(st.Medium),
					st.When(isReasoning, st.TextColor(kit.Secondary)),
				)
			})
			ui.Show(func() bool { return isReasoning() && item.Get().Duration != "" }, func() {
				ui.Text(func() string { return item.Get().Duration }).Style(
					kit.Font(11), kit.Tabular, st.NoShrink(true), st.TextColor(kit.Tertiary),
					st.Padding(1, 6), st.Radius(999), st.Background(kit.Fade(kit.Soft, 0.85)),
				)
			})
			ui.Text(func() string { return item.Get().Object }).TruncateMiddle().Tooltip(func() string { return item.Get().Object }).Style(
				kit.Font(kit.SizeSmall), st.When(isTool, st.Font(kit.MonoFont)), st.SingleLine(true), st.MinWidth(0), st.Grow(1), st.TextColor(kit.Tertiary),
			)
			change := func(count func() int, sign string, color, bg st.Color) {
				ui.Show(func() bool { return count() > 0 }, func() {
					ui.Text(func() string { return fmt.Sprintf("%s%d", sign, count()) }).Style(
						kit.Font(10.5), st.Font(kit.MonoFont), kit.Tabular, st.NoWrap(true), st.NoShrink(true),
						st.Padding(1, 5), st.Radius(5), st.Background(bg), st.TextColor(color),
					)
				})
			}
			change(func() int { return item.Get().Plus }, "+", kit.Green, kit.GreenBg)
			change(func() int { return item.Get().Minus }, "−", kit.Red, kit.RedBg)
			ui.Show(func() bool { return item.Get().Running }, func() {
				kit.Ring(12, 1.5, kit.Accent, kit.Border, 750*time.Millisecond)
			}, func() {
				ui.Show(isTool, func() {
					kit.IconOf(func() string {
						if !toolSucceeded(item.Get()) {
							return "circle-alert"
						}
						return "circle-check"
					}, 13).Style(st.TextColor(kit.Green), st.When(func() bool { return !toolSucceeded(item.Get()) }, st.TextColor(kit.Red)))
				})
			})
			ui.Show(func() bool { return isTool() && item.Get().Duration != "" }, func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(3), st.NoShrink(true), st.TextColor(kit.Tertiary)).Children(func() {
					kit.Icon("timer", 11)
					ui.Text(func() string { return item.Get().Duration }).Style(kit.Font(11), kit.Tabular, st.NoWrap(true))
				})
			})
			ui.Show(func() bool { return isTool() || item.Get().Expandable }, func() {
				kit.Chevron180(open, 13).Style(
					st.TextColor(kit.Tertiary),
					st.When(func() bool { return isReasoning() && !open() }, st.Opacity(0), st.GroupHover(st.Opacity(1))),
				)
			})
		})
		kit.Reveal(open, func() { v.itemDetail(item) })
	})
}

func toolSucceeded(item ActivityItem) bool {
	return item.Status == "success" || item.Status == "completed"
}

var toolStatuses = map[string]string{"success": "成功", "failed": "失败", "denied": "已拒绝", "cancelled": "已取消", "aborted": "已中止", "skipped": "已跳过", "unknown": "结果未知", "waiting": "等待中", "running": "进行中"}

func toolStatusLabel(status string) string { return firstOf(toolStatuses[status], status) }

func itemLabel(item ActivityItem) string {
	label := strings.TrimSpace(item.Verb + " " + item.Object)
	if item.Status != "" && !toolSucceeded(item) {
		label += "，" + toolStatusLabel(item.Status)
	} else if item.Error {
		label += "，失败"
	} else if item.Running {
		label += "，进行中"
	}
	return label
}

func itemIcon(item ActivityItem) string {
	switch {
	case item.Type == "reasoning":
		return "brain"
	case item.Plus > 0 || item.Minus > 0:
		return "file"
	}
	return firstOf(item.Icon, "wrench")
}

func (v *timelineView) itemDetail(item *ui.Memo[ActivityItem]) {
	s := v.s
	entry := s.itemDetail(v.scope, item.Peek())
	ui.Watch(func() string { return item.Get().Revision }, func(string, string) { s.itemDetail(v.scope, item.Peek()) })
	ui.Column().Style(
		st.Width(st.Fill), st.Gap(8), st.Padding(10, 12, 12, 12),
		st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle),
		st.When(func() bool { return item.Get().Type == "reasoning" }, st.BorderWidth(0), st.Padding(4, 4, 6, 8)),
	).Children(func() {
		ui.Dynamic(func() {
			switch state := entry.state.Get(); state {
			case "loading":
				ui.Row().Style(st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary)).Children(func() {
					kit.Ring(12, 1.5, kit.Accent, kit.Border, 800*time.Millisecond)
					ui.Text("正在读取…").Style(kit.Font(12))
				})
				return
			case "ready":
			default:
				ui.Text(state).Style(kit.Font(12), st.TextColor(kit.Red))
				return
			}
			value := entry.value.Get()
			if value.Error != "" {
				ui.Text(value.Error).Selectable().Style(kit.Font(12), st.TextColor(kit.Red))
			}
			if value.Error == "" && len(value.Sections) == 0 {
				ui.Text("没有更多内容").Style(kit.Font(12), st.TextColor(kit.Tertiary))
			}
			for i, section := range value.Sections {
				if section.Kind == "parameters" && (i == 0 || value.Sections[i-1].Kind != "parameters") {
					ui.Text("参数").Style(kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
				}
				v.section(item.Peek().ID, section)
			}
		})
	})
}

func (v *timelineView) section(id string, section DetailSection) {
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
			ui.Text(section.Text).PreserveSpaces().Selectable().Style(kit.Grow, st.Font(kit.MonoFont))
		})
		return
	}
	if section.Kind == "thinking" {
		opts := s.markdownOptions(kit.FontSize.Peek())
		opts.Theme.Text = kit.Tertiary
		opts.Theme.LineHeight = 1.65
		ui.Column().Role(ui.RoleGroup).Label("思考正文").Selectable().CopyData(markdown.CopyData).Style(
			st.Width(st.Fill), st.Padding(10, 14), st.Radius(8),
			st.Background(kit.Fade(kit.Soft, 0.55)),
		).Children(func() { s.withMath(opts, func(o *markdown.Options) { markdown.View(section.Text, o) }) })
		return
	}
	if section.Kind == "markdown" {
		s.withMath(v.md, func(o *markdown.Options) { markdown.View(section.Text, o) })
		return
	}
	if section.Kind == "search" && section.Target != "" {
		ui.ButtonBase().Label(section.Title).Tooltip(section.Target).Style(listRow).OnClick(func() { s.openLink(section.Target) }).Children(func() {
			kit.Icon("arrow-up-right", 14)
			ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
				ui.Text(section.Title).Style(st.TextColor(kit.Accent), st.SingleLine(true))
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
		v.codeSection(id, section)
		return
	}
	ui.Column().Group().Style(st.Gap(6), st.When(section.Kind == "command", st.MarginTop(12), st.Gap(8))).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			title := section.Title
			if section.Truncated {
				title += "（内容过长，仅显示一部分）"
			}
			if path, ok := projectPath(section.Target, s.workspace.Peek().Project.Path); section.Kind == "file" && ok {
				kit.FilledIconButton("file", 22, 14, "预览 "+path, func() { s.PreviewFile(path) })
			}
			ui.Text(title).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true), st.MinWidth(0), st.Grow(1))
			if change := section.Diff; change != nil {
				if len(change.Files) > 0 {
					ui.Text(fmt.Sprintf("%d 个文件", len(change.Files))).Tooltip(strings.Join(change.Files, "\n")).Style(kit.Font(11), st.TextColor(kit.Secondary))
				}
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
				diffBlock(section.Text, section.Diff.Marks, 340)
				return
			}
			s.codeBlock(section.Text, section.Kind == "diff", "", 340)
		}
	})
}

// codeSection 显示参数、命令输出、文件内容和结果这类文本块：
// 上方一行标签，下方是带语法高亮的代码框（参数用虚线框，命令输出首屏只给 10 行，错误用红框折行）。
func (v *timelineView) codeSection(id string, section DetailSection) {
	s := v.s
	command, parameter := section.Kind == "command", section.Kind == "parameters"
	failed := section.Kind == "error" || section.Title == "错误"
	ui.Column().Group().Style(st.Gap(6), st.When(command, st.MarginTop(12), st.Gap(8)), st.MinWidth(0)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.MinWidth(0)).Children(func() {
			if path, ok := projectPath(section.Target, s.workspace.Peek().Project.Path); section.Kind == "file" && ok {
				kit.FilledIconButton("file", 22, 14, "预览 "+path, func() { s.PreviewFile(path) })
			}
			if command && section.Status != "" {
				ui.Text("结果").Style(kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
				executionStatus(section.Status, false)
			}
			title := section.Title
			if section.Truncated {
				title += "（内容过长，仅显示一部分）"
			}
			label := ui.Text(title).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true), st.MinWidth(0), st.Grow(1))
			if parameter {
				label.Style(st.Font(kit.MonoFont), kit.Font(12), st.TextColor(kit.Fade(kit.Tertiary, 0.7)))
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
		opts.GroupLabel = "命令正文"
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
		s.commandOutputBlock(opts)
	})
}

// codeBlock 显示只读文本。只排版视口内的行，几十万字的输出也不会卡住界面。
func (s *Store) codeBlock(text string, diff bool, filename string, maxHeight float32) ui.Element {
	if diff {
		return diffBlock(text, "", maxHeight)
	}
	size, _, height, box := codeDimensions(text, maxHeight)
	if filename == "" && len(text) <= 8192 {
		return ui.ScrollView().Style(box, st.MaxHeight(maxHeight), st.Padding(8, 12)).Children(func() {
			ui.Text(text).Selectable().PreserveSpaces().Style(st.Width(st.Fill), st.Font(kit.MonoFont), st.FontSize(size), st.LineHeight(codeBlockLineRatio), st.TextColor(kit.Text))
		})
	}
	buffer := editor.NewBuffer(text)
	if filename != "" {
		buffer.SetLanguage(editor.LanguageFor(filename))
	}
	state := &editor.State{
		Buffer: buffer, ReadOnly: true, Font: editor.Font{Family: kit.MonoFont, Size: size}, LineHeight: codeBlockLineRatio, NoActiveLine: true, NoFolding: true, NoStickyScroll: true,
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

func diffBlock(text, marks string, maxHeight float32) ui.Element {
	size, lineHeight, height, box := codeDimensions(text, maxHeight)
	type line struct {
		index int
		text  string
	}
	var items []line
	for i, text := range strings.Split(strings.TrimRight(text, "\n"), "\n") {
		items = append(items, line{i, text})
	}
	return ui.Column().Style(box, st.Height(height), st.Padding(8, 0)).Children(func() {
		ui.List(items, func(l line) int { return l.index }, func(l line, r ui.ListRow) {
			ui.Text(strings.ReplaceAll(l.text, "\t", "    ")).PreserveSpaces().Style(st.Font(kit.MonoFont), st.FontSize(size), st.Width(st.Fill), st.MinHeight(lineHeight), st.LineHeight(1.55), st.Padding(0, 12), diffLine(l.text, marks, l.index))
		}).EstimatedRowHeight(lineHeight).RowStyle(st.Of(st.Padding(0), st.Width(st.Fill), st.Align(st.Stretch))).Label("差异").Style(st.Grow(1))
	})
}

// 补丁正文可能恰好以 +++ 或 --- 开头，优先采用共享解析器给出的行类型。
func diffMark(text, marks string, index int) byte {
	if index < len(marks) {
		return marks[index]
	}
	switch {
	case strings.HasPrefix(text, "+") && !strings.HasPrefix(text, "+++"):
		return 'a'
	case strings.HasPrefix(text, "-") && !strings.HasPrefix(text, "---"):
		return 'd'
	case strings.HasPrefix(text, "@@"):
		return 'h'
	}
	return 'c'
}

func diffLine(text, marks string, index int) st.Attr {
	switch diffMark(text, marks, index) {
	case 'a':
		return st.Of(st.Background(kit.GreenBg), st.TextColor(kit.Green))
	case 'd':
		return st.Of(st.Background(kit.RedBg), st.TextColor(kit.Red))
	case 'h', 'm':
		return st.TextColor(kit.Tertiary)
	}
	return st.TextColor(kit.Text)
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
		kit.FilledIconButton("arrow-left", 24, 13, "上一版回复", func() { change("prev") }).Disabled(func() bool {
			version := row.data.Get().Version
			return version == nil || version.Index <= 0 || !v.s.canRewrite()
		})
		ui.Text(func() string {
			if version := row.data.Get().Version; version != nil {
				return fmt.Sprintf("%d / %d", version.Index+1, version.Count)
			}
			return ""
		}).Style(kit.Font(12), st.TextColor(kit.Secondary))
		kit.FilledIconButton("arrow-right", 24, 13, "下一版回复", func() { change("next") }).Disabled(func() bool {
			version := row.data.Get().Version
			return version == nil || version.Index+1 >= version.Count || !v.s.canRewrite()
		})
	})
}

func (v *timelineView) footer(row *Row) {
	s := v.s
	ui.Column().Group().Style(st.Gap(8), st.PaddingBottom(14)).Children(func() {
		ui.Dynamic(func() {
			files := row.data.Get().Files
			for i, file := range files {
				// 一轮改动很多文件时只列出前几个，其余在检查器里查看。
				if i == maxFileCards {
					kit.Button(fmt.Sprintf("查看全部 %d 个文件", len(files)), s.panels.OpenChanges).Style(st.AlignSelf(st.Start))
					break
				}
				s.fileCard(file)
			}
		})
		if row.Kind == "files" {
			return
		}
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.MinHeight(28), st.Wrap(true)).Children(func() {
			copied := ui.NewSignal(false)
			ui.Row().Style(st.Align(st.Center), st.Gap(4), st.NoShrink(true)).Children(func() {
				kit.Icon("activity", 14).Style(st.TextColor(kit.Tertiary), st.Opacity(.6))
				ui.Text(func() string {
					if copied.Get() {
						return "已复制"
					}
					data := row.data.Get()
					parts := []string{clockTime(data.Time)}
					if data.Duration != "" {
						parts = append(parts, data.Duration)
					}
					return strings.Trim(strings.Join(parts, " · "), " ·")
				}).Style(kit.Font(kit.SizeCaption), kit.Tabular, st.TextColor(kit.Tertiary), st.SingleLine(true), st.MinWidth(0)).Tooltip(func() string {
					data := row.data.Get()
					if !s.showTokens.Get() {
						return data.Model
					}
					return strings.Trim(data.Model+"\n"+data.Tokens, "\n")
				})
			})
			menuOpen, reactionsOpen := ui.NewSignal(false), ui.NewSignal(false)
			visible := func() bool {
				hovered := v.hovered.Get()
				return menuOpen.Get() || reactionsOpen.Get() || s.speakingKey.Get() == row.Key ||
					(hovered != nil && hovered.data.Get().Turn == row.data.Get().Turn)
			}
			btnStyle := st.Of(st.Radius(8), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)))
			// 按钮顺序与 Electron 对齐：表情回应 → 复制 → 朗读 → 重新生成 → 版本切换 → 更多。
			ui.Row().Role(ui.RoleGroup).Label("回复工具栏").Style(st.Align(st.Center), st.Gap(2), st.Wrap(true), st.MinWidth(0),
				st.Opacity(0), st.When(visible, st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), hoverFade).Children(func() {
				ui.Show(func() bool { return row.data.Get().MessageID != "" }, func() {
					v.reactionMenu(row, reactionsOpen)
				})
				ui.ButtonBase().Label("复制回复").Tooltip(func() string {
					if copied.Get() {
						return "已复制"
					}
					return "复制回复"
				}).FocusRing(false).OnClick(func() {
					c := ui.Current()
					c.WriteClipboard(s.turnText(row.data.Peek().Turn))
					copied.Set(true)
					c.After(1500*time.Millisecond, func() { copied.Set(false) })
				}).Style(
					st.Size(28), st.NoShrink(true), st.Radius(8), st.Align(st.Center), st.Justify(st.Center),
					st.TextColor(kit.Tertiary), st.When(copied, st.TextColor(kit.Green)),
					st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.94)),
					kit.FocusRing, kit.Interactive(kit.Quick),
				).Children(func() {
					kit.IconOf(func() string {
						if copied.Get() {
							return "check"
						}
						return "copy"
					}, 15)
				})
				v.speakButton(row)
				ui.Show(func() bool { return row.data.Get().CanRetry && s.canRewrite() }, func() {
					kit.FilledIconButton("refresh", 28, 15, "重新生成", func() { s.Retry(firstOf(row.data.Peek().RetryID, row.data.Peek().MessageID)) }).Style(btnStyle)
				})
				v.versions(row)
				v.replyMenu(row, menuOpen)
			})
		})
	})
}

const maxFileCards = 4

func (s *Store) fileCard(file ChangedFile) {
	name, action := filepath.Base(file.Path), "编辑文件"
	if file.Operation == "write" {
		action = "写入文件"
	}
	extension := strings.ToUpper(strings.TrimPrefix(filepath.Ext(name), "."))
	ui.ButtonBase().Label("预览 "+file.Path).FocusRing(false).Style(
		st.Direction(st.Horizontal), st.Align(st.Center), st.AlignSelf(st.Start), st.Gap(10), st.Padding(8, 12, 8, 10), st.Radius(11),
		st.Width(st.Fill), st.MaxWidth(kit.Scaled(400)),
		st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Fade(kit.Raised, 0.72)),
		st.Hover(st.Background(kit.Soft), st.BorderColor(kit.Border)), st.Pressed(st.Scale(0.99)), kit.FocusRing, kit.Interactive(kit.Quick),
	).OnClick(func() { s.openLink(file.Path) }).Children(func() {
		ui.Box().Style(st.Size(32), st.Radius(8), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.AccentSoft), st.TextColor(kit.Accent)).Children(func() {
			if len(extension) == 0 || len(extension) > 4 {
				kit.Icon("file-text", 14)
				return
			}
			ui.Text(extension).Style(kit.Mono, st.FontSize(9.5), st.FontWeight(st.Semibold), st.LineHeight(1))
		})
		ui.Column().Style(st.Grow(1), st.MinWidth(0), st.Gap(2)).Children(func() {
			ui.Text(name).Style(st.SingleLine(true), kit.Font(kit.SizeBody), st.FontWeight(st.Medium), st.TextColor(kit.Text))
			ui.Text(firstOf(file.Description, action+" · "+file.Path)).TruncateMiddle().Style(kit.Font(kit.SizeCaption), st.SingleLine(true), st.TextColor(kit.Tertiary))
		})
		kit.Icon("arrow-up-right", 13).Style(st.TextColor(kit.Tertiary))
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
		raw := ui.NewSignal(false)
		v.selectableMessage(row, false, func() {
			ui.Show(func() bool { return v.s.renderMarkdown.Get() && !raw.Get() }, func() {
				display := ui.NewMemo(func() string { return strings.ReplaceAll(row.text.Get(), "<--Christmas-->", "🎄") })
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
						v.s.withMath(opts, show)
					} else {
						show(opts)
					}
				})
			}, func() {
				ui.Text(row.text).PreserveSpaces().Style(st.Width(st.Fill), kit.Font(kit.SizeProse), st.LineHeight(1.62)).ContextMenu(func(m *ui.Menu) {
					if v.s.renderMarkdown.Peek() {
						m.Item("恢复 Markdown 渲染").OnClick(func() { raw.Set(false) })
					}
					m.Item("复制 Markdown").OnClick(func() { ui.Current().WriteClipboard(row.text.Peek()) })
					m.EditItems()
				})
			})
		}).Role(ui.RoleGroup).Label("回复正文")
	})
}
