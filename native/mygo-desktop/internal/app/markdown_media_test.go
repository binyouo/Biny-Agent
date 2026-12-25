package app

import (
	"errors"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

const mediaTestImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAASUlEQVRYhe2WAQkAQAwCF8VidruoH2PPOFgAET03KV/drCuIgtChmqHYMtbxE8GIDtUMxZaxDqH4oKFDNUOxZcghBGOdjhwe1wd+J65bwD35GQAAAABJRU5ErkJggg=="

func TestChatMediaReferences(t *testing.T) {
	demo := mediaRoot{project: "/demo"}
	for _, source := range []string{"file:///tmp/secret.png", "//outside/image", "https://user:pass@example.com/file.mp3", "javascript:alert(0)", "data:audio/mp3;base64,AA", "file://host/demo/song", "%2E%2E/escape", "./%00name", "a/%5c/b", "bad%zz", "file:relative/path"} {
		if ref, ok := chatMediaReference(source, demo); ok {
			t.Errorf("accepted %q: %#v", source, ref)
		}
	}
	for source, want := range map[string]string{"./A%20B.mp3": "A B.mp3", "file://localhost/demo/sound/a.mp3": "sound/a.mp3", "/demo/logo.png": "logo.png"} {
		if ref, ok := chatMediaReference(source, demo); !ok || ref.path != want {
			t.Errorf("%q: %#v", source, ref)
		}
	}
	if sized, ok := parseChatMedia(`<video src="a.mp4" poster="cover.png" width="320" height="180px"></video>`, demo); !ok || sized.poster.path != "cover.png" || sized.frameHeight(0, 0) != 180 {
		t.Fatalf("封面或尺寸不对：%+v", sized)
	}
	if remote, ok := parseChatMedia(`<video src="a.mp4" poster="https://example.com/c.png" width="320"></video>`, demo); !ok || remote.poster.path != "" || remote.poster.remote == "" || remote.frameHeight(640, 480) != 240 {
		t.Fatalf("不应加载联网封面：%+v", remote)
	}
	m, ok := parseChatMedia(`<video src="clip.mov" muted loop autoplay onerror="alert(1)"><source src="javascript:x"><source src='./A%20B.webm'></video>`, demo)
	if !ok || !m.muted || !m.loop || len(m.sources) != 2 || m.sources[1].path != "A B.webm" {
		t.Fatalf("parsed video: %#v", m)
	}
	for _, source := range []string{`<video src="clip.mov">`, `<audio src="x.mp3"></audio>后续正文`, `<iframe src="file:///etc/passwd"></iframe>`} {
		if _, ok := parseChatMedia(source, demo); ok {
			t.Errorf("unexpected media block %q", source)
		}
	}
	for _, address := range []mediaAddress{{"file:///a.mp4", "video/mp4"}, {"https://example.com/media/t", "video/webm"}, {"http://127.0.0.1:3123/media/t", "audio/wav"}} {
		if address.playable("video") {
			t.Fatalf("accepted invalid player URL %#v", address)
		}
	}
}

func mediaRig(t *testing.T, source string) *rig {
	t.Helper()
	r := newRig(t, 800, 600)
	r.ready(sessionOne, sessionTwo)
	r.backend.holdOp("readInlineImage")
	r.backend.holdOp("getWorkspaceMediaUrl")
	r.open("s1", 1, RowData{Key: "t", Kind: "assistant", Turn: "a", Done: true, Text: source})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	return r
}

func TestChatMediaImage(t *testing.T) {
	r := mediaRig(t, "![图例](./A%20B.png)\n\n![外部](https://example.com/image.png)\n\n![越界](../other.png)")
	calls := r.backend.named("readInlineImage")
	if len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "A B.png" || calls[0].Args[2] != false {
		t.Fatalf("image requests: %#v", calls)
	}
	r.answer("readInlineImage", 0, nil, errors.New("offline"))
	r.click("重新加载图片")
	r.answer("readInlineImage", 1, mediaTestImage, nil)
	r.click("预览图片 图例")
	r.Advance(time.Second)
	if panel, ok := r.AccessByRole(ui.RoleDialog, "图例"); !ok || panel.Offscreen {
		t.Fatalf("preview: %+v", panel)
	}
	r.KeyPress(0, ui.KeyEscape)
	r.Advance(time.Second)
	if _, ok := r.AccessByRole(ui.RoleDialog, "图例"); ok {
		t.Fatal("preview stayed open")
	}
	if len(r.opened) != 0 || len(r.backend.named("readInlineImage")) != 2 {
		t.Fatal("image click performed another operation")
	}
}

func TestImagesInsideText(t *testing.T) {
	r := mediaRig(t, "> 先看 ![甲](a.png)，再看 ![乙](b.png)。\n\n# 标题 ![丙](c.png)\n\n1. 步骤 [![丁](d.png)](https://example.com)")
	var paths []string
	for _, call := range r.backend.named("readInlineImage") {
		paths = append(paths, call.Args[1].(string))
	}
	// 各张图片同时读取，先后不定。
	slices.Sort(paths)
	if !slices.Equal(paths, []string{"a.png", "b.png", "c.png", "d.png"}) {
		t.Fatalf("图文混排的段落应读取每张图片：%q", paths)
	}
	for i := range paths {
		r.answer("readInlineImage", i, mediaTestImage, nil)
	}
	for _, text := range []string{"先看", "，再看", "。", "标题", "步骤", "预览图片 甲", "预览图片 乙", "预览图片 丙", "预览图片 丁"} {
		r.want(text)
	}
	r.wantNo("[甲]")
}

func TestStreamingImageLoadsOnce(t *testing.T) {
	r := newRig(t, 800, 600)
	r.ready(sessionOne)
	r.backend.holdOp("readInlineImage")
	r.open("s1", 1, RowData{Key: "t", Kind: "assistant", Turn: "a", Text: "截图 ![甲](a.png) 说"})
	row := r.store.rows.Peek()[0]
	for _, text := range []string{"明", "文字\n\n后", "文", "还在写"} {
		row.text.Set(row.text.Peek() + text)
		r.wait()
	}
	if calls := r.backend.named("readInlineImage"); len(calls) != 1 {
		t.Fatalf("输出过程中图片读取了 %d 次", len(calls))
	}
}

func TestRemoteImageLoadsOnClick(t *testing.T) {
	requests := make(chan string, 4)
	fail := true
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.URL.Path
		if fail {
			http.Error(w, "busy", http.StatusServiceUnavailable)
			return
		}
		_ = png.Encode(w, solid(64, 36, color.RGBA{R: 220, A: 255}))
	}))
	defer server.Close()
	r := mediaRig(t, "看这张 ![外部图]("+server.URL+"/pic.png)")
	r.want("外部图片未自动加载")
	if len(requests) != 0 {
		t.Fatal("没有点击就联网读取了图片")
	}
	r.click("加载图片（联网）")
	r.until("加载失败的说明", func() bool { return r.has("服务器返回 503") })
	fail = false
	r.click("重新加载图片")
	r.until("图片", func() bool { return r.has("预览图片 外部图") })
	r.open("s2", 2, userRow("q", "另一条会话"))
	r.open("s1", 3, RowData{Key: "t", Kind: "assistant", Turn: "a", Done: true, Text: "看这张 ![外部图](" + server.URL + "/pic.png)"})
	r.wait()
	r.want("预览图片 外部图")
	if len(requests) != 2 {
		t.Fatalf("再次显示时又联网读取：%d 次", len(requests))
	}
}

