package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// caretDrawn 判断自绘光标是否画在输入框的真实光标位置：竖条明显比底色亮或暗。
// 底色取自输入框左侧的留白：光标旁边可能正好是文字的笔画，位置随字体变化。
func (r *rig) caretDrawn() bool {
	at, ok := r.TextCaret()
	if !ok {
		return false
	}
	img := r.Image()
	scale := float32(img.Bounds().Dx()) / 1240
	level := func(x, y float32) int {
		c := img.RGBAAt(int(x*scale), int(y*scale))
		return int(c.R) + int(c.G) + int(c.B)
	}
	middle, blank := at.Y+at.H/2, r.bounds("任务输入").X-6
	for _, y := range []float32{middle - 6, middle, middle + 6} {
		if diff := level(at.X+1.2, y) - level(blank, y); diff < 200 && diff > -200 {
			return false
		}
	}
	return true
}

func (r *rig) wantCaret(when string) {
	r.t.Helper()
	if !r.caretDrawn() {
		at, _ := r.TextCaret()
		r.t.Errorf("%s：光标没有画在 %v", when, at)
	}
}

func TestCaretFollowsWrapsScrollAndComposition(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	rest := func() { r.settle(); r.Advance(300 * time.Millisecond) }
	press := func(when string, mods ui.Modifiers, key ui.Key) {
		t.Helper()
		r.Key(mods, key)
		rest()
		r.wantCaret(when)
	}
	r.typeMessage(strings.Repeat("中", 80))
	rest()
	r.wantCaret("自动换行后")
	// Home 和 Ctrl+End 在 macOS、Linux 上都有效，⌘ 加方向键只在 macOS 上有效。
	press("移到行首", 0, ui.KeyHome)
	row, _ := r.TextCaret()
	press("向左越过自动换行", 0, ui.KeyLeft)
	if at, _ := r.TextCaret(); at.Y >= row.Y {
		t.Fatalf("没有回到上一行末尾：%v → %v", row, at)
	}
	press("再向左", 0, ui.KeyLeft)
	press("向右", 0, ui.KeyRight)
	press("向右越过自动换行", 0, ui.KeyRight)

	press("移到末尾", ui.Ctrl, ui.KeyEnd)
	// 超过最大高度后开始滚动，换行的第一帧就要到位。
	for range 10 {
		r.Key(ui.Shift, ui.KeyEnter)
		r.wantCaret("换行的第一帧")
		rest()
	}

	r.Compose("ni hao", 3)
	r.wantCaret("组字的第一帧")
	rest()
	r.wantCaret("组字")
	r.Compose("ni hao", 6)
	r.wantCaret("组字中移动")
	r.Type("你")
	rest()
	r.wantCaret("上屏后")
}

func TestCaretComposesInEmptyInput(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.typeMessage("")
	r.wantCaret("空输入框")
	r.Compose(strings.Repeat("ni ", 70), 210)
	r.settle()
	r.Advance(300 * time.Millisecond)
	r.wantCaret("空输入框里的长组字")
}

func TestCaretHidesInBackgroundWindow(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.typeMessage("你好")
	r.settle()
	r.Advance(300 * time.Millisecond)
	r.wantCaret("前台")
	r.SetWindowActive(false)
	r.settle()
	if r.caretDrawn() {
		t.Error("窗口不在前台时仍显示光标")
	}
	r.SetWindowActive(true)
	r.settle()
	r.wantCaret("回到前台")
}

func TestCaretMotionMatchesInput(t *testing.T) {
	start := time.Unix(100, 0)
	d := &decorations{}
	state := func(text string, at int) caretState { return caretState{text: text, at: caretAt{at, at}} }
	step := func(name string, from, to caretState, at time.Duration, want caretMotion) {
		t.Helper()
		if got := d.motion(from, to, start.Add(at)); got != want {
			t.Errorf("%s：%d，应为 %d", name, got, want)
		}
	}
	step("停顿后输入", state("", 0), state("a", 1), 0, caretGlide)
	step("连续输入", state("a", 1), state("ab", 2), 50*time.Millisecond, caretSnap)
	step("连续删除", state("ab", 2), state("a", 1), 100*time.Millisecond, caretSnap)
	step("停顿后删除", state("ab", 2), state("a", 1), time.Second, caretJump)
	step("方向键", state("ab", 2), state("ab", 1), 2*time.Second, caretJump)
	step("没有变化", state("ab", 1), state("ab", 1), 2*time.Second, caretSnap)
	d.pressed = true
	step("点按", state("ab", 1), state("ab", 2), 3*time.Second, caretGlide)
	step("点按之后的方向键", state("ab", 2), state("ab", 1), 4*time.Second, caretJump)
}
