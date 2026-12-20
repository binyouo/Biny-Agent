package panels

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

func TestBrowserStateRules(t *testing.T) {
	for _, f := range []struct {
		project  string
		revision int64
		accept   bool
	}{
		{"p1", 1, false}, {"p1", 2, false}, {"p1", 3, true}, {"p2", 3, false},
	} {
		if acceptBrowserSnapshot("p1", 2, browserSnapshot{ProjectID: f.project, Revision: f.revision}) != f.accept {
			t.Fatal(f)
		}
	}
	for _, f := range []struct {
		index int
		key   ui.Key
		want  int
	}{
		{0, ui.KeyLeft, 2}, {2, ui.KeyRight, 0}, {1, ui.KeyHome, 0}, {1, ui.KeyEnd, 2},
	} {
		if got, ok := browserTabIndex(f.index, 3, f.key); !ok || got != f.want {
			t.Fatal(f, got)
		}
	}
	if updatedAddress("current", "editing", "redirect") != "editing" || updatedAddress("current", "current", "redirect") != "redirect" {
		t.Fatal("导航更新覆盖地址编辑")
	}
}

func (r *rig) emitBrowser(state browserSnapshot) {
	b, _ := json.Marshal(state)
	r.client.Emit("browserState", b)
	r.settle()
}

func TestBrowserAddressKeys(t *testing.T) {
	r := newRig(t, 800, 600)
	r.open(Browser)
	g := r.panels.browser.group("p1")
	first := g.current.Peek()
	r.click("新建标签页")
	current := g.current.Peek()
	if !r.Focused("浏览器地址") {
		t.Fatal("新标签未聚焦地址")
	}
	current.location.Set("https://example.org/")
	current.address.Set("discard")
	r.Frame()
	r.KeyPress(0, ui.KeyEscape)
	r.settle()
	if current.address.Peek() != current.location.Peek() {
		t.Fatal("未还原地址")
	}
	r.focus("切换标签页")
	r.KeyPress(0, ui.KeyHome)
	r.settle()
	if g.current.Peek() != first {
		t.Fatal("Home 未选择首个标签")
	}
	r.clean()
}

func TestBrowserEnvironmentActions(t *testing.T) {
	r := newRig(t, 800, 600)
	r.panels.SetWidth(300)
	r.backend.results["browserEnvironments"] = []browserEnvironment{{ID: "work", Name: "Work"}}
	state := browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "a", Tabs: []environmentPage{{ID: "a", EnvironmentName: "Work", EnvironmentID: "work"}}}
	r.backend.holdOp("browserAction")
	r.backend.holdOp("browserInspect")
	r.backend.holdOp("browserCapture")
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	r.backend.results["browserScreenshot"] = picture.Bytes()
	var captured []byte
	var attached []Reference
	r.panels.AttachImage = func(b []byte) { captured = b }
	r.panels.AttachReference = func(ref Reference) { attached = append(attached, ref) }
	r.open(Browser)
	r.click("选择浏览器环境")
	r.click("使用环境 Work")
	create := r.count("browserAction", 1)
	if a := create.Args[1].(map[string]any); a["type"] != "new" || a["environmentId"] != "work" {
		t.Fatal(a)
	}
	r.emitBrowser(state)
	create.reply <- response{value: state}
	r.settle()
	g := r.panels.browser.group("p1")
	tab := g.current.Peek()
	if tab.managed == nil || len(g.tabs.Peek()) != 2 {
		t.Fatal("推送和响应建立了重复环境页")
	}
	tab.address.Set("localhost:8000")
	r.click("访问")
	nav := r.count("browserAction", 2)
	if a := nav.Args[1].(map[string]any); a["url"] != "http://localhost:8000" || a["tabId"] != "a" {
		t.Fatal(a)
	}
	state.Revision++
	state.Tabs[0].URL = "http://localhost:8000"
	nav.reply <- response{value: state}
	r.settle()
	popup := r.count("browserAction", 3)
	if popup.Args[1].(map[string]any)["type"] != "float" {
		t.Fatal(popup.Args)
	}
	state.Revision++
	state.Tabs[0].Floating = true
	popup.reply <- response{value: state}
	r.settle()
	r.click("检查元素")
	inspect := r.count("browserInspect", 1)
	if inspect.Args[1] != "a" || inspect.Args[2] != true {
		t.Fatal(inspect.Args)
	}
	state.Revision++
	state.Tabs[0].Inspecting = true
	inspect.reply <- response{value: state}
	r.settle()
	state.Revision++
	state.Tabs[0].Inspecting = false
	state.Tabs[0].Selection = &inspectedElement{Selector: "#selected", Text: "selection"}
	r.emitBrowser(state)
	r.click("附加所选元素")
	selected := r.count("browserCapture", 1)
	if selected.Args[2] != true {
		t.Fatal(selected.Args)
	}
	selected.reply <- response{value: Reference{URI: "biny://scratch/1", ProjectID: "p1", Content: "selection"}}
	r.settle()
	if len(attached) != 1 || attached[0].Content != "selection" {
		t.Fatal(attached)
	}
	r.click("截图添加到草稿")
	if !bytes.Equal(captured, picture.Bytes()) {
		t.Fatal("截图内容被改变")
	}
	r.click("附加页面")
	page := r.count("browserCapture", 2)
	if page.Args[2] != false {
		t.Fatal(page.Args)
	}
	r.session.Set(desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	r.settle()
	page.reply <- response{value: Reference{URI: "biny://scratch/2", ProjectID: "p1"}}
	r.settle()
	if len(attached) != 1 {
		t.Fatal("迟到的网页引用泄漏至别的草稿")
	}
	r.open(Browser)
	r.click("收回浮动窗口")
	closeWindow := r.count("browserAction", 4)
	state.Revision++
	state.Tabs[0].Floating = false
	closeWindow.reply <- response{value: state}
	r.settle()
	if g.current.Peek() != tab || tab.managed.image.Peek() == nil {
		t.Fatal("浮窗未回到同一标签")
	}
	r.click("关闭标签页")
	r.count("browserAction", 5).reply <- response{value: browserSnapshot{ProjectID: "p1", Revision: state.Revision + 1}}
	r.settle()
	r.emitBrowser(state)
	if g.current.Peek() == tab || len(g.tabs.Peek()) != 1 {
		t.Fatal("迟到的快照复活已关闭页面")
	}
	r.clean()
}

