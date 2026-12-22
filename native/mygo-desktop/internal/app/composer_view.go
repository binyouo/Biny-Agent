package app

import (
	"os"
	"path/filepath"
	"strconv"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// composerArea 是输入区。没有消息时居中收窄，开始对话后与对话正文的列宽和右侧留白精确对齐。
func (s *Store) composerArea(hero func() bool) {
	ui.Column().Style(
		st.Align(st.Center), st.NoShrink(true), st.Width(st.Fill),
		st.PaddingTop(0),
		st.PaddingLeft(func() float32 {
			if hero() {
				return 32
			}
			return 16
		}),
		st.PaddingRight(func() float32 {
			if hero() {
				return 32
			}
			return 16 + s.panels.RailInset()
		}),
		st.PaddingBottom(func() float32 {
			if hero() {
				return 24
			}
			return 12
		}),
	).Children(func() {
		ui.Column().Style(st.Width(st.Fill), st.Gap(8), st.MaxWidth(func() float32 {
			if hero() {
				return 546 * kit.Scale()
			}
			return contentWidth
		})).Children(func() {
			s.chatNotices()
			s.pendingApprovalsBanner()
			s.statusBanner()
			s.planBars()
			ui.Dynamic(func() { s.composer(s.composerKey()).compactionBar() })
			ui.Show(func() bool {
				state := s.state.Get()
				return s.generationError.Get() != "" && state.Conflict == "" && state.RuntimeError == ""
			}, func() {
				ui.DynamicOn(s.generationError.Get, func(text string) {
					if text != "" {
						errorBar("生成错误", text, "", func() { s.generationError.Set("") })
					}
				})
			})
			s.contextStrip()
			// 以草稿对象为准重建：新会话拿到正式 ID 后仍是同一份草稿，输入区不会中断。
			ui.DynamicOn(func() *Composer { return s.composer(s.composerKey()) }, (*Composer).view)
		})
	})
}

type bannerButton struct {
	label string
	run   func()
}

// statusBanner 显示妨碍继续对话的状态，以及对应的处理入口。
func (s *Store) statusBanner() {
	ui.Dynamic(func() {
		workspace, state := s.workspace.Get(), s.state.Get()
		switch {
		case workspace.Project.Missing:
			s.banner(kit.Amber, "warning", "项目文件夹不可用", "历史仍可阅读。文件夹恢复后重新打开项目即可继续。", bannerButton{"打开其他项目", s.OpenProject})
		case workspace.Project.ID != "" && workspace.RequiresModel:
			s.banner(kit.Accent, "info", "还没有可用的模型", "填写服务商端点、模型和密钥后就能开始对话。", bannerButton{"配置模型供应商…", func() { s.OpenSettings("模型") }})
		case state.Conflict != "":
			actions := []bannerButton{{"刷新状态", s.RetryRuntime}}
			if s.here().SessionID != "" {
				actions = append(actions, bannerButton{"创建聊天分支", func() { s.BranchSession(s.here()) }})
			}
			s.banner(kit.Amber, "warning", "会话正在别处使用", state.Conflict, actions...)
		case firstOf(state.RuntimeError, runtimeMessage(workspace)) != "":
			s.banner(kit.Red, "circle-alert", "后台运行出错", firstOf(state.RuntimeError, runtimeMessage(workspace)),
				bannerButton{"重试", s.RetryRuntime}, bannerButton{"打开其他项目", s.OpenProject})
		case state.Recovery != nil && !state.Busy:
			var actions []bannerButton
			if state.Recovery.CanContinue {
				actions = append(actions, bannerButton{"继续", s.Resume})
			}
			actions = append(actions, bannerButton{"打开其他项目", s.OpenProject})
			s.banner(kit.Amber, "play", "任务已暂停", firstOf(state.Recovery.Message, "可以继续，也可以直接发送新的要求。"), actions...)
		}
	})
}

func (s *Store) banner(color st.Color, svg string, title, text string, actions ...bannerButton) {
	ui.Row().Role(ui.RoleStatus).Label(title).Style(
		st.Align(st.Center), st.Gap(10), st.Wrap(true), st.Padding(9, 12), st.Radius(11),
		st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft), st.Width(st.Fill),
		kit.FadeRise(kit.Base, 4),
	).Children(func() {
		kit.Icon(svg, 16).Style(st.TextColor(color))
		ui.Column().Style(st.Grow(1), st.MinWidth(0), st.Gap(1)).Children(func() {
			ui.Text(title).Style(st.FontWeight(st.Medium))
			ui.Text(text).Selectable().Style(kit.Font(12), st.TextColor(kit.Secondary), st.MaxLines(4))
		})
		if len(actions) > 0 {
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Wrap(true)).Children(func() {
				for _, action := range actions {
					if action.run != nil {
						kit.Button(action.label, action.run)
					}
				}
			})
		}
	})
}

