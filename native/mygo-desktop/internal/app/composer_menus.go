package app

import (
	"strconv"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/parts"
)

const (
	hoverOpen  = 80 * time.Millisecond
	hoverClose = 180 * time.Millisecond
)

// hoverMenu 同时支持悬停与点击开合。悬停展开后移进面板保持打开，离开后稍等收起；
// 点击打开（或在悬停展开后点击）会固定打开态，不因鼠标移开而收起，再次点击按钮、点击外部或按 Esc 关闭。
type hoverMenu struct {
	open *ui.Signal[bool]
	// focus 为真时打开后把焦点移进面板，悬停展开则把焦点留在输入框。
	focus   *ui.Signal[bool]
	pinned  bool
	panel   ui.Element
	others  []*hoverMenu
	enabled func() bool
	after   func(time.Duration, func()) func()
	cancel  func()
}

func newHoverMenu() *hoverMenu {
	m := &hoverMenu{
		open: ui.NewSignal(false), focus: ui.NewSignal(false),
		enabled: func() bool { return true }, after: ui.Current().After, cancel: func() {},
	}
	ui.Watch(m.open.Get, func(now, _ bool) {
		if !now {
			m.cancel()
			m.cancel = func() {}
			m.pinned = false
			m.focus.Set(false)
			m.panel = ui.Element{}
		}
	})
	ui.OnCleanup(func() { m.cancel() })
	return m
}

func (m *hoverMenu) close() {
	m.cancel()
	m.cancel = func() {}
	m.pinned = false
	m.focus.Set(false)
	m.open.Set(false)
}

func (m *hoverMenu) closeOthers() {
	for _, other := range m.others {
		if other != m {
			other.close()
		}
	}
}

func (m *hoverMenu) keepOpen() bool {
	return m.pinned || (m.panel.Valid() && m.panel.FocusWithin())
}

func (m *hoverMenu) onHover(in bool) {
	m.cancel()
	m.cancel = func() {}
	if in {
		if !ui.Untrack(m.enabled) || m.open.Peek() {
			return
		}
		m.cancel = m.after(hoverOpen, func() {
			if m.open.Peek() || !ui.Untrack(m.enabled) {
				return
			}
			for _, other := range m.others {
				if other != m && other.open.Peek() {
					return
				}
			}
			m.pinned = false
			m.focus.Set(false)
			m.open.Set(true)
		})
		return
	}
	if m.keepOpen() {
		return
	}
	m.cancel = m.after(hoverClose, func() {
		if m.keepOpen() {
			return
		}
		m.open.Set(false)
	})
}

func (m *hoverMenu) hover(el ui.Element) ui.Element {
	return el.OnHover(m.onHover)
}

func (m *hoverMenu) hoverPanel(panel ui.Element) ui.Element {
	m.panel = panel
	return panel.OnHover(m.onHover)
}

func (m *hoverMenu) click() {
	m.cancel()
	m.cancel = func() {}
	if !ui.Untrack(m.enabled) {
		return
	}
	if m.open.Peek() {
		if m.pinned {
			m.close()
			return
		}
		// 悬停已展开时点击不立刻收起，转为点击固定态并把焦点移进面板。
		m.pinned = true
		m.focus.Set(true)
		return
	}
	m.closeOthers()
	m.pinned = true
	m.focus.Set(true)
	m.open.Set(true)
}

// switchBlocked 是暂时不能切换模型和推理强度的原因。
func (v *composerView) switchBlocked() string {
	switch {
	case v.projectID == "":
		return "请先打开一个项目。"
	case v.state().Conflict != nil:
		return "会话已在另一个应用中打开。"
	case v.busy():
		return "当前附件或命令正在处理，请稍候。"
	}
	return ""
}

// closeWhen 在按钮变为不可用时收起它的菜单。
func (m *hoverMenu) closeWhen(blocked func() bool) {
	m.enabled = func() bool { return !blocked() }
	ui.Watch(func() bool { return m.open.Get() && blocked() }, func(now, _ bool) {
		if now {
			m.open.Set(false)
		}
	})
}

