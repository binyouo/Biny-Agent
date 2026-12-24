package settings

import (
	"bytes"
	"errors"
	"image"
	"image/png"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

func TestRemoteClientConnectionState(t *testing.T) {
	r := newRig(t, 1000, 760)
	r.c.hooks.Shared = true
	state := remoteClientStatus{Persistent: true, OpenOnLaunch: "none"}
	r.backend.set("remoteAccessStatus", remoteAccessStatus{State: "disabled"})
	r.backend.set("remoteClientStatus", state)
	r.backend.set("remoteClientOpen", errors.New("offline"))
	r.open("远程访问")
	r.click("打开时记住这台电脑")
	r.enter("远程配对链接", "  biny://connect?fixture  ")
	r.press(ui.KeyEnter)
	r.backend.set("remoteClientOpen", state)
	r.click("打开接力窗口")
	calls := r.backend.named("remoteClientOpen")
	if len(calls) != 2 {
		t.Fatalf("重试未保留输入 %v", len(calls))
	}
	for _, call := range calls {
		data := call.args[0].(map[string]any)
		if data["remember"] != true || data["link"] != "biny://connect?fixture" {
			t.Fatal("连接参数不符")
		}
	}
	r.click("打开接力窗口")
	if len(r.backend.named("remoteClientOpen")) != 2 {
		t.Fatal("成功后未清空输入")
	}
	r.click("启动时打开上次的电脑")
	if r.last("remoteClientSetOpenOnLaunch")[0] != "last" {
		t.Fatal("未保存启动方式")
	}
}

func TestPairingQRRejectsStaleResults(t *testing.T) {
	r := newRig(t, 1100, 840)
	r.backend.holdOp("remotePairingQRCode")
	set := func(state, link string) {
		r.backend.set("remoteAccessStatus", remoteAccessStatus{State: state, PairingURL: link})
	}
	set("connected", "one")
	r.open("远程访问")
	refresh := func(state, link string) {
		set(state, link)
		r.c.remoteVersion.Set(r.c.remoteVersion.Peek() + 1)
		r.settle()
	}
	refresh("connected", "two")
	calls := r.backend.named("remotePairingQRCode")
	if len(calls) != 2 {
		t.Fatalf("换码未重绘 %d", len(calls))
	}
	calls[1].reply <- response{value: qrPlaceholder(t)}
	r.settle()
	if _, ok := r.AccessNamed("配对二维码"); ok {
		t.Fatal("二维码应默认遮住")
	}
	r.click("显示二维码")
	if _, ok := r.control("配对二维码", ui.RoleImage); !ok {
		t.Fatal("新二维码未显示")
	}
	calls[0].reply <- response{err: errors.New("old")}
	r.settle()
	if _, ok := r.control("配对二维码", ui.RoleImage); !ok {
		t.Fatal("过期响应覆盖新码")
	}
	refresh("reconnecting", "two")
	if _, ok := r.AccessNamed("配对二维码"); ok {
		t.Fatal("连接断开后仍在展示配对码")
	}
}

func qrPlaceholder(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 24, 24))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestRemoteClientSavedHost(t *testing.T) {
	r := newRig(t, 980, 730)
	r.c.hooks.Shared = true
	const id = "c231eb4d-4c6d-4d6e-859c-5c4388cffb98"
	state := doc{"persistent": true, "lastHostId": id, "hosts": []doc{{"id": id, "label": "studio"}}}
	r.backend.set("remoteAccessStatus", remoteAccessStatus{State: "disabled"})
	r.backend.set("remoteClientStatus", state)
	r.backend.set("remoteClientOpen", state)
	r.backend.set("remoteClientForget", doc{"persistent": true, "hosts": []doc{}})
	r.open("远程访问")
	r.click("打开 studio")
	data := r.last("remoteClientOpen")[0].(map[string]any)
	if data["hostId"] != id || len(data) != 1 {
		t.Fatal("重连只应按已保存的主机 ID 进行")
	}
	r.click("移除 studio")
	if len(r.backend.named("remoteClientForget")) > 0 {
		t.Fatal("确认前不应移除")
	}
	r.clickIn("移除记住的电脑「studio」？", "移除")
	if r.last("remoteClientForget")[0] != id {
		t.Fatal("移除主机的 ID 不匹配")
	}
	if _, present := r.AccessNamed("打开 studio"); present {
		t.Fatal("已移除的主机仍能打开")
	}
}

func TestRemoteClientBounds(t *testing.T) {
	for _, dark := range []bool{false, true} {
		for _, size := range []float32{10, 13, 32} {
			t.Run("remote", func(t *testing.T) {
				r := newRig(t, 800, 600)
				r.SetDark(dark)
				kit.FontSize.Set(size)
				t.Cleanup(func() { kit.FontSize.Set(13) })
				r.c.hooks.Shared = true
				r.backend.set("remoteAccessStatus", remoteAccessStatus{State: "connected", PairingURL: "biny://connect?fixture"})
				r.backend.set("remotePairingQRCode", qrPlaceholder(t))
				r.backend.set("remoteClientStatus", remoteClientStatus{})
				r.open("远程访问")
				remember, ok := r.control("打开时记住这台电脑", clickRoles...)
				if !ok || !remember.Disabled {
					t.Fatal("加密存储不可用时不能记住连接")
				}
				r.click("显示二维码")
				var previous ui.Rect
				for _, label := range []string{"打开接力窗口", "隐藏", "复制", "重新生成", "配对二维码"} {
					info, ok := r.control(label, ui.RoleImage, ui.RoleButton)
					// 可滚动区边缘的节点可能只露出几像素，先滚至中部再检查可操作区域。
					if ok {
						r.Scroll(ui.Point{X: 530, Y: 300}, 0, info.Bounds.Y+info.Bounds.H/2-300)
						r.Advance(100 * time.Millisecond)
						info, ok = r.control(label, ui.RoleImage, ui.RoleButton)
					}
					b := info.Bounds
					if label == "配对二维码" && (b.W < 180 || b.H < b.W-1 || b.H > b.W+1) {
						t.Fatalf("二维码形变或裁切 %v size=%v dark=%v", b, size, dark)
					}
					if (label == "复制" || label == "重新生成") && previous.X+previous.W > b.X+1 {
						t.Fatalf("配对操作重叠 %v %v size=%v dark=%v", previous, b, size, dark)
					}
					previous = b
					if !ok || b.W < 15 || b.H < 12 || b.X < 0 || b.Y < 0 || b.X+b.W > 800 || b.Y+b.H > 600 {
						t.Fatalf("控件超出可用区域 %s %v size=%v dark=%v", label, b, size, dark)
					}
				}
			})
		}
	}
}