func runtimeMessage(workspace desk.Workspace) string {
	if workspace.RuntimeError == nil {
		return ""
	}
	return workspace.RuntimeError.Message
}

// composerView 是输入区一次显示期间的状态：打开的菜单、光标位置和补全。
type composerView struct {
	*Composer
	thinking, models, tools, usageMenu *hoverMenu
	dragging                           *ui.Signal[bool]
	complete                           *completion
}

func (c *Composer) view() {
	s := c.s
	v := &composerView{Composer: c, dragging: ui.NewSignal(false)}
	v.thinking, v.models, v.tools, v.usageMenu = newHoverMenu(), newHoverMenu(), newHoverMenu(), newHoverMenu()
	menus := []*hoverMenu{v.thinking, v.models, v.tools, v.usageMenu}
	for _, menu := range menus {
		menu.others = menus
	}
	v.complete = newCompletion(v)
	droppable := func() bool { return ui.Untrack(c.addBlocked) == "" }
	frame := ui.Column().Style(st.Width(st.Fill), st.Position(st.Relative))
	frame.OnFileDragOver(func(over bool) { v.dragging.Set(over && droppable()) }).
		OnFileDrop(func(files []string) { v.dragging.Set(false); c.AddFiles(files, false) }).
		Children(func() {
			ui.Show(c.editing, v.editBanner)
			ui.Show(func() bool { return !c.editing() && len(c.rejected.Get()) > 0 }, v.rejectedBar)
			ui.Show(func() bool { return !c.editing() && len(c.unsure.Get()) > 0 }, v.unsureBar)
			ui.Show(func() bool { return len(c.state().Queued) > 0 || c.sessionID != "" }, func() { newQueueView(c).view() })
			v.form()
			ui.Show(func() bool { return !c.editing() && !c.state().ExternalAgent && len(c.state().Processes) > 0 }, func() { newBackgroundBar(c).view() })
			ui.Show(v.dragging, dropHint)
		})
	seen, after := s.focusInput.Peek(), ui.Current().After
	ui.Watch(s.focusInput.Get, func(now, _ int) {
		// 挂载时也会执行一次，只有之后的请求才移动焦点。
		if now == seen {
			return
		}
		seen = now
		// 进入编辑时输入框要到下一帧才换好。
		after(0, func() {
			if input := ui.Untrack(c.field).input; input != nil && input.Valid() {
				input.Focus()
			}
		})
	})
}

func dropHint() {
	ui.Column().Role(ui.RoleStatus).Style(
		st.Position(st.Absolute), st.Insets(0), st.ZIndex(5), st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.Radius(16), st.Background(kit.Surface), st.TextColor(kit.Text),
	).Draw(func(p *ui.Painter, r ui.Rect) { p.StrokeDashed(r, kit.Accent, 16, 1) }).Children(func() {
		kit.Icon("paperclip", 24)
		ui.Text("松开以添加附件").Style(st.FontWeight(st.Bold))
		ui.Text("图片、PDF 和文件 · 最多 8 个，每个 50 MB").Style(kit.Font(12), st.TextColor(kit.Secondary))
	})
}

var noticeBar = st.Of(
	st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.MarginBottom(8), st.Padding(7, 12), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(12), st.Background(kit.Soft), st.TextColor(kit.Secondary), kit.Font(12), kit.FadeRise(kit.Base, 4),
)