func TestFilePreviewShowsLocalContent(t *testing.T) {
	r := newRig(t, 900, 700)
	r.ready(sessionOne)
	r.backend.holdOp("readInlineImage")
	r.backend.holdOp("render.diagram")
	document := ui.NewTester(func() {
		r.store.document("docs/guide/a.md", "说明 ![图](../img/x.png)\n\n![越界](../../../y.png)\n\n[下一篇](b.md)\n\n```mermaid\ngraph TD; A-->B\n```\n\n| 甲 |\n|---|\n| 乙 |", true)
	}, 900, 700)
	defer document.Close()
	document.Frame()
	document.Advance(time.Second)
	document.Frame()
	r.settle()
	calls := r.backend.named("readInlineImage")
	if len(calls) != 1 || calls[0].Args[1] != "docs/img/x.png" {
		t.Fatalf("图片应按文件所在目录读取：%#v", calls)
	}
	if len(r.backend.named("render.diagram")) != 1 {
		t.Fatal("没有绘制 Mermaid 图")
	}
	if !document.HasText("图片路径不在当前项目内") {
		t.Fatalf("项目外的图片应说明原因：%q", document.Texts())
	}
	if _, ok := document.AccessNamed("下载表格"); !ok {
		t.Fatal("表格缺少导出按钮")
	}
}