// thinkingLevels 是推理强度的名称和说明。
var thinkingLevels = map[string][2]string{
	"off":     {"关闭", "不做扩展思考"},
	"minimal": {"最低", "几乎不推理，响应最快"},
	"low":     {"低", "快速响应，少量推理"},
	"medium":  {"中", "平衡速度与推理深度"},
	"high":    {"高", "深度推理，适合复杂任务"},
	"xhigh":   {"极高", "更深的推理，耗时更长"},
	"max":     {"最高", "最强推理，适合最复杂的任务"},
}

func thinkingLabel(level string) string { return firstOf(thinkingLevels[level][0], level) }

// canReason 表示当前模型能调节推理强度或速度，都不能时不显示这个按钮。
func (v *composerView) canReason() bool {
	model, level, _ := v.s.currentModel()
	return level != "" || model.Fast()
}

func (v *composerView) thinkingButton() {
	level := func() string { _, level, _ := v.s.currentModel(); return level }
	fast := func() bool { model, _, _ := v.s.currentModel(); return model.Fast() && v.fastMode() }
	name := func() string {
		switch {
		case level() != "":
			return thinkingLabel(level())
		case fast():
			return "快速"
		}
		return "标准"
	}
	blocked := func() bool { return v.switchBlocked() != "" }
	v.thinking.closeWhen(blocked)
	button := action{
		label: func() string {
			switch {
			case level() == "":
				return "速度 " + name()
			case fast():
				return "推理强度 " + name() + "，快速"
			}
			return "推理强度 " + name()
		}, blocked: blocked, run: v.thinking.click,
		tip: func() string {
			if v.running() && !v.thinking.open.Get() {
				return firstOf(v.switchBlocked(), "推理强度用于后续回合")
			}
			return v.switchBlocked()
		},
	}.button(func() {
		kit.MorphIcon(func() string {
			if fast() {
				return "zap"
			}
			return "lightbulb"
		}, 14)
		kit.Roll(name, st.NoWrap(true))
	}).Style(pill, st.NoShrink(true), st.When(v.thinking.open, openPill))
	v.thinking.hover(button)
	kit.Popover(button, v.thinking.open, "推理强度", 232, ui.Placement{Side: ui.SideTop}, func(panel ui.Element) {
		v.thinking.hoverPanel(panel).Style(st.Padding(0), st.Width(kit.Scaled(232)))
		if level() != "" {
			v.thinkingMenu(level())
		}
		if model, _, _ := v.s.currentModel(); model.Fast() {
			v.fastSwitch(level() != "")
		}
	})
}

// thinkingGlide 标识推理强度列表里跟随指针的底色。
type thinkingGlide struct{ menu *hoverMenu }

func (v *composerView) thinkingMenu(current string) {
	model, _, _ := v.s.currentModel()
	ui.Column().Style(st.Width(st.Fill), st.Gap(2), st.Padding(10, 14, 9, 14), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		ui.Text("推理").Style(kit.Font(13), st.FontWeight(st.Medium))
		ui.Text("思考得越深，回答越慢").Style(kit.Font(11.5), st.TextColor(kit.Tertiary))
	})
	active := ui.NewSignal("")
	rows := ui.Column().Role(ui.RoleMenu).Label("选择推理强度").Style(st.Width(st.Fill), st.Padding(5))
	rows.Children(func() {
		var items []ui.Element
		var chosen ui.Element
		for _, level := range model.Levels() {
			selected := level == current
			follow := func(in bool) {
				if in {
					active.Set(level)
				} else if active.Peek() == level {
					active.Set("")
				}
			}
			row := ui.ButtonBase().Role(ui.RoleMenuItemRadio).Label(thinkingLabel(level)).Checked(selected).FocusRing(false).OnHover(follow).OnFocus(follow).OnClick(func() {
				v.thinking.open.Set(false)
				v.s.SelectModel(model.Alias, level)
			}).Style(
				st.Position(st.Relative), st.Direction(st.Horizontal), st.Align(st.Start), st.Justify(st.Start), st.Gap(10), st.Width(st.Fill), st.Padding(5, 9), st.Radius(8),
			).Children(func() {
				ui.Show(func() bool { return active.Get() == level }, func() { kit.Glide(thinkingGlide{v.thinking}, 8) })
				ui.Box().Style(st.Size(14), st.MarginTop(3), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(4), st.BorderWidth(1), st.BorderColor(kit.BorderStrong), st.TextColor(kit.OnPrimary),
					st.When(selected, st.BorderColor(kit.Primary), st.Background(kit.Primary))).Children(func() {
					if selected {
						kit.Icon("check", 11)
					}
				})
				ui.Column().Style(kit.Grow).Children(func() {
					ui.Text(thinkingLabel(level)).Style(kit.Font(13), st.LineHeight(1.5), st.FontWeight(st.Medium))
					ui.Text(thinkingLevels[level][1]).Style(kit.Font(11.5), st.LineHeight(1.4), st.TextColor(kit.Tertiary))
				})
			})
			items = append(items, row)
			if selected || len(items) == 1 {
				chosen = row
			}
			if selected && v.thinking.focus.Peek() {
				row.AutoFocus()
			}
		}
		ui.Watch(v.thinking.focus.Get, func(now, before bool) {
			// 悬停展开后再点击按钮，焦点移进已经打开的面板。
			if now && !before {
				chosen.Focus()
			}
		})
		rows.OnKey(wrapKeys(items))
	})
}

