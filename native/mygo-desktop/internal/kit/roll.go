package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 滚动换字、图标互换的位移、模糊和时长参照 Alma 桌面端（MIT，见 THIRD_PARTY_NOTICES.txt）。
var (
	rollEase = ui.CubicBezier(0.23, 1, 0.32, 1)

	// Rolling 让换掉的文字向上滚出，新文字从下方滚入。
	Rolling = st.Of(
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 260 * time.Millisecond, Ease: rollEase}, Opacity: true, Pose: true}),
		st.Enter(st.Opacity(0), st.Y(8), st.Blur(1.5)),
		st.Exit(st.Opacity(0), st.Y(-8), st.Blur(1.5)),
	)

	morphing = st.Of(
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 220 * time.Millisecond, Ease: rollEase}, Opacity: true, Pose: true}),
		st.Enter(st.Opacity(0), st.Scale(0.65), st.Blur(1.8)),
		st.Exit(st.Opacity(0), st.Scale(0.65), st.Blur(1.8)),
	)
)

// Roll 是会变的一小段文字，内容改变时滚动切换。
func Roll(text func() string, style ...st.Attr) ui.Element {
	return ui.ZStack().Style(st.MinWidth(0), st.Align(st.Start)).Children(func() {
		ui.DynamicOn(text, func(value string) {
			ui.Text(value).Style(st.Of(style...), st.SingleLine(true), st.MinWidth(0), Rolling)
		})
	})
}

// RollDigits 逐字滚动计时和计数，只有变了的那几位会动。位置从右往左数，9s 变 10s 时个位滚动、十位滚入。
func RollDigits(text func() string, style ...st.Attr) ui.Element {
	value := ui.NewMemo(text)
	return ui.Row().Role(ui.RoleGroup).Label(value.Get).Style(st.NoShrink(true)).Children(func() {
		ui.For(func() []int {
			places := make([]int, len([]rune(value.Get())))
			for i := range places {
				places[i] = len(places) - i
			}
			return places
		}, func(place int) int { return place }, func(place int) {
			Roll(func() string {
				runes := []rune(value.Get())
				if place > len(runes) {
					return ""
				}
				return string(runes[len(runes)-place])
			}, append([]st.Attr{Tabular}, style...)...).AccessHidden(true)
		})
	})
}

// MorphIcon 的图标随状态变化，旧图标缩小模糊着消失，新图标放大清晰着出现。
func MorphIcon(name func() string, size float32) ui.Element {
	return ui.ZStack().Style(st.Size(size), st.NoShrink(true)).Children(func() {
		ui.DynamicOn(name, func(name string) { Icon(name, size).Style(morphing) })
	})
}

// Glide 是跟着指针或键盘在一组选项之间滑动的底色。同一组传相同的 match，任一时刻只在当前那一项里出现。
func Glide(match any, radius float32) ui.Element {
	return ui.Box().IgnoreInput(true).Style(
		st.Position(st.Absolute), st.Insets(0), st.ZIndex(-1), st.Radius(radius), st.Background(HoverTint),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Spring: ui.SpringOptions{Duration: 240 * time.Millisecond, Bounce: 0.08}}, Opacity: true, Match: match, ExitDuration: 90 * time.Millisecond}),
		st.Enter(st.Opacity(0)), st.Exit(st.Opacity(0)),
	)
}
