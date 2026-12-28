package panels

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type liveRig struct {
	*rig
	state browserSnapshot
	// shown 是嵌入过的网页，answered 是已经读过的回答数。
	shown    []string
	answered int
}

// newLiveRig 打开一个共享标签，弹窗由测试逐条送出。
func newLiveRig(t *testing.T) *liveRig {
	r := &liveRig{rig: newRig(t, 1000, 700)}
	r.backend.holdOp("browserLiveNext")
	r.backend.results["browserLiveShow"] = "page-1"
	r.panels.EmbedPage = func(id string, style ...st.Attr) (ui.Element, *mygo.WebView, bool) {
		r.shown = append(r.shown, id)
		return ui.Box().Label("嵌入的网页").Style(style...), nil, true
	}
	r.open(Browser)
	r.state = browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "m1", Tabs: []environmentPage{{ID: "m1", URL: "https://example.org", Title: "示例"}}}
	r.emitBrowser(r.state)
	r.run(100 * time.Millisecond)
	return r
}

func (r *liveRig) update(value map[string]any) {
	r.t.Helper()
	calls := r.backend.named("browserLiveNext")
	calls[len(calls)-1].reply <- response{value: value}
	for deadline := time.Now().Add(2 * time.Second); len(r.backend.named("browserLiveNext")) == len(calls); r.settle() {
		if time.Now().After(deadline) {
			r.t.Fatal("没有继续等待弹窗")
		}
	}
}

// answer 返回用户对弹窗的下一个回答。
func (r *liveRig) answer() bool {
	r.t.Helper()
	r.settle()
	calls := r.backend.named("browserLiveInput")
	if len(calls) != r.answered+1 {
		r.t.Fatalf("应有 %d 次回答，实际 %d 次", r.answered+1, len(calls))
	}
	var events []struct {
		Type   string
		Accept bool
	}
	body, _ := json.Marshal(calls[r.answered].Args[2])
	if err := json.Unmarshal(body, &events); err != nil || len(events) != 1 || events[0].Type != "dialog" {
		r.t.Fatal(string(body), err)
	}
	r.answered++
	return events[0].Accept
}

func TestLiveBrowserEmbedsPage(t *testing.T) {
	r := newLiveRig(t)
	if len(r.shown) != 1 || r.shown[0] != "page-1" || r.count("browserLiveShow", 1).Args[2] != true {
		t.Fatal("没有嵌入网页", r.shown)
	}
	outer, inner := r.nodes("网页 示例"), r.nodes("嵌入的网页")
	if len(outer) != 1 || len(inner) != 1 || outer[0].Bounds != inner[0].Bounds || inner[0].Bounds.H < 200 {
		t.Fatal("网页没有铺满", outer, inner)
	}
	// 只更新标题不能重建网页区，否则网页会闪烁并丢掉输入焦点。
	r.state.Revision++
	r.state.Tabs[0].Title = "新标题"
	r.emitBrowser(r.state)
	r.count("browserLiveShow", 1)
	r.panels.Show(Files)
	r.run(500 * time.Millisecond)
	if r.count("browserLiveShow", 2).Args[2] != false {
		t.Fatal("离开面板后仍在显示")
	}
	r.clean()
}

func TestLiveBrowserClosedPage(t *testing.T) {
	r := newLiveRig(t)
	r.panels.Show(Files)
	r.run(500 * time.Millisecond)
	r.panels.EmbedPage = func(string, ...st.Attr) (ui.Element, *mygo.WebView, bool) { return ui.Element{}, nil, false }
	r.open(Browser)
	r.want("无法显示网页：网页已经关闭", "重试")
	r.clean()
}

func TestLiveBrowserPopups(t *testing.T) {
	r := newLiveRig(t)
	r.update(map[string]any{"dialog": map[string]any{"confirm": true, "message": "继续吗？"}})
	r.want("继续吗？")
	r.click("取消")
	if r.answer() {
		t.Fatal("取消被当成同意")
	}
	r.wantNo("继续吗？")
	r.update(map[string]any{"dialog": map[string]any{"confirm": true, "message": "meet.example 想使用摄像头，要允许吗？", "refuse": "不允许", "agree": "允许"}})
	r.want("不允许", "允许")
	r.Key(0, ui.KeyEnter)
	if r.answer() {
		t.Fatal("网页的请求不能被一次回车同意")
	}
	r.update(map[string]any{"dialog": map[string]any{"confirm": false, "message": "完成"}})
	r.wantNo("取消")
	r.want("完成")
	r.update(map[string]any{"dialog": nil})
	r.wantNo("完成")
	r.clean()
}
