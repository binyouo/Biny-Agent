package settings

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestNumberFieldSteps(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("聊天")
	const label = "保留最近消息数"
	want := func(step, value string) {
		t.Helper()
		if info, _ := r.control(label, fieldRoles...); info.Value != value {
			t.Fatalf("%s后应为 %s，实际 %s", step, value, info.Value)
		}
	}
	r.enter(label, "12")
	r.press(ui.KeyUp)
	want("按上方向键", "13")
	r.click("减少" + label)
	r.click("减少" + label)
	want("点两次减少", "11")

	info, _ := r.control(label, fieldRoles...)
	over := ui.Point{X: info.Bounds.X + 20, Y: info.Bounds.Y + info.Bounds.H/2}
	wheel := func(dy float32) { r.Scroll(over, 0, dy); r.settle() }
	wheel(-wheelStep / 2)
	want("滚动不足一步", "11")
	wheel(-wheelStep / 2)
	want("向上滚动一步", "12")
	r.SendScroll(over, ui.ScrollEvent{DY: -200, Precise: true, Momentum: true})
	want("惯性滚动", "12")
	wheel(wheelStep * 1000)
	want("滚到最小值", "1")
	if input := r.saved(); num(input, "compaction", "keepRecentMessages") != 1 {
		t.Errorf("步进后的值没有保存：%v", input["compaction"])
	}

	// 没有聚焦时滚轮归页面，数值不变。
	r.click("启用自动压缩")
	info, _ = r.control(label, fieldRoles...)
	r.Scroll(ui.Point{X: info.Bounds.X + 20, Y: info.Bounds.Y + info.Bounds.H/2}, 0, -wheelStep*3)
	r.settle()
	want("未聚焦时滚动", "1")
}
