package app

import (
	"testing"
)

func TestAppshotDeliveryKeepsOriginalDraft(t *testing.T) {
	r := newRig(t, 900, 680)
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1, demoRows()...)
	first := r.store.currentComposer()
	r.backend.results["appshotsAttach"] = Attachment{Name: "Fixture.jpg", Path: "mock.jpg", MimeType: "image/jpeg"}
	emit := func(kind, id, target string) {
		r.event(params{"type": "desktop", "method": "appshotsEvent", "payload": params{"id": id, "type": kind, "target": target}})
		r.settle()
	}
	emit("starting", "first", "current")
	r.open("s2", 2, demoRows()...)
	r.settle()
	second := r.store.currentComposer()
	emit("captured", "first", "current")
	emit("captured", "first", "current")
	if calls := r.backend.named("appshotsAttach"); len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "first" || len(first.files.Peek()) != 1 || len(second.files.Peek()) != 0 {
		t.Fatalf("截图跨会话或重复消费 %v", calls)
	}
	emit("starting", "failed", "current")
	emit("failed", "failed", "current")
	emit("captured", "failed", "current")
	emit("starting", "new", "new")
	emit("captured", "new", "new")
	draft := r.store.composer(draftKey("p1", ""))
	if len(draft.files.Peek()) != 1 || len(r.backend.named("appshotsAttach")) != 2 {
		t.Fatal("截图目标错误")
	}
	draft.files.Set(make([]Attachment, maxAttachments-1))
	draft.uploads.Set([]upload{{ID: "pending"}})
	emit("starting", "full", "current")
	emit("captured", "full", "current")
	if len(r.backend.named("appshotsAttach")) != 2 || len(draft.files.Peek()) != maxAttachments-1 {
		t.Fatal("截图超过草稿容量")
	}
}
