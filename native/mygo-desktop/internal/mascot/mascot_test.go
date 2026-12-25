package mascot

import (
	"bytes"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func shot(t *testing.T, tester *ui.Tester, name string) {
	dir := os.Getenv("BINY_MYGO_SHOTS")
	if dir == "" {
		return
	}
	file, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if err := png.Encode(file, tester.Image()); err != nil {
		t.Fatal(err)
	}
}

func newTester(t *testing.T, state *ui.Signal[State], pointer *ui.Signal[kit.PointerAt], size float32) (*ui.Tester, *Mascot) {
	var m *Mascot
	tester := ui.NewTester(func() {
		ui.Box().Style(st.Size(size), st.Padding(size/10), st.Background(kit.Sidebar)).Children(func() {
			m = New(state.Get, pointer)
			// 固定起点，截图每次相同。
			m.actor.seed, m.actor.random = 3, func() float64 { return 0.5 }
			m.View()
		})
	}, size, size)
	t.Cleanup(tester.Close)
	return tester, m
}

// 每种作息、活动和情绪都画得出来，而且看得出区别。
func TestExpressions(t *testing.T) {
	states := map[string]State{"rest": {}}
	for _, vital := range []string{"tired", "sleepy", "sleeping"} {
		states["vital-"+vital] = State{Vital: vital}
	}
	for act := range actText {
		states["act-"+act] = State{Act: act}
	}
	for _, mood := range []string{"content", "happy", "excited", "shy", "surprised", "nervous", "annoyed", "low", "upset"} {
		states["mood-"+mood] = State{Mood: mood}
	}
	states["sleeping-work"] = State{Vital: "sleeping", Act: "work"}
	// 大图只在留截图时画，平时用接近侧栏的大小。
	size := float32(80)
	if os.Getenv("BINY_MYGO_SHOTS") != "" {
		size = 240
	}
	seen := map[string]string{}
	for name, state := range states {
		tester, _ := newTester(t, ui.NewSignal(state), ui.NewSignal(kit.PointerAt{}), size)
		tester.Advance(1500 * time.Millisecond)
		pixels := string(tester.Image().Pix)
		if other, same := seen[pixels]; same {
			t.Errorf("%s 与 %s 画得一样", name, other)
		}
		seen[pixels] = name
		shot(t, tester, "mascot-"+name)
	}
}

func TestFollowsPointer(t *testing.T) {
	still := func(at kit.PointerAt) []byte {
		pointer := ui.NewSignal(kit.PointerAt{})
		tester, _ := newTester(t, ui.NewSignal(State{}), pointer, 80)
		tester.Advance(100 * time.Millisecond)
		pointer.Set(at)
		tester.Advance(time.Second)
		return bytes.Clone(tester.Image().Pix)
	}
	if bytes.Equal(still(kit.PointerAt{X: 1200, Y: 100, Inside: true}), still(kit.PointerAt{X: -1200, Y: 100, Inside: true})) {
		t.Error("指针在两边时视线没有区别")
	}
}
