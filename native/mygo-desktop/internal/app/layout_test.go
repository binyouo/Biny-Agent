package app

import (
	"github.com/egoist/mygo/ui"
	"math"
	"testing"
	"time"
)

func TestSidebarSizing(t *testing.T) {
	for _, tc := range []struct{ width, want float32 }{{300, 300}, {300.4, 300}, {300.5, 301}, {10, 200}, {10000, 400}, {float32(math.NaN()), 260}, {float32(math.Inf(1)), 260}} {
		if got := clampSidebarWidth(tc.width); got != tc.want {
			t.Errorf("width %v: %v != %v", tc.width, got, tc.want)
		}
	}
	for _, tc := range []struct {
		collapsed    bool
		phase        peekPhase
		visual, flow float32
	}{
		{false, peekIdle, 320, 320}, {true, peekIdle, 0, 0}, {true, peekOpen, 320, 0}, {true, peekClosing, 320, 0}, {true, peekPinning, 320, 320},
	} {
		v, f := sidebarWidths(tc.collapsed, tc.phase, 320)
		if v != tc.visual || f != tc.flow {
			t.Errorf("%+v: got %v/%v", tc, v, f)
		}
	}
}

func TestSidebarPinSurvivesBlur(t *testing.T) {
	r := newRig(t, 800, 600)
	r.ready(sessionOne)
	r.click("收起侧栏")
	r.Advance(time.Second)
	r.MoveTo(ui.Point{X: 5, Y: 300})
	r.Advance(time.Second)
	l := &r.store.side.layout
	l.toggle()
	if l.phase.Peek() != peekPinning {
		t.Fatal("pin did not start")
	}
	l.blur()
	r.Advance(time.Second)
	if l.phase.Peek() != peekIdle || l.collapsed.Peek() || l.flow.Peek() != l.width.Peek() {
		t.Fatal("focus change left pin unfinished")
	}
}
