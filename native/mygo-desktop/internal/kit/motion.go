package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 弹簧参数：Snappy 有几乎看不出的回弹，Lively 用于开关、勾选等需要存在感的反馈。
var (
	Snappy = ui.Animation{Spring: ui.SpringOptions{Duration: 280 * time.Millisecond, Bounce: 0.14}}
	Lively = ui.Animation{Spring: ui.SpringOptions{Duration: 320 * time.Millisecond, Bounce: 0.30}}
)

// PressScale 为可点击控件提供克制的按压反馈。
var PressScale = st.Of(
	st.Pressed(st.Scale(0.97)),
	ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: Quick, Ease: EaseHover}, Colors: true, Opacity: true, Pose: true, Shadow: true}),
)

// Interactive 过渡背景、描边、文字、透明度和微位移。按压用弹簧，松手时轻微回弹。
func Interactive(duration time.Duration) st.Attr {
	return ui.Animate(&ui.Transition{Animation: ui.Animation{Spring: ui.SpringOptions{Duration: duration * 17 / 10, Bounce: 0.2}}, Colors: true, Opacity: true, Pose: true, Shadow: true})
}

// FadeRise 让新出现或切换的卡片、横幅和面板以短淡入和微上浮进场、对称退场。
func FadeRise(duration time.Duration, offsetY float32) st.Attr {
	return st.Of(
		ui.Animate(&ui.Transition{
			Animation:    ui.Animation{Duration: duration, Ease: EaseEmphasized},
			Opacity:      true,
			Pose:         true,
			ExitDuration: Quick,
		}),
		st.Enter(st.Opacity(0), st.Y(offsetY)),
		st.Exit(st.Opacity(0), st.Y(offsetY/2)),
	)
}

// PopIn 让悬浮按钮、气泡和徽章带轻缩放平滑出现与退场。
func PopIn(duration time.Duration) st.Attr {
	return st.Of(
		ui.Animate(&ui.Transition{
			Animation:    ui.Animation{Spring: ui.SpringOptions{Duration: duration * 2, Bounce: 0.24}},
			Opacity:      true,
			Pose:         true,
			ExitDuration: Quick,
		}),
		st.Enter(st.Opacity(0), st.Y(6), st.Scale(0.92)),
		st.Exit(st.Opacity(0), st.Y(4), st.Scale(0.94)),
	)
}

// SlidingThumb 在分段标签或页签里渲染平滑滑动的选中滑块（SwiftUI matchedGeometryEffect）。
func SlidingThumb(match any, radius float32) ui.Element {
	return ui.Box().IgnoreInput(true).Style(
		st.Position(st.Absolute), st.Insets(0), st.ZIndex(-1), st.Radius(radius),
		st.Background(SegmentThumb),
		ThumbShadow,
		ui.Animate(&ui.Transition{Animation: Snappy, Match: match}),
	)
}

// Chevron180 是平滑旋转 180° 的展开箭头（收起朝下，展开朝上）。
func Chevron180(open func() bool, size float32) ui.Element {
	return ui.Box().Style(
		st.Size(size), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center),
		st.Rotate(0), st.When(open, st.Rotate(180)),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: Base, Ease: EaseEmphasized}, Pose: true, Colors: true, Opacity: true}),
	).Children(func() { Icon("chevron", size) })
}

// Chevron90 是平滑旋转 90° 的折叠箭头（收起朝右，展开朝下）。
func Chevron90(open func() bool, size float32) ui.Element {
	return ui.Box().Style(
		st.Size(size), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center),
		st.Rotate(-90), st.When(open, st.Rotate(0)),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: Base, Ease: EaseEmphasized}, Pose: true, Colors: true, Opacity: true}),
	).Children(func() { Icon("chevron", size) })
}
