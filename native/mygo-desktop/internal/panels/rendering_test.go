package panels

import "testing"

func TestRenderingTabs(t *testing.T) {
	a := RenderingPanel{Language: "mermaid", Source: "a"}
	b := RenderingPanel{Language: "mermaid", Source: "b"}
	first := renderings{}.open(a)
	second := first.scale(25).update(func(tab *renderingTab) { tab.raw = true }).open(b)
	if first.items[0].raw || first.items[0].zoom != 0 {
		t.Fatal("mutated previous state")
	}
	if len(second.items) != 2 || second.active != 1 || second.items[1].raw {
		t.Fatal("did not select new diagram")
	}
	reopened := second.open(a)
	if reopened.active != 0 || len(reopened.items) != 2 || !reopened.items[0].raw || reopened.items[0].zoom != 125 {
		t.Fatal("duplicate tab or lost view")
	}
	for delta, want := range map[int]int{0: 0, 25: 150, 400: 400, -400: 25} {
		if got := reopened.scale(delta).items[0].zoom; got != want {
			t.Fatalf("zoom %d got %d", delta, got)
		}
	}
	if last := reopened.move(-1).close(); len(last.items) != 1 || last.items[0].Source != "a" || last.active != 0 || len(last.close().items) != 0 {
		t.Fatal("close did not select neighbor")
	}
}