func TestChatMediaAudioAndVideo(t *testing.T) {
	for _, value := range []struct{ source, play, path string }{
		{`<video src="./clip%20one.mp4" autoplay></video>`, "播放视频", "clip one.mp4"},
		{`<audio controls><source src="file:///work/示例项目/sounds/a.mp3" type="audio/mpeg"></audio>`, "播放音频", "sounds/a.mp3"},
	} {
		r := mediaRig(t, value.source)
		if len(r.backend.named("getWorkspaceMediaUrl")) != 0 {
			t.Fatal("unexpected autoplay")
		}
		r.click(value.play)
		calls := r.backend.named("getWorkspaceMediaUrl")
		if len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != value.path {
			t.Fatalf("media requests: %#v", calls)
		}
		r.answer("getWorkspaceMediaUrl", 0, mediaAddress{"file:///tmp/file", "text/plain"}, nil)
		r.click("重试播放")
		r.open("s2", 2, RowData{Key: "a", Kind: "assistant", Text: "elsewhere", Done: true})
		r.answer("getWorkspaceMediaUrl", 1, mediaAddress{"http://127.0.0.1:3210/media/t", "video/mp4"}, nil)
		if len(r.backend.named("getWorkspaceMediaUrl")) != 2 || len(r.opened) > 0 {
			t.Fatal("late reply reached a new session")
		}
		if _, ok := r.AccessNamed("暂停播放"); ok {
			t.Fatal("stale player mounted")
		}
	}
}

func TestChatImageFitsRotatesAndPans(t *testing.T) {
	r := mediaRig(t, "![长图](./wide.png)")
	r.answer("readInlineImage", 0, formulaStripe(t, 1600, 240), nil)
	r.click("预览图片 长图")
	r.Advance(time.Second)
	r.settle()
	area, ok := r.AccessByRole(ui.RoleGroup, "图片查看区")
	if !ok || area.Bounds.W < 400 || area.Bounds.H < 200 {
		t.Fatal(area.Bounds)
	}
	b := area.Bounds
	center := ui.Point{X: b.X + b.W/2, Y: b.Y + b.H/2}
	sample := func(x, y float32, red bool) {
		t.Helper()
		pixel := r.Image().RGBAAt(int(center.X+x), int(center.Y+y))
		if red && (pixel.R < 245 || pixel.B > 10) || !red && (pixel.B < 245 || pixel.R > 10) {
			t.Fatalf("查看区 %v，相对位置 %v %v，期望红色 %t，实际 %v", b, x, y, red, pixel)
		}
	}
	sample(-b.W/2+30, 0, true)
	sample(b.W/2-30, 0, false)
	r.click("原始大小")
	r.Advance(time.Second)
	r.want("100%")
	r.Drag(center, ui.Point{X: center.X + 160, Y: center.Y})
	r.Advance(time.Second)
	sample(100, 0, true)
	r.Drag(center, ui.Point{X: center.X - 320, Y: center.Y})
	r.Advance(time.Second)
	sample(-100, 0, false)
	r.click("向右旋转图片")
	r.Advance(time.Second)
	sample(0, -95, true)
	sample(0, 95, false)
	r.Drag(center, ui.Point{X: center.X, Y: center.Y - 160})
	r.Advance(time.Second)
	sample(0, -95, false)
	r.click("适应窗口")
	r.Advance(time.Second)
	sample(-100, 0, true)
	sample(100, 0, false)
	if len(r.backend.named("readInlineImage")) != 1 {
		t.Fatal("缩放或拖动不应重新读取图片")
	}
}

func TestRemotePosterLoadsOnClick(t *testing.T) {
	requests := make(chan string, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.URL.Path
		if r.URL.Path != "/cover.png" {
			http.NotFound(w, r)
			return
		}
		_ = png.Encode(w, solid(64, 36, color.RGBA{R: 220, A: 255}))
	}))
	defer server.Close()
	show := func(name string) *rig {
		r := newRig(t, 1000, 700)
		r.ready(sessionOne)
		r.open("s1", 1, RowData{Key: "v", Kind: "assistant", Turn: "t", Text: `<video src="a.mp4" poster="` + server.URL + name + `"></video>`, Done: true})
		r.Advance(time.Second)
		r.settle()
		return r
	}
	r := show("/cover.png")
	r.want("加载封面（联网）")
	if len(requests) != 0 {
		t.Fatal("没有点按就请求了联网封面")
	}
	r.click("加载封面（联网）")
	r.until("联网封面", func() bool { return r.has("视频封面") })
	r.wantNo("加载封面（联网）")
	r = show("/missing.png")
	r.click("加载封面（联网）")
	r.until("封面失败提示", func() bool { return r.has("服务器返回 404") })
	r.want("加载封面（联网）")
}
