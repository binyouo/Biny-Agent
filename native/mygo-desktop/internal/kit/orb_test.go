package kit

import (
	"testing"
	"time"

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
