package panels

import (
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func TestFilePanelSizing(t *testing.T) {
	controls := kit.WindowControls
	kit.WindowControls = func() float32 { return 0 }
	t.Cleanup(func() { kit.WindowControls = controls })
	for _, tc := range []struct{ width, window, sidebar, want float32 }{
		{650, 1000, 0, 450}, {650, 700, 0, 300}, {700, 700, 0, 300}, {650, 1000, 260, 380}, {650, 900, 260, 300}, {650, 700, 260, 300}, {900, 1600, 280, 900}, {1200, 1600, 280, 960}, {200, 1600, 280, 300}, {460.5, 1600, 280, 461}, {800, 222, 0, 222}, {1000, 1199.5, 280, 559},
	} {
		if got := filePanelWidth(tc.width, tc.window, tc.sidebar); got != tc.want {
			t.Errorf("%+v: %v", tc, got)
		}
	}
}
