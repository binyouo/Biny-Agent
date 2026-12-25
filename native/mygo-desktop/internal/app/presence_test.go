package app

import (
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/mascot"
)

func TestPresence(t *testing.T) {
	r := personalRig(t)
	if len(r.backend.named("personalPresence")) != 1 {
		t.Fatal("启动时应读取一次头像状态")
	}
	push := func(vital, act, mood string) {
		r.event(params{"type": "desktop", "method": "personalPresenceChanged", "payload": params{"vital": vital, "act": act, "mood": mood}})
	}
	act := func(want string) {
		t.Helper()
		if got := r.store.mascotState().Act; got != want {
			t.Fatalf("头像活动是 %q，应为 %q", got, want)
		}
	}
	push("tired", "idle", "happy")
	if got := r.store.mascotState(); got != (mascot.State{Vital: "tired", Act: "idle", Mood: "happy"}) {
		t.Fatalf("没有收到推送的状态 %+v", got)
	}
	r.shot("personal-mascot")

	r.typeMessage("你好")
	act("listen")
	push("awake", "work", "calm")
	act("work")
	push("awake", "idle", "calm")
	r.store.presence.typing.Set(false)
	act("idle")

	push("awake", "fail", "calm")
	r.Advance(failureSeen - time.Second)
	if len(r.backend.named("personalPresenceSeen")) != 0 {
		t.Fatal("还没看够时间就收起了失败")
	}
	r.Advance(2 * time.Second)
	r.settle()
	if len(r.backend.named("personalPresenceSeen")) != 1 {
		t.Fatal("看过失败后没有告诉后台")
	}
}