func (v *composerView) editBanner() {
	title := func() string {
		edit := v.edit.Get()
		if edit == nil {
			return ""
		}
		text := []rune(joinFields(edit.Title))
		quoted := ""
		if len(text) > 0 {
			quoted = "「" + string(text[:min(28, len(text))])
			if len([]rune(trimmed(edit.Title))) > 28 {
				quoted += "…"
			}
			quoted += "」"
		}
		return "编辑消息" + quoted + " · 发送后重新生成回复"
	}
	ui.Row().Role(ui.RoleStatus).Style(noticeBar).Children(func() {
		kit.Icon("edit", 14)
		ui.Text(title).Style(kit.Grow, st.SingleLine(true))
		ui.ButtonBase().Label("取消编辑").Tooltip("取消编辑（Esc）").FocusRing(false).OnClick(v.cancelEdit).Style(
			st.Size(22), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(11), st.TextColor(kit.Tertiary), st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), kit.FocusRing, kit.Colors(120*time.Millisecond),
		).Children(func() { kit.Icon("close", 14) })
	})
}

func (v *composerView) rejectedBar() {
	ui.Row().Style(noticeBar).Children(func() {
		ui.Text(func() string { return strconv.Itoa(len(v.rejected.Get())) + " 条未发送消息" }).Role(ui.RoleStatus).Style(kit.Grow, st.SingleLine(true))
		action{
			label: text("取回未发送消息"), run: v.takeBack,
			blocked: func() bool { return v.busy() || v.state().Conflict != "" || v.filled() },
			tip: func() string {
				if v.filled() {
					return "请先发送或清空当前草稿"
				}
				return ""
			},
		}.button(func() { ui.Text("取回草稿").Style(st.NoWrap(true)) }).Style(pill)
	})
}

// unsureBar 提示结果未知的消息。核对之前不会重发，避免同一条消息送达两次。
func (v *composerView) unsureBar() {
	checking := func() bool {
		for _, item := range v.unsure.Get() {
			if !item.Checking {
				return false
			}
		}
		return true
	}
	ui.Row().Style(noticeBar).Children(func() {
		ui.Text(func() string {
			count := strconv.Itoa(len(v.unsure.Get()))
			if checking() {
				return "正在核对 " + count + " 条消息是否已送达…"
			}
			return count + " 条消息不确定是否已送达，核对前不会重发"
		}).Role(ui.RoleStatus).Style(kit.Grow, st.SingleLine(true))
		action{label: text("核对是否已送达"), run: v.verifyUnsure, blocked: checking}.button(func() { ui.Text("核对").Style(st.NoWrap(true)) }).Style(pill)
	})
}

func (v *composerView) form() {
	chatting := func() bool { return !v.s.hero() }
	ui.Column().Style(
		st.Width(st.Fill), st.MinHeight(104), st.When(chatting, st.MinHeight(128)),
		st.BorderWidth(1), st.Radius(16), st.Background(kit.Raised), st.TextColor(kit.Text),
		// 聚焦时只把边框提亮一点。更亮的描边加上更大的阴影，在深色背景上像一圈白边。
		st.BorderColor(kit.BorderSubtle), st.Shadow(st.BoxShadow{Y: 1, Blur: 6, Color: kit.Fade(kit.ShadowSoft, 0.05)}),
		st.FocusWithin(st.BorderColor(kit.Border)),
		kit.Interactive(kit.Quick),
	).Children(func() {
		ui.Show(func() bool { return v.attachments() > 0 }, v.attachmentList)
		ui.DynamicOn(v.field, v.editor)
		v.toolbar()
	})
}

