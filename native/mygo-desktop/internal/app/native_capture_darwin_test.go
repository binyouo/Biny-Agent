package app

import (
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// 真实窗口的画面按显示比例换算后，标题和邮箱的位置要对得上，模糊后文字不可分辨，网页卡片要出现在截图里。
func TestNativeWindowCapture(t *testing.T) {
	if os.Getenv("BINY_MYGO_EMBED_ROOT") == "" {
		t.Skip("由 mygo-bridge-embeds.test.ts 启动")
	}
	session := desk.Session{ID: "s1", ProjectID: "p1", Title: "会话标题会话标题", Status: "completed", UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
	workspace := testWorkspace(session)
	backend := &fakeBackend{hold: map[string]bool{}, results: map[string]any{
		"bootstrap": Bootstrap{Bootstrap: desk.Bootstrap{Appearance: desk.Appearance{Theme: "light", Font: desk.FontPreference{Size: 13}}, Projects: []desk.Project{workspace.Project},
			SidebarSessions: []desk.Session{session}, ActiveProjectID: "p1", Workspace: &workspace, SidebarWidth: 260, FilePanelWidth: 460}},
		"listSessionPage": workspace.SessionPage, "selectProject": workspace,
		"render.pattern": map[string]any{"document": `<body style="margin:0;background:rgb(0,200,0)"></body>`},
	}}
	var win *mygo.Window
	var card *mygo.WebView
	var store *Store
	post := func(fn func()) {
		mygo.RunOnMain(func() {
			if win != nil && !win.IsDestroyed() {
				win.Update(fn)
			}
		})
	}
	wait := func(what string, done func() bool) {
		t.Helper()
		for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(30 * time.Millisecond) {
			result := make(chan bool, 1)
			mygo.RunOnMain(func() { result <- done() })
			if <-result {
				return
			}
		}
		t.Fatalf("没有等到%s", what)
	}
	mygo.RunOnMain(func() {
		store = NewStore(backend, desk.OpenPrefs(""), Platform{TextReader: os.Getenv("BINY_MYGO_TEXT_READER"),
			NewPage: func(options mygo.WebViewOptions) (page *mygo.WebView, err error) {
				page, err = win.NewWebView(options)
				card = page
				return
			},
			CaptureWindow: func(done func([]byte, error)) { go func() { done(win.CapturePage()) }() }}, post)
		win = mygo.NewWindow(mygo.WindowOptions{Title: "MyGo capture test", Width: 1000, Height: 700, Hidden: true, Content: ui.View(store.View)})
		win.SetIgnoreMouseEvents(true)
		win.SetOpacity(0)
		win.SetAlwaysOnTop(true) // 窗口被完全挡住时框架暂停布局和绘制
		win.ShowInactive()
		win.Update(func() {
			store.side.history.Set(true) // 旧会话平时收起，展开后标题才在画面里
			store.side.openProjects.Add("p1")
			store.OnPhase(bridge.Ready, nil)
			store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
		})
	})
	defer func() { win.Destroy() }()
	e := store.capture
	wait("侧栏里的会话", func() bool { return len(e.marks.titles) > 0 })
	post(func() {
		row := RowData{Key: "a", Kind: "assistant", Turn: "t", Done: true, Text: "需要时联系 native.capture@example.org 处理。\n\n```strudel\ns(\"bd\")\n```"}
		frame, _ := json.Marshal(map[string]any{"type": "timeline", "projectId": "p1", "sessionId": "s1", "view": 1, "seq": 1, "reset": true, "rows": []RowData{row}})
		store.OnEvent(DecodeEvent(frame))
	})
	wait("网页卡片", func() bool { return len(e.marks.webs) > 0 })
	// 网页首次绘制的快慢取决于机器，画出来之后再截图。
	for deadline := time.Now().Add(15 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		data, err := card.CapturePage()
		if err == nil {
			if page, err := decodeCapture(data); err == nil && greenPixels(page) > 0 {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("网页卡片一直没有画出来：%d 字节，%v", len(data), err)
		}
	}
	time.Sleep(time.Second) // 等进场动画结束，标题停在最终位置
	post(func() { store.CaptureWindow(false) })
	wait("截图预览", func() bool { return e.shown.Peek() != nil && len(e.shot.private) > 0 && !e.checking.Peek() })

	shot := e.shot
	if ratio := float64(shot.image.Rect.Dx()) / float64(shot.image.Rect.Dy()); ratio < 1.3 || ratio > 1.55 {
		t.Errorf("画面比例不对：%v", shot.image.Rect)
	}
	if green := greenPixels(shot.image); green < shot.image.Rect.Dx()*20 {
		t.Errorf("网页卡片没有进入截图，只有 %d 个像素", green)
	}
	if store.platform.TextReader != "" {
		// 邮箱在正文里，位于侧栏右侧，宽度明显大于高度。
		if mail := shot.private[len(shot.private)-1]; mail.Min.X < shot.image.Rect.Dx()/4 || mail.Dx() < mail.Dy()*5 {
			t.Errorf("没有找到正文里的邮箱：%v", shot.private)
		}
	}
	contrast := func(img *image.RGBA, area image.Rectangle) int {
		low, high := 255, 0
		for y := area.Min.Y; y < area.Max.Y; y++ {
			for x := area.Min.X; x < area.Max.X; x++ {
				v := int(img.RGBAAt(x, y).G)
				low, high = min(low, v), max(high, v)
			}
		}
		return high - low
	}
	title := shot.private[0]
	if got := contrast(shot.image, title); got < 80 {
		t.Fatalf("标记的位置 %v 没有标题文字，明暗差 %d", title, got)
	}
	target := filepath.Join(t.TempDir(), "window.png")
	result := make(chan error, 1)
	post(func() { store.capture.open.Set(false) })
	time.Sleep(600 * time.Millisecond) // 等退场动画结束
	post(func() {
		store.SaveWindowCapture([]byte(`{"scope":"window","privacy":true,"outputPath":"`+target+`"}`), func(_ any, err error) { result <- err })
	})
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(target)
	if err != nil {
		t.Fatal(err)
	}
	if dir := os.Getenv("BINY_MYGO_SHOTS"); dir != "" {
		_ = os.WriteFile(filepath.Join(dir, "native-capture.png"), data, 0o600)
	}
	if saved, err := decodeCapture(data); err != nil {
		t.Fatal(err)
	} else if saved.Rect != shot.image.Rect {
		t.Fatalf("保存的图片尺寸 %v，预览是 %v", saved.Rect, shot.image.Rect)
	}
	blurred := composeCapture(shot.image, captureLayout{captureEdit: captureEdit{crop: shot.image.Rect}, blurs: shot.private})
	if before, after := contrast(shot.image, title), contrast(blurred, title); after*2 > before {
		t.Errorf("模糊前后明暗差 %d → %d，文字仍可分辨", before, after)
	}
}

func greenPixels(img *image.RGBA) (count int) {
	for i := 0; i < len(img.Pix); i += 4 {
		if p := img.Pix[i:]; p[0] < 60 && p[1] > 150 && p[2] < 60 {
			count++
		}
	}
	return count
}