func TestBrowserToolbarMatrix(t *testing.T) {
	defer kit.FontSize.Set(kit.FontSize.Peek())
	for _, width := range []float32{800, 1440} {
		r := newRig(t, width, 600)
		r.panels.SetWidth(300)
		r.open(Browser)
		r.emitBrowser(browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "tab", Tabs: []environmentPage{{ID: "tab", URL: "https://example.org", Title: "fixture", Floating: true, Selection: &inspectedElement{Selector: "#button"}}}})
		for _, dark := range []bool{false, true} {
			r.SetDark(dark)
			for _, size := range []float32{10, 13, 32} {
				kit.FontSize.Set(size)
				r.Frame()
				r.checkToolbar(width, 600, "选择浏览器环境", "新建标签页", "新建无痕标签页", "切换标签页", "关闭标签页", "后退", "前进", "浏览器地址", "访问", "检查元素", "截图添加到草稿", "附加页面", "附加所选元素", "收回浮动窗口")
			}
		}
		r.clean()
	}
}

func TestBrowserDoesNotHijackLocalTabOrRefloatAfterDock(t *testing.T) {
	r := newRig(t, 960, 640)
	defer r.clean()
	r.open(Browser)
	g := r.panels.browser.group("p1")
	local := g.add(false)
	r.settle()
	// 后台首次推入受管标签（新建且成为 ActiveID），然后用户切回自己的本地标签。
	state := browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "m1", Tabs: []environmentPage{{ID: "m1", URL: "https://example.org", Title: "Agent"}}}
	r.emitBrowser(state)
	r.count("browserAction", 1) // 首次自动浮动一次
	g.current.Set(local)
	r.settle()
	// 后端再次推送同一 ActiveID 的状态更新，不应把用户从本地标签拽走，也不应再次自动浮动。
	state.Revision = 2
	state.Tabs[0].URL = "https://example.org/next"
	r.emitBrowser(state)
	if g.current.Peek() != local {
		t.Fatal("常规后台推送不应强行切换用户正在浏览的本地标签")
	}
	if len(r.backend.named("browserAction")) != 1 {
		t.Fatalf("同一标签不应重复自动浮动，实际调用次数：%d", len(r.backend.named("browserAction")))
	}
}
