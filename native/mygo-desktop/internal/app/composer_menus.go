package app

import (
	"strconv"
	"strings"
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

// hoverMenu 是鼠标停留就展开的菜单。移进面板保持打开，离开按钮和面板后稍等再收起；别的菜单开着时不抢。
type hoverMenu struct {
	open *ui.Signal[bool]
	// focus 为真时打开后把焦点移进面板，悬停展开则把焦点留在输入框。
	focus   *ui.Signal[bool]
	others  []*hoverMenu
	enabled func() bool
	cancel  func()
}

func newHoverMenu() *hoverMenu {
	return &hoverMenu{open: ui.NewSignal(false), focus: ui.NewSignal(false), enabled: func() bool { return true }, cancel: func() {}}
}

func (m *hoverMenu) hover(el ui.Element) ui.Element {
	c := ui.Current()
	return el.OnHover(func(in bool) {
		m.cancel()
		if in && !ui.Untrack(m.enabled) {
			return
		}
		delay := hoverClose
		if in {
			delay = hoverOpen
		}
		m.cancel = c.After(delay, func() {
			if !in {
				m.open.Set(false)
				return
			}
			for _, other := range m.others {
				if other.open.Peek() {
					return
				}
			}
			m.focus.Set(false)
			m.open.Set(true)
		})
	})
}

func (m *hoverMenu) click() {
	m.cancel()
	m.focus.Set(true)
	m.open.Set(true)
}

// switchBlocked 是暂时不能切换模型和推理强度的原因。
func (v *composerView) switchBlocked() string {
	switch {
	case v.projectID == "":
		return "请先打开一个项目。"
	case v.state().Conflict != "":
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

func thinkingLabel(level string) string {
	if level == "xhigh" {
		return "XHigh"
	}
	if level == "" {
		return ""
	}
	return strings.ToUpper(level[:1]) + level[1:]
}

func (v *composerView) thinkingButton() {
	level := func() string { _, level, _ := v.s.currentModel(); return level }
	blocked := func() bool { return v.switchBlocked() != "" }
	v.thinking.closeWhen(blocked)
	button := action{
		label: func() string { return "推理强度 " + thinkingLabel(level()) }, blocked: blocked, run: v.thinking.click,
		tip: func() string {
			if v.running() && !v.thinking.open.Get() {
				return firstOf(v.switchBlocked(), "推理强度用于后续回合")
			}
			return v.switchBlocked()
		},
	}.button(func() {
		kit.Icon("lightbulb", 14)
		ui.Text(func() string { return thinkingLabel(level()) }).Style(st.NoWrap(true))
	}).Style(pill, st.NoShrink(true), st.When(v.thinking.open, st.Background(kit.AccentSoft), st.TextColor(kit.Accent)))
	v.thinking.hover(button)
	kit.Popover(button, v.thinking.open, "推理强度", 168, ui.Placement{Side: ui.SideTop}, func(panel ui.Element) {
		v.thinking.hover(panel).Style(st.Padding(4), st.Shadow(st.BoxShadow{Y: 12, Blur: 36, Color: kit.ShadowHeavy}))
		v.thinkingMenu(level())
	})
}

func (v *composerView) thinkingMenu(current string) {
	model, _, _ := v.s.currentModel()
	ui.Text("推理强度").Style(st.Padding(6, 8, 4, 8), kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Tertiary))
	rows := ui.Column().Role(ui.RoleMenu).Label("选择推理强度").Style(st.Width(st.Fill))
	rows.Children(func() {
		var items []ui.Element
		var chosen ui.Element
		for _, level := range model.Levels() {
			selected := level == current
			weight := st.Regular
			if selected {
				weight = st.Medium
			}
			row := ui.ButtonBase().Role(ui.RoleMenuItemRadio).Label(thinkingLabel(level)).Checked(selected).FocusRing(false).OnClick(func() {
				v.thinking.open.Set(false)
				v.s.SelectModel(model.Alias, level)
			}).Style(
				st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Width(st.Fill), st.MinHeight(kit.Scaled(30)), st.Padding(0, 8), st.Radius(8), kit.Font(13), st.FontWeight(weight),
				st.Hover(st.Background(kit.Hover)), st.Focused(st.Background(kit.Hover)), kit.FocusRing,
			).Children(func() {
				ui.Text(thinkingLabel(level))
				if selected {
					kit.Icon("check", 14)
				}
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
		label: name, blocked: blocked, run: func() { v.models.open.Set(!v.models.open.Peek()) },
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
		ui.Dynamic(func() {
			if model, _, ok := s.currentModel(); ok {
				icon, tone := s.modelIcon(model)
				ui.Row().Style(st.Size(16), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center)).Children(func() { kit.ProviderIcon(icon, tone, 15) })
			}
		})
		ui.Text(name).Style(st.SingleLine(true), st.MinWidth(0))
		kit.Icon("chevron", 12)
	}).Style(pill, st.When(v.models.open, st.Background(kit.AccentSoft), st.TextColor(kit.Accent)))
	parts.ModelPicker{
		Models: func() []desk.Model {
			if workspace := s.workspace.Get(); len(workspace.PickerModels) > 0 {
				return workspace.PickerModels
			}
			return s.workspace.Get().Models
		},
		Current: func() string { model, _, _ := s.currentModel(); return model.Alias },
		Select:  s.chooseModel, OpenSettings: func() { s.OpenSettings("模型") }, Collapsed: s.collapsedModels,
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

func (v *composerView) fastButton() {
	blocked := func() string {
		switch {
		case v.running():
			return "当前回合正在运行，结束后可切换快速档位。"
		case v.compacting():
			return "正在压缩上下文，请稍候。"
		case v.s.model.pending.Get() != nil:
			return "正在切换模型，请稍候。"
		}
		return ""
	}
	action{
		label: text("快速"), blocked: func() bool { return blocked() != "" }, run: func() { v.setFastMode(!ui.Untrack(v.fastMode)) },
		tip: func() string {
			if v.fastMode() {
				return firstOf(blocked(), "使用优先服务档位")
			}
			return firstOf(blocked(), "启用优先服务档位")
		},
	}.button(func() { ui.Text("快速").Style(st.NoWrap(true)) }).Checked(v.fastMode).Style(pill, st.NoShrink(true), st.When(v.fastMode, st.Background(kit.AccentSoft), st.TextColor(kit.Accent), st.Hover(st.Background(kit.AccentSoft), st.TextColor(kit.Accent))))
}

func percent(value float64) string { return strconv.FormatFloat(value, 'f', -1, 64) + "%" }

// usage 是上下文占用，悬停显示组成。
func (v *composerView) usage() {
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
	row := ui.Row().Role(ui.RoleStatus).Label(label).Focusable().FocusRing(false).
		OnHover(hovered.Set).OnFocus(focused.Set).Style(
		st.Height(30), st.Align(st.Center), st.Gap(4), st.Padding(0, 6), st.Radius(8), st.TextColor(kit.Tertiary), kit.Font(11), kit.Tabular, st.Hover(st.TextColor(kit.Secondary)), st.FocusVisible(st.TextColor(kit.Secondary)), kit.FocusRing,
	).Children(func() {
		ui.Show(func() bool { return !usage().CapacityUnknown }, func() {
			ring := ui.Box().Style(st.Size(17), st.NoShrink(true))
			ringColor := func() st.Color {
				if hovered.Peek() || focused.Peek() {
					return kit.Secondary
				}
				return kit.Tertiary
			}
			ring.Draw(func(p *ui.Painter, r ui.Rect) { drawRing(p, r, usage().FillPercent, ringColor()) })
			ui.Effect(func() { usage(); hovered.Get(); focused.Get(); ring.Repaint() })
		})
		ui.Text(func() string {
			u := usage()
			if u.CapacityUnknown {
				return approx(u) + " tokens"
			}
			return percent(u.Percent)
		}).Style(st.NoWrap(true))
	})
	ui.TooltipBase(row, label, func(tip ui.Element) {
		tip.Style(
			st.MaxWidth(380), st.Padding(14), st.BorderWidth(1), st.BorderColor(kit.BorderStrong), st.Radius(12),
			st.TextColor(kit.Secondary), st.Background(kit.Raised), st.Shadow(st.BoxShadow{Y: 8, Blur: 24, Color: kit.ShadowHeavy}),
			ui.Animate(&ui.Transition{
				Animation:    ui.Animation{Duration: kit.Quick, Ease: kit.EaseEmphasized},
				Opacity:      true,
				Pose:         true,
				ExitDuration: 90 * time.Millisecond,
				Flip:         true,
			}),
			st.Enter(st.Opacity(0), st.Y(4), st.Scale(0.97)),
			st.Exit(st.Opacity(0), st.Y(2), st.Scale(0.98)),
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