// fastSwitch 是推理卡片底部的优先服务档位开关。
func (v *composerView) fastSwitch(divided bool) {
	row := ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.Padding(9, 14))
	if divided {
		row.Style(st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle))
	}
	row.Children(func() {
		ui.Column().Style(kit.Grow).Children(func() {
			ui.Text("快速").Style(kit.Font(13), st.LineHeight(1.5), st.FontWeight(st.Medium))
			ui.Text(func() string { return firstOf(v.fastBlocked(), "使用优先服务档位") }).Style(kit.Font(11.5), st.LineHeight(1.4), st.TextColor(kit.Tertiary))
		})
		kit.SmallSwitch(v.fastMode, "快速", func() { v.setFastMode(!ui.Untrack(v.fastMode)) }).Disabled(func() bool { return v.fastBlocked() != "" }).Style(st.Disabled(st.Opacity(0.5)))
	})
}

// wrapKeys 让方向键在一组选项里循环移动。
func wrapKeys(items []ui.Element) func(ui.KeyEvent) bool {
	return func(e ui.KeyEvent) bool {
		at, count := -1, len(items)
		for i, item := range items {
			if item.Focused() {
				at = i
			}
		}
		switch {
		case count == 0:
			return false
		case e.Key == ui.KeyDown:
			at = (at + 1) % count
		case e.Key == ui.KeyUp:
			at = (max(at, 0) - 1 + count) % count
		case e.Key == ui.KeyHome:
			at = 0
		case e.Key == ui.KeyEnd:
			at = count - 1
		default:
			return false
		}
		items[at].Focus()
		return true
	}
}

func (v *composerView) modelButton() {
	s := v.s
	blocked := func() bool { return v.switchBlocked() != "" }
	v.models.closeWhen(blocked)
	name := func() string {
		model, _, ok := s.currentModel()
		switch {
		case ok:
			return firstOf(model.DisplayName, model.Model)
		case v.state().Model != "":
			return v.state().Model
		}
		return "未配置模型"
	}
	button := action{
		label: name, blocked: blocked, run: func() {
			next := !v.models.open.Peek()
			if next {
				v.models.closeOthers()
			}
			v.models.open.Set(next)
		},
		tip: func() string {
			switch {
			case blocked():
				return v.switchBlocked()
			case v.models.open.Get():
				return ""
			case v.running():
				return "模型选择用于后续回合"
			}
			return "选择模型"
		},
	}.button(func() {
		type logo struct{ icon, tone string }
		ui.ZStack().Style(st.Size(16), st.NoShrink(true)).Children(func() {
			ui.DynamicOn(func() logo {
				if model, _, ok := s.currentModel(); ok {
					icon, tone := s.modelIcon(model)
					return logo{icon, tone}
				}
				return logo{}
			}, func(l logo) {
				ui.Row().Style(st.Size(16), st.Align(st.Center), st.Justify(st.Center), kit.Rolling).Children(func() { kit.ProviderIcon(l.icon, l.tone, 15) })
			})
		})
		kit.Roll(name)
		kit.Chevron180(v.models.open.Get, 13).Style(st.TextColor(kit.Tertiary))
	}).Style(pill, st.When(v.models.open, openPill))
	parts.ModelPicker{
		Models: func() []desk.Model {
			if workspace := s.workspace.Get(); len(workspace.PickerModels) > 0 {
				return workspace.PickerModels
			}
			return s.workspace.Get().Models
		},
		Current: func() string { model, _, _ := s.currentModel(); return model.Alias },
		Select:  s.chooseModel, OpenSettings: func() { s.OpenSettings("模型") }, Collapsed: s.collapsedModels,
		Favorites: s.favoriteModels.Get, ToggleFavorite: s.toggleFavoriteModel,
	}.Attach(button, v.models.open)
}

