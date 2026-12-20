package kit

import (
	"bytes"
	"testing"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestThinkingOrbAllModesRenderCleanly(t *testing.T) {
	modes := []string{OrbWorking, OrbSearching, OrbSolving, OrbConnecting, OrbWeaving, OrbShaping, ""}
	current := ui.NewSignal(OrbWorking)
	paused := ui.NewSignal(false)
	tester := ui.NewTester(func() {
		ui.Row().Children(func() {
			ThinkingOrb(current.Get, 20, paused.Get)
			Orb(OrbSolving, 16)
		})
	}, 120, 60)
	defer tester.Close()

	for _, mode := range modes {
		current.Set(mode)
		tester.Advance(32 * time.Millisecond)
		tester.Advance(32 * time.Millisecond)
	}
	paused.Set(true)
	tester.Advance(32 * time.Millisecond)

	// 思考球和 Fade 不应耗尽 style.LightDark 的全局 224 槽位上限。
	if _, _, ok := Fade(Soft, 0.55).Pair(); !ok {
		t.Fatal("Fade(Soft, 0.55) lost its LightDark theme pair")
	}
	if _, _, ok := orbInk(0.42, 0.8).Pair(); !ok {
		t.Fatal("orbInk lost its LightDark theme pair")
	}
}

func TestRevealLazyMount(t *testing.T) {
	open := ui.NewSignal(false)
	mounted := 0
	tester := ui.NewTester(func() {
		Reveal(open.Get, func() {
			mounted++
			ui.Text("已展开内容")
		})
	}, 240, 120)
	defer tester.Close()

	if mounted != 0 {
		t.Fatalf("expected lazy mount when closed, got %d", mounted)
	}
	open.Set(true)
	tester.Advance(300 * time.Millisecond)
	if mounted != 1 {
		t.Fatalf("expected content mounted once after opening, got %d", mounted)
	}
	if _, ok := tester.Find("已展开内容"); !ok {
		t.Fatal("expected revealed content to be visible")
	}
	open.Set(false)
	tester.Advance(300 * time.Millisecond)
	if _, ok := tester.Find("已展开内容"); ok {
		t.Fatal("expected revealed content to hide after closing")
	}
}

func TestThinkingOrbAnimatesWithFrameClock(t *testing.T) {
	tester := ui.NewTester(func() {
		ui.Box().Style(st.Size(60, 60)).Children(func() { ThinkingOrb(func() string { return OrbConnecting }, 20, nil) })
	}, 60, 60)
	defer tester.Close()
	tester.Frame()
	start := tester.Image()
	moved := false
	for range 20 {
		tester.Frame()
		if !bytes.Equal(start.Pix, tester.Image().Pix) {
			moved = true
			break
		}
	}
	if !moved {
		t.Fatal("思考球应随帧时钟推进")
	}

	paused := ui.NewTester(func() {
		ui.Box().Style(st.Size(60, 60)).Children(func() { ThinkingOrb(func() string { return OrbConnecting }, 20, func() bool { return true }) })
	}, 60, 60)
	defer paused.Close()
	paused.Frame()
	still := bytes.Clone(paused.Image().Pix)
	paused.Advance(300 * time.Millisecond)
	if !bytes.Equal(still, paused.Image().Pix) {
		t.Fatal("暂停时思考球不应继续重绘")
	}
}
