package app

import (
	"errors"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

const mediaTestImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAASUlEQVRYhe2WAQkAQAwCF8VidruoH2PPOFgAET03KV/drCuIgtChmqHYMtbxE8GIDtUMxZaxDqH4oKFDNUOxZcghBGOdjhwe1wd+J65bwD35GQAAAABJRU5ErkJggg=="

func TestChatMediaReferences(t *testing.T) {
	for _, source := range []string{"file:///tmp/secret.png", "//outside/image", "https://user:pass@example.com/file.mp3", "javascript:alert(0)", "data:audio/mp3;base64,AA", "file://host/demo/song", "%2E%2E/escape", "./%00name", "a/%5c/b", "bad%zz", "file:relative/path"} {
		if ref, ok := chatMediaReference(source, "/demo"); ok {
			t.Errorf("accepted %q: %#v", source, ref)
		}
	}
	for source, want := range map[string]string{"./A%20B.mp3": "A B.mp3", "file://localhost/demo/sound/a.mp3": "sound/a.mp3", "/demo/logo.png": "logo.png"} {
		if ref, ok := chatMediaReference(source, "/demo"); !ok || ref.path != want {
			t.Errorf("%q: %#v", source, ref)
		}
	}
	m, ok := parseChatMedia(`<video src="clip.mov" muted loop autoplay onerror="alert(1)"><source src="javascript:x"><source src='./A%20B.webm'></video>`, "/demo")
	if !ok || !m.muted || !m.loop || len(m.sources) != 2 || m.sources[1].path != "A B.webm" {
		t.Fatalf("parsed video: %#v", m)
	}
	for _, source := range []string{`<video src="clip.mov">`, `<audio src="x.mp3"></audio>后续正文`, `<iframe src="file:///etc/passwd"></iframe>`} {
		if _, ok := parseChatMedia(source, "/demo"); ok {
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
	r.backend.hold["readInlineImage"] = true
	r.backend.hold["getWorkspaceMediaUrl"] = true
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
