package settings

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// detail 是设置里的二级弹窗。
type detail struct {
	label string
	width float32
	// busy 为真时不能关闭；edited 为真时点击外部不关闭，避免丢掉填写的内容。
	busy, edited func() bool
	close        func()
}

// layer 在设置上方显示二级弹窗，内容从上到下排列。
func (c *Center) layer(d detail, content func()) {
	if d.busy == nil {
		d.busy = never
	}
	if d.edited == nil {
		d.edited = never
	}
	ui.Overlay(func() {
		window := ui.Current().Size()
		ui.Column().Modal().Style(st.Position(st.Absolute), st.Insets(0), st.Padding(24), st.Align(st.Center), st.Justify(st.Center)).OverlayShortcut(0, ui.KeyEscape, func() {
			if !ui.Untrack(d.busy) {
				d.close()
			}
		}).Children(func() {
			ui.Box().Style(st.Position(st.Absolute), st.Insets(0)).Material(kit.Frost{Blur: 3, Tint: kit.DialogOverlay}).OnPressInside(func() {
				if !ui.Untrack(d.busy) && !ui.Untrack(d.edited) {
					d.close()
				}
			})
			ui.Column().Role(ui.RoleDialog).Label(d.label).Style(
				body, st.Width(d.width), st.MaxWidth(st.Percent(100)), st.MaxHeight(func() float32 { return min(760, window.Get().Height-96) }), st.Overflow(st.Clip), st.Radius(16), st.BorderWidth(1), st.BorderColor(kit.BorderStrong), st.Background(kit.Raised),
				st.Shadow(st.BoxShadow{Y: 18, Blur: 48, Color: kit.ShadowHeavy}),
			).Children(content)
		})
	})
}

// detailHeader 是二级弹窗的标题栏。
func detailHeader[T, D ui.StringValue](title T, about D, close func()) {
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(12), st.Padding(16, 20), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border)).Children(func() {
		ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
			ui.Text(title).Role(ui.RoleHeading).Style(kit.Font(16), st.FontWeight(st.Semibold))
			switch about := any(about).(type) {
			case string:
				if about != "" {
					ui.Text(about).Style(kit.Font(10.5), st.LineHeight(1.667), st.TextColor(kit.Tertiary))
				}
			case func() string:
				ui.Text(about).Style(kit.Font(10.5), st.LineHeight(1.667), st.TextColor(kit.Tertiary))
			}
		})
		kit.FilledIconButton("close", 28, 16, "关闭", close).Style(st.Radius(999))
	})
}

// detailBody 是二级弹窗里可滚动的内容。
func detailBody(content func()) ui.Element {
	return ui.ScrollView().Style(st.Width(st.Fill), st.Shrink(1), st.MinHeight(0), st.Padding(16, 20), st.Gap(22)).Children(content)
}

// detailFooter 是二级弹窗底部的按钮行。
func detailFooter(content func()) {
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.End), st.Gap(8), st.Padding(12, 20), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border)).Children(content)
}

// questionView 显示当前的确认。初始焦点在「取消」上，回车不会直接执行破坏性操作。
func (c *Center) questionView() {
	ui.DynamicOn(c.asking.Get, func(q *question) {
		if q == nil {
			return
		}
		finish := func(next func()) func() {
			return func() {
				c.asking.Set(nil)
				if next != nil {
					next()
				}
			}
		}
		c.layer(detail{label: q.title, width: 430, close: finish(q.no)}, func() {
			ui.Column().Role(ui.RoleAlertDialog).Label(q.title).Style(st.Width(st.Fill), st.Padding(20)).Children(func() {
				ui.Text(q.title).Role(ui.RoleHeading).Style(kit.Font(16), st.FontWeight(st.Semibold), st.MarginBottom(8))
				if q.text != "" {
					ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(240), st.MarginBottom(18)).Children(func() { ui.Text(q.text).Style(kit.Font(13), st.LineHeight(1.6), st.TextColor(kit.Secondary)) })
				}
				ui.Row().Style(st.Width(st.Fill), st.Justify(st.End), st.Gap(8)).Children(func() {
					button("取消", secondary, finish(q.no)).AutoFocus()
					look := danger
					if q.plain {
						look = primary
					}
					button(q.action, look, finish(q.yes))
				})
			})
		})
	})
}