func (v *composerView) editor(f *field) {
	c, s := v.Composer, v.s
	box := ui.Column().Style(st.Width(st.Fill), st.Grow(1), st.Padding(12, 14, 4, 14))
	box.Children(func() {
		input := ui.TextAreaBase(f.text)
		f.input = input
		f.last = f.draft()
		ui.OnCleanup(func() {
			if f.input == input {
				f.input = nil
			}
		})
		input.Lines(2, 8).Placeholder(c.placeholder).ReadOnly(c.locked).OnChange(func() { f.edited(); v.complete.typed() }).OnPaste(c.paste).OnTextKey(v.onKey)
		// 撤销和重做不触发 OnChange，从内容本身得知。
		ui.Watch(f.text.Get, func(value, _ string) {
			if value != f.last.Value {
				f.edited()
				v.complete.typed()
			}
		})
		input.Label("任务输入").AccessDisabled(c.locked).FocusRing(false)
		input.Style(
			st.Width(st.Fill), st.Padding(0), st.MinHeight(64), st.MaxHeight(176),
			kit.Font(composerFontSize), st.FixedLineHeight(kit.Scaled(composerLineHeight)),
			st.TextColor(kit.Text), st.PlaceholderColor(kit.Tertiary), st.When(c.locked, st.Opacity(0.68)),
			// 空输入框右上角显示快捷键，占位文字让开它的宽度。
			st.When(func() bool { return f.text.Get() == "" }, st.PaddingRight(52)),
		)
		ui.Show(func() bool { return f.text.Get() == "" }, focusKeys)
		newDecorations(v, f, input).attach()
		v.complete.attach(box, input)
		if !ui.Untrack(s.settings.IsOpen) && s.project.Peek() != "" {
			input.AutoFocus()
		}
	})
}

// focusKeys 提示把焦点移到输入框的快捷键。
func focusKeys() {
	ui.Row().AccessHidden(true).IgnoreInput(true).Style(st.Position(st.Absolute), st.Top(12), st.Right(14), st.Gap(3)).Children(func() {
		command := "⌘"
		if !kit.Mac {
			command = "Ctrl"
		}
		for _, key := range []string{command, "L"} {
			ui.Text(key).Style(st.When(!kit.Mac, st.Padding(0, 4)), st.MinWidth(18), st.Height(18), st.TextAlign(st.Center), st.FixedLineHeight(18), st.Radius(5), st.Background(kit.Fade(kit.Text, 0.06)), kit.Font(11), st.TextColor(kit.Tertiary))
		}
	})
}

func (c *Composer) placeholder() string {
	state := c.state()
	switch {
	case state.ExternalAgent && state.Busy:
		return "Agent 正在运行，可以先写下一条"
	case c.resuming() && state.Recovery.CanContinue:
		return "任务已暂停，按 Enter 继续，或输入新要求"
	case state.Busy:
		return "继续输入，Enter 排队，" + kit.Shortcut("Enter") + " 补充本轮"
	case c.sessionID == "":
		return "描述任务，/ 使用命令和技能，@ 引用文件或会话"
	}
	return "输入 / 使用命令和技能，@ 引用文件或会话"
}

// onKey 处理输入区快捷键。输入法组字时的按键由系统处理，不会走到这里。
func (v *composerView) onKey(k ui.TextKey) bool {
	v.complete.follow()
	c, f := v.Composer, ui.Untrack(v.field)
	plain := k.Mods == 0
	if ui.Untrack(c.locked) {
		return k.Key == ui.KeyEnter
	}
	if k.Key == ui.KeyEnter && k.Mods&(ui.Cmd|ui.Ctrl|ui.Alt) != 0 && k.Mods&ui.Shift == 0 {
		if k.Mods == ui.Cmd && !ui.Untrack(v.complete.open) {
			c.Send("steer")
		}
		return true
	}
	if k.Key == ui.KeyUp && plain && k.Text() == "" && !ui.Untrack(func() bool { return c.busy() || c.editing() || c.attachments() > 0 }) {
		if len(ui.Untrack(c.state).Queued) > 0 {
			c.s.editQueued.Set(c.s.editQueued.Peek() + 1)
			return true
		}
	}
	if v.complete.key(k) {
		return true
	}
	if (k.Key == ui.KeyBackspace || k.Key == ui.KeyDelete) && plain && v.deleteToken(f, k.Key == ui.KeyBackspace) {
		return true
	}
	switch {
	case k.Key == ui.KeyEnter && plain:
		c.Send("")
		return true
	case k.Key == ui.KeyEscape && plain && ui.Untrack(c.editing):
		c.cancelEdit()
		return true
	}
	return false
}

// deleteToken 让一次删除移除整个引用或技能。
func (v *composerView) deleteToken(f *field, backward bool) bool {
	start, end := f.input.TextSelection()
	if start != end {
		return false
	}
	draft := f.draft()
	value := []rune(draft.Value)
	remove := func(from, to int) bool {
		from, to, ok := tokenDeletion(value, start, backward, from, to)
		if !ok {
			return false
		}
		f.input.ReplaceText(from, to, "")
		f.edited()
		v.complete.typed()
		return true
	}
	for _, token := range draft.live() {
		if remove(token.Start, token.End) {
			return true
		}
	}
	for _, token := range skillTokens(draft.Value, v.knownSkill) {
		if remove(token.Start, token.End) {
			return true
		}
	}
	return false
}

