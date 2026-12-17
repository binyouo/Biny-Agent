package panels

import (
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestBrowserAddress(t *testing.T) {
	for input, want := range map[string]string{"localhost:3000/app": "http://localhost:3000/app", "127.0.0.1:9000": "http://127.0.0.1:9000", "example.com": "https://example.com", "go test": "https://www.bing.com/search?q=go+test"} {
		if got, err := browserAddress(input, "bing"); err != nil || got != want {
			t.Fatalf("%s: %q %v", input, got, err)
		}
	}
	for _, input := range []string{"file:///tmp/a", "javascript:alert(document.domain)", "data:text/html,<script>", "https://me:password@example.com", "about:blank"} {
		if got, err := browserAddress(input, ""); err == nil {
			t.Errorf("%s -> %s", input, got)
		}
	}
}
func TestBrowserProjectTabs(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.open(Browser)
	r.click("新建无痕标签页")
	g := r.panels.browser.group("p1")
	first := g.current.Peek()
	if first == nil || !first.private {
		t.Fatal("缺少无痕标签页")
	}
	r.click("新建标签页")
	r.click("切换标签页")
	r.click("切换标签页")
	if g.current.Peek() != first {
		t.Fatal("未切换标签页")
	}
	original := r.project.Peek()
	r.project.Set(desk.Project{ID: "p2", Path: "/work/second"})
	r.settle()
	r.open(Browser)
	if other := r.panels.browser.group("p2"); len(other.tabs.Peek()) != 1 || other.current.Peek().private || other.current.Peek() == first {
		t.Fatal("项目之间泄漏标签页")
	}
	r.project.Set(original)
	r.settle()
	r.open(Browser)
	if g.current.Peek() != first {
		t.Fatal("切回项目后丢失原有标签页")
	}
	r.click("关闭标签页")
	if g.current.Peek() == first {
		t.Fatal("标签页未关闭")
	}
	r.clean()
}
