package panels

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"reflect"
	"testing"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type liveRig struct {
	*rig
	page  ui.Rect
	state browserSnapshot
	// answered 是已经应答的操作批数。
	answered int
}

// newLiveRig 打开一个共享标签，画面和操作由测试逐条应答。
func newLiveRig(t *testing.T) *liveRig {
	r := &liveRig{rig: newRig(t, 1000, 700)}
	r.backend.holdOp("browserLiveNext")
	r.backend.holdOp("browserLiveInput")
	r.panels.WindowOrigin = func() (float32, float32) { return 100, 50 }
	r.open(Browser)
	r.state = browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "m1", Tabs: []environmentPage{{ID: "m1", URL: "https://example.org", Title: "示例"}}}
	r.emitBrowser(r.state)
	r.run(100 * time.Millisecond)
	nodes := r.nodes("网页 示例")
	if len(nodes) != 1 {
		t.Fatalf("网页区域：%v", nodes)
	}
	r.page = nodes[0].Bounds
	return r
}

// picture 送一帧纯色画面。
func (r *liveRig) picture(fill color.RGBA) {
	r.t.Helper()
	picture := image.NewRGBA(image.Rect(0, 0, 64, 64))
	draw.Draw(picture, picture.Rect, image.NewUniform(fill), image.Point{}, draw.Src)
	var data bytes.Buffer
	if err := jpeg.Encode(&data, picture, nil); err != nil {
		r.t.Fatal(err)
	}
	r.update(map[string]any{"cursor": "text", "frame": map[string]any{"image": data.Bytes(), "width": r.page.W, "height": r.page.H}})
}

func (r *liveRig) update(value map[string]any) {
	r.t.Helper()
	calls := r.backend.named("browserLiveNext")
	calls[len(calls)-1].reply <- response{value: value}
	for deadline := time.Now().Add(2 * time.Second); len(r.backend.named("browserLiveNext")) == len(calls); r.settle() {
		if time.Now().After(deadline) {
			r.t.Fatal("没有继续取画面")
		}
	}
}

// events 依次应答积压的批次，返回其中除指针移动外的操作和发送的批数。
func (r *liveRig) events() (events []map[string]any, batches int) {
	r.t.Helper()
	for {
		calls := r.backend.named("browserLiveInput")
		if r.answered == len(calls) {
			return events, batches
		}
		body, _ := json.Marshal(calls[r.answered].Args[2])
		var batch []map[string]any
		if err := json.Unmarshal(body, &batch); err != nil {
			r.t.Fatal(err)
		}
		for _, event := range batch {
			if event["type"] != "move" {
				events = append(events, event)
			}
		}
		calls[r.answered].reply <- response{}
		r.answered++
		batches++
		r.run(50 * time.Millisecond)
	}
}

func wantTypes(t *testing.T, events []map[string]any, types ...string) {
	t.Helper()
	var got []string
	for _, event := range events {
		got = append(got, event["type"].(string))
	}
	if !reflect.DeepEqual(got, types) {
		t.Fatalf("操作 %v，应为 %v", events, types)
	}
}

func TestLiveBrowserPicture(t *testing.T) {
	r := newLiveRig(t)
	area := r.count("browserLiveShow", 1).Args[2].(map[string]any)
	if area["x"] != float64(r.page.X+100) || area["y"] != float64(r.page.Y+50) || area["width"] != float64(round(r.page.W)) || area["height"] != float64(round(r.page.H)) {
		t.Fatal(area, r.page)
	}
	r.picture(color.RGBA{R: 220, A: 255})
	got := r.Image().RGBAAt(int(r.page.X+r.page.W/2), int(r.page.Y+r.page.H/2))
	if got.R < 200 || got.G > 40 || got.B > 40 {
		t.Fatal("画面没有显示", got)
	}
	r.MoveTo(middle(r.page))
	r.settle()
	if r.Cursor() != st.CursorText {
		t.Fatal("光标形状", r.Cursor())
	}
	r.Resize(1000, 600)
	r.run(100 * time.Millisecond)
	if calls := r.backend.named("browserLiveShow"); len(calls) < 2 {
		t.Fatal("改变大小后没有更新网页区域")
	}
	// 只更新标题不能重建网页区，否则会丢掉输入焦点。
	shows := len(r.backend.named("browserLiveShow"))
	r.state.Revision++
	r.state.Tabs[0].Title = "新标题"
	r.emitBrowser(r.state)
	r.count("browserLiveShow", shows)
	r.panels.Show(Files)
	r.run(500 * time.Millisecond)
	if last := r.count("browserLiveShow", shows+1); last.Args[2] == nil || len(last.Args[2].(map[string]any)) != 1 {
		t.Fatal("离开面板后仍在取画面", last.Args)
	}
	r.clean()
}

