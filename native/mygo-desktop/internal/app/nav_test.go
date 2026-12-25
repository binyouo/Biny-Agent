package app

import (
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

func TestSessionSwitchKeepsCurrentContentUntilReady(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1, userRow("m1", "会话一内容"))
	r.Advance(time.Second)
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	r.Frame()
	if !r.has("会话一内容") {
		t.Fatal("新会话首帧到达前应保留旧会话内容")
	}
	if r.has("正在恢复会话…") {
		t.Fatal("切换已有内容的会话时不应闪出恢复提示")
	}
	r.timeline("s2", 2, 1, map[string]any{"reset": true, "rows": []RowData{userRow("m2", "会话二内容")}})
	r.Advance(time.Second)
	if !r.has("会话二内容") || r.has("会话一内容") || r.has("正在恢复会话…") {
		t.Fatalf("切换完成后应只显示新会话内容：%q", r.Texts())
	}
}

func TestOpeningSessionWithoutContentShowsLoading(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne, sessionTwo)
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.Frame()
	if !r.has("正在恢复会话…") {
		t.Fatalf("没有可保留内容时应显示恢复提示：%q", r.Texts())
	}
}

// 加载提示的文字保持静止，避免扫光在两种亮度间跳变。
func TestLoadingTextStaysStill(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne, sessionTwo)
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.Advance(400 * time.Millisecond)
	if !r.has("正在恢复会话…") {
		t.Fatalf("没有可保留内容时应显示恢复提示：%q", r.Texts())
	}
	text, ok := r.AccessByRole(ui.RoleText, "正在恢复会话…")
	if !ok {
		t.Fatalf("缺少加载文字节点：%q", r.Texts())
	}
	before := r.Image()
	b := text.Bounds
	r.Advance(700 * time.Millisecond)
	after := r.Image()
	changed := 0
	for y := int(b.Y) + 1; y < int(b.Y+b.H)-1; y++ {
		for x := int(b.X) + 1; x < int(b.X+b.W)-1; x++ {
			i := before.PixOffset(x, y)
			if before.Pix[i] != after.Pix[i] || before.Pix[i+1] != after.Pix[i+1] || before.Pix[i+2] != after.Pix[i+2] {
				changed++
			}
		}
	}
	if changed != 0 {
		t.Fatalf("加载文字不应扫光或闪烁：%d 个像素变化", changed)
	}
}