func (c *Composer) knownSkill(name string) bool {
	for _, skill := range c.s.tools.Get().Skills {
		if skill.Name == name {
			return true
		}
	}
	return false
}

// paste 把剪贴板里的文件和图片作为附件，其余按文字粘贴。
func (c *Composer) paste(text string) bool {
	clipboard := ui.Current().Clipboard()
	data := clipboard.Data(transfer.FileList, transfer.PNG)
	if files, err := data.Files(); err == nil && len(files) > 0 {
		c.AddFiles(files, false)
		return true
	}
	image, _ := data.Read(transfer.PNG)
	if len(image) > 0 {
		c.addPNG(image, "image.png")
		return true
	}
	return false
}

// 截图和粘贴都由同一条上传路径消费，每次只拥有自己的临时目录。
func (c *Composer) addPNG(image []byte, name string) {
	dir, err := os.MkdirTemp("", "biny-paste-")
	if err == nil {
		file := filepath.Join(dir, name)
		if err = os.WriteFile(file, image, 0o600); err == nil {
			c.AddFiles([]string{file}, true)
			return
		}
		upload{Path: file, temporary: true}.discard()
	}
	c.s.warn("无法保存图片：" + err.Error())
}

// action 是输入区工具条上的一个按钮。不可用时保留提示，说明原因。
type action struct {
	label, tip func() string
	blocked    func() bool
	active     func() bool
	run        func()
}

var actionStyle = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Center), st.Radius(8), st.TextColor(kit.Secondary), st.MinWidth(0),
	st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), st.Pressed(st.Scale(0.96)), st.Disabled(st.Opacity(0.52)), kit.FocusRing, kit.Interactive(160*time.Millisecond),
)

var pill = st.Of(st.Height(30), st.Gap(5), st.Padding(0, 8), st.MaxWidth(260), kit.Font(kit.SizeSmall))

func (a action) button(content func()) ui.Element {
	button := ui.ButtonBase().Label(a.label).FocusRing(false).OnClick(a.run).Style(actionStyle).Children(content)
	if a.tip != nil {
		button.Tooltip(a.tip)
	}
	if a.blocked != nil {
		button.Disabled(a.blocked)
	}
	return button
}

func (v *composerView) toolbar() {
	ui.Row().Style(st.Width(st.Fill), st.MinHeight(42), st.NoShrink(true), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(6), st.Padding(0, 8, 8, 5)).Children(func() {
		ui.Row().Style(kit.Grow, st.Align(st.Center), st.Gap(8), st.Overflow(st.Clip)).Children(func() {
			v.addButton()
			ui.Show(func() bool { model, _, ok := v.s.currentModel(); return !ok || model.UsesTools() }, v.toolsButton)
			ui.Row().Style(st.MinWidth(0), st.Align(st.Center)).Children(func() {
				v.modelButton()
				ui.Show(func() bool { _, level, _ := v.s.currentModel(); return level != "" }, func() {
					ui.Box().Style(st.Width(1), st.Height(14), st.NoShrink(true), st.Background(kit.Border))
					v.thinkingButton()
				})
			})
			ui.Show(func() bool { model, _, _ := v.s.currentModel(); return model.Fast() }, v.fastButton)
			ui.DynamicOn(v.s.personal.Get, func(p *personalUI) {
				if p != nil {
					p.runningButton()
				}
			})
		})
		ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Justify(st.End), st.Gap(8)).Children(func() {
			v.memoryButton()
			ui.Show(func() bool { return v.state().Usage != nil }, v.usage)
			ui.Row().Style(st.Align(st.Center), st.Gap(4)).Children(func() {
				ui.Show(v.running, v.stopButton)
				ui.Show(func() bool { return !v.running() || v.hasDraft() }, v.sendButton)
			})
		})
	})
}