func TestLiveBrowserInput(t *testing.T) {
	r := newLiveRig(t)
	r.picture(color.RGBA{A: 255})
	point := at(r.page.X+40, r.page.Y+30)
	r.PressButton(point, 0, 2)
	r.settle()
	// 第一批返回前，后面的操作按顺序排队，连续滚动合并成一次。
	r.ReleaseButton(point, 0)
	r.Wheel(point, 0, 10, true, 0)
	r.Wheel(point, 0, 15, true, 0)
	r.Key(0, ui.KeyEnter)
	r.KeyPress(0, ui.KeyA)
	r.Type("a")
	r.Compose("ni", 2)
	r.Type("你")
	r.Command("copy")
	r.settle()
	if len(r.backend.named("browserLiveInput")) != 1 {
		t.Fatal("上一批返回前又发了一批")
	}
	events, batches := r.events()
	if batches != 2 {
		t.Fatal("积压的操作没有合成一批", batches, events)
	}
	wantTypes(t, events, "press", "release", "wheel", "keyDown", "keyUp", "keyDown", "keyUp", "compose", "text", "command")
	for i, want := range map[int]map[string]any{
		0: {"x": 40.0, "y": 30.0, "button": "left", "clicks": 2.0}, 2: {"deltaX": 0.0, "deltaY": 25.0},
		3: {"key": "Enter"}, 5: {"key": "a", "text": "a"}, 7: {"text": "ni", "caret": 2.0}, 8: {"text": "你"}, 9: {"command": "copy"},
	} {
		for key, value := range want {
			if events[i][key] != value {
				t.Fatalf("第 %d 个操作 %v，%s 应为 %v", i, events[i], key, value)
			}
		}
	}
	r.clean()
}

func TestLiveBrowserShortcuts(t *testing.T) {
	r := newLiveRig(t)
	r.picture(color.RGBA{A: 255})
	r.PressButton(middle(r.page), 0, 1)
	r.ReleaseButton(middle(r.page), 0)
	r.settle()
	r.events()
	// 应用和菜单用着的组合键留给它们，其余交给网页。
	for _, taken := range []struct {
		mods ui.Modifiers
		key  ui.Key
	}{{ui.Cmd, ui.KeyC}, {ui.Cmd | ui.Shift, ui.KeyZ}, {ui.Cmd, ui.KeyW}, {ui.Cmd, ui.KeyT}, {ui.Ctrl, ui.KeyBackquote}} {
		if !kit.Bound(taken.mods, taken.key) {
			t.Fatal("组合键没有登记", taken)
		}
	}
	r.KeyPress(ui.Cmd, ui.KeyC)
	r.Key(ui.Cmd, ui.KeyJ)
	r.Key(ui.Cmd|ui.Shift, ui.KeyC)
	r.Key(ui.Ctrl, ui.KeySpace)
	r.Key(0, ui.KeyF2)
	// 德语键盘用 ⌥L 或 AltGr+Q 打出 @，网页不该看到修饰键。
	typing := ui.Alt
	if !kit.Mac {
		typing |= ui.Ctrl
	}
	r.KeyPress(typing, ui.KeyL)
	r.Type("@")
	r.Command("pasteAndMatchStyle")
	r.settle()
	events, _ := r.events()
	wantTypes(t, events, "keyDown", "keyUp", "keyDown", "keyUp", "keyDown", "keyUp", "keyDown", "keyUp", "keyDown", "keyUp", "command")
	letter := "c"
	if !kit.Mac {
		letter = "C"
	}
	for i, want := range map[int]map[string]any{
		0: {"key": "j", "modifiers": float64(liveModifiers(ui.Cmd))}, 2: {"key": letter}, 4: {"key": " ", "modifiers": 2.0}, 6: {"key": "F2"},
		8: {"key": "@", "text": "@", "modifiers": 0.0}, 10: {"command": "pasteAndMatchStyle"},
	} {
		for key, value := range want {
			if events[i][key] != value {
				t.Fatalf("第 %d 个操作 %v，%s 应为 %v", i, events[i], key, value)
			}
		}
	}
	r.clean()
}

func TestLiveBrowserPopups(t *testing.T) {
	r := newLiveRig(t)
	r.update(map[string]any{"choices": map[string]any{"x": 10, "y": 20, "width": 120, "height": 24, "selected": 0, "items": []map[string]any{{"label": "甲"}, {"label": "乙", "group": "更多"}}}})
	r.run(300 * time.Millisecond)
	r.want("甲", "乙", "更多")
	r.click("乙")
	r.run(300 * time.Millisecond)
	chosen, _ := r.events()
	wantTypes(t, chosen, "choose")
	if chosen[0]["index"] != 1.0 {
		t.Fatal(chosen)
	}
	r.update(map[string]any{"dialog": map[string]any{"confirm": true, "message": "继续吗？"}})
	r.want("继续吗？")
	r.click("取消")
	answered, _ := r.events()
	wantTypes(t, answered, "dialog")
	if answered[0]["accept"] != false {
		t.Fatal(answered)
	}
	r.wantNo("继续吗？")
	r.update(map[string]any{"dialog": map[string]any{"confirm": true, "message": "meet.example 想使用摄像头，要允许吗？", "refuse": "不允许", "agree": "允许"}})
	r.want("不允许", "允许")
	r.Key(0, ui.KeyEnter)
	refused, _ := r.events()
	if len(refused) != 1 || refused[0]["accept"] != false {
		t.Fatal("网页的请求不能被一次回车同意", refused)
	}
	r.update(map[string]any{"dialog": map[string]any{"confirm": false, "message": "完成"}})
	r.wantNo("取消")
	r.update(map[string]any{"cursor": "hand"})
	r.want("完成")
	r.update(map[string]any{"dialog": nil})
	r.wantNo("完成")
	r.clean()
}