// modelIcon 先用连接的品牌图标，没有时用模型家族的图标。
func (s *Store) modelIcon(model desk.Model) (icon, tone string) {
	info := desk.ProviderOf(model.Provider, model.ProviderType, model.BaseURL)
	custom := ""
	for _, connection := range s.workspace.Get().Connections {
		if connection.ProviderAlias == model.Provider {
			custom = connection.Icon
		}
	}
	return firstOf(info.IconFor(custom), desk.ModelIconID(model.Model)), info.Tone
}

// fastBlocked 是暂时不能切换快速档位的原因。
func (v *composerView) fastBlocked() string {
	switch {
	case v.running():
		return "当前回合正在运行，结束后可切换"
	case v.compacting():
		return "正在压缩上下文，请稍候"
	case v.s.model.pending.Get() != nil:
		return "正在切换模型，请稍候"
	}
	return ""
}

func percent(value float64) string { return strconv.FormatFloat(value, 'f', -1, 64) + "%" }

// usage 是上下文占用，悬停或点击均展示组成明细。
func (v *composerView) usage() {
	ui.OnCleanup(v.usageMenu.close)
	usage := func() Usage {
		if usage := v.state().Usage; usage != nil {
			return *usage
		}
		return Usage{}
	}
	approx := func(u Usage) string {
		if u.Estimated {
			return "≈ " + u.CompactUsed
		}
		return u.CompactUsed
	}
	label := func() string {
		u := usage()
		if u.CapacityUnknown {
			return "模型容量未知，最近请求输入 " + u.Used + " tokens"
		}
		return "上下文已使用 " + percent(u.Percent)
	}
	hovered, focused := ui.NewSignal(false), ui.NewSignal(false)
	button := ui.ButtonBase().Label(label).FocusRing(false).
		OnClick(v.usageMenu.click).
		OnHover(func(in bool) {
			hovered.Set(in)
			v.usageMenu.onHover(in)
		}).
		OnFocus(focused.Set).Style(
		st.Height(30), st.Align(st.Center), st.Gap(4), st.Padding(0, 6), st.Radius(8), st.TextColor(kit.Tertiary), kit.Font(11), kit.Tabular,
		st.Hover(st.Background(kit.Hover), st.TextColor(kit.Secondary)),
		st.FocusVisible(st.TextColor(kit.Secondary)),
		st.When(v.usageMenu.open, st.Background(kit.Hover), st.TextColor(kit.Secondary)),
		st.Pressed(st.Scale(0.96)), kit.FocusRing, kit.Interactive(160*time.Millisecond),
	).Children(func() {
		ui.Show(func() bool { return !usage().CapacityUnknown }, func() {
			ring := ui.Box().Style(st.Size(17), st.NoShrink(true))
			ringColor := func() st.Color {
				if hovered.Peek() || focused.Peek() || v.usageMenu.open.Peek() {
					return kit.Secondary
				}
				return kit.Tertiary
			}
			ring.Draw(func(p *ui.Painter, r ui.Rect) { drawRing(p, r, usage().FillPercent, ringColor()) })
			ui.Effect(func() { usage(); hovered.Get(); focused.Get(); v.usageMenu.open.Get(); ring.Repaint() })
		})
		ui.Text(func() string {
			u := usage()
			if u.CapacityUnknown {
				return approx(u) + " tokens"
			}
			return percent(u.Percent)
		}).Style(st.NoWrap(true))
	})
	kit.Popover(button, v.usageMenu.open, "上下文容量", 350, ui.Placement{Side: ui.SideTop, Align: st.End}, func(panel ui.Element) {
		v.usageMenu.hoverPanel(panel).Style(
			st.Padding(14), st.TextColor(kit.Secondary),
		)
		ui.Dynamic(func() { usageDetail(usage(), approx(usage())) })
	})
}