func (v *composerView) addButton() {
	action{
		label: text("添加附件"), blocked: func() bool { return v.addBlocked() != "" },
		tip: func() string { return firstOf(v.addBlocked(), "添加附件") },
		run: func() { v.s.platform.ChooseFiles(func(files []string) { v.AddFiles(files, false) }) },
	}.button(func() { kit.Icon("add-bold", 18) }).Style(st.Size(32), st.Radius(16), st.NoShrink(true))
}

func (v *composerView) memoryButton() {
	texts := map[string][2]string{"unknown": {"当前聊天记忆状态确认中"}, "enabled": {"关闭当前聊天记忆", "关闭聊天记忆"}, "disabled": {"开启当前聊天记忆", "开启聊天记忆"}}
	enabled := func() bool { return v.memoryState() == "enabled" }
	action{
		label: func() string { return texts[v.memoryState()][0] }, blocked: func() bool { return v.memoryBlocked() != "" },
		tip: func() string {
			if state := v.memoryState(); state != "unknown" {
				return firstOf(v.memoryBlocked(), texts[state][1])
			}
			return ""
		},
		run: v.toggleMemory,
	}.button(func() {
		ui.Dynamic(func() {
			icon := "memory"
			if v.memoryState() == "disabled" {
				icon = "memory-off"
			}
			kit.Icon(icon, 20)
		})
	}).Checked(enabled).Style(st.Size(32), st.Radius(16), st.NoShrink(true), st.When(enabled, st.TextColor(kit.MemoryOn), st.Hover(st.TextColor(kit.Text))))
}

func (v *composerView) stopButton() {
	pending := func() bool { return v.s.stopping.Get() != "" }
	choose := func(busy, idle string) func() string {
		return func() string {
			if pending() {
				return busy
			}
			return idle
		}
	}
	ui.ButtonBase().Label(choose("正在暂停", "暂停生成")).Tooltip(choose("正在暂停当前任务，点击可重试", "暂停当前任务")).FocusRing(false).OnClick(v.s.Stop).Style(
		sendStyle, st.Background(kit.RedBg), st.TextColor(kit.Red), st.Hover(st.Background(kit.StopHover)), st.When(pending, st.Opacity(0.72)),
	).Children(func() {
		ui.Show(pending, func() { kit.Ring(12, 1.5, kit.Red, kit.Fade(kit.Red, 0.35), 700*time.Millisecond) }, func() { kit.Icon("pause", 16) })
	})
}

var sendStyle = st.Of(st.Size(30), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(15), st.Pressed(st.Scale(0.93)), kit.FocusRing, kit.Interactive(kit.Quick), kit.PopIn(kit.Quick))

func (v *composerView) sendButton() {
	blocked := func() bool { return v.blocked() != "" }
	continuing := func() bool { return v.resuming() && v.busy() }
	ui.ButtonBase().Label(func() string {
		switch {
		case continuing():
			return "正在继续上次任务"
		case v.resuming():
			return "继续上次任务"
		case v.running() && v.editing():
			return "保存并重新生成"
		case v.running():
			return "加入队列"
		}
		return "发送消息"
	}).Tooltip(func() string {
		switch {
		case blocked():
			return v.blocked()
		case v.resuming():
			return "任务已暂停，点击继续上次任务"
		case v.editing() && v.running():
			return "停止当前任务，替换这条消息并重新生成"
		case v.editing():
			return "替换这条消息并重新生成"
		case v.running():
			return "Enter 排队，" + kit.Shortcut("Enter") + " 补充本轮"
		}
		return "发送消息"
	}).FocusRing(false).DimDisabled(false).Disabled(blocked).OnClick(func() { v.Send("") }).Style(
		sendStyle, st.Background(kit.Accent), st.TextColor(kit.OnAccent), st.Hover(st.Background(kit.AccentHover)), st.Disabled(st.Background(kit.Hover), st.TextColor(kit.Tertiary)),
	).Children(func() {
		ui.Show(v.resuming, func() { kit.Icon("play", 16) }, func() { kit.Icon("arrow-up", 16) })
	})
}

func joinFields(text string) string {
	out, space := []rune{}, false
	for _, r := range trimmed(text) {
		if isBlank(r) {
			space = true
			continue
		}
		if space {
			out, space = append(out, ' '), false
		}
		out = append(out, r)
	}
	return string(out)
}