var usageCategoryColors = map[string]st.Color{
	"messages":     kit.Mix(kit.Accent, kit.Raised, 1),
	"mcpTools":     kit.Mix(kit.Accent, kit.Raised, 0.82),
	"systemTools":  kit.Mix(kit.Accent, kit.Raised, 0.67),
	"skills":       kit.Mix(kit.Accent, kit.Raised, 0.54),
	"systemPrompt": kit.Mix(kit.Accent, kit.Raised, 0.43),
	"other":        kit.Mix(kit.Accent, kit.Raised, 0.33),
}

func drawRing(p *ui.Painter, r ui.Rect, fill float32, color st.Color) {
	const width, radius = 2.5 * 17 / 20, 7.5 * 17 / 20
	const size = 2*radius + width
	area := ui.Rect{X: r.X + (r.W-size)/2, Y: r.Y + (r.H-size)/2, W: size, H: size}
	kit.DrawArc(p, area, width, 0, 1, kit.BorderStrong)
	if fill > 0 {
		kit.DrawArc(p, area, width, 0, min(fill, 100)/100, color)
	}
}

func usageDetail(u Usage, used string) {
	strong := st.Of(st.TextColor(kit.Text), st.FontWeight(st.Medium), st.NoWrap(true))
	bar := func(id string) st.Color {
		if color, ok := usageCategoryColors[id]; ok {
			return color
		}
		return kit.Raised
	}
	row := func(content func(), value string) ui.Element {
		return ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			content()
			ui.Text(value).Style(strong)
		})
	}
	ui.Column().Style(st.Width(320), st.Gap(12), kit.Font(11), st.LineHeight(1.45), kit.Tabular).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Baseline), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			title, value := "上下文容量", used+" / "+u.CompactMax+" ("+percent(u.Percent)+")"
			if u.CapacityUnknown {
				title, value = "上下文容量未知", used+" tokens"
			}
			ui.Text(title).Style(strong)
			ui.Text(value).Style(kit.Font(11*0.93), st.NoWrap(true))
		})
		if !u.CapacityUnknown || len(u.Categories) > 0 {
			ui.Row().Style(st.Width(st.Fill), st.Height(7), st.Radius(4), st.Overflow(st.Clip), st.Background(kit.Hover)).Children(func() {
				for _, category := range u.Categories {
					ui.Box().Style(st.Height(st.Fill), st.NoShrink(true), st.Width(st.Percent(category.Width)), st.Background(bar(category.ID)))
				}
				if len(u.Categories) == 0 {
					ui.Box().Style(st.Height(st.Fill), st.Width(st.Percent(u.FillPercent)), st.Background(bar("messages")))
				}
			})
		}
		if len(u.Categories) > 0 {
			ui.Column().Style(st.Width(st.Fill), st.Gap(7)).Children(func() {
				for _, category := range u.Categories {
					row(func() {
						ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
							ui.Box().Style(st.Size(8), st.Radius(4), st.Background(bar(category.ID)))
							ui.Text(category.Label)
						})
					}, category.Percent+"%")
				}
			})
		}
		note := "发送消息后更新上下文组成"
		if len(u.Categories) > 0 {
			note = "最近请求输入；分类按发送内容估算"
		}
		if u.CapacityUnknown {
			note += " · 容量未知，无法计算占用比例"
			if len(u.Categories) > 0 {
				note += "；分类占比以输入总量为分母"
			}
		}
		ui.Text(note).Style(kit.Font(11*0.9), st.TextColor(kit.Tertiary))
		row(func() { ui.Text("平均缓存命中率") }, u.CacheHitRate).Style(st.PaddingTop(11), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border))
	})
}
