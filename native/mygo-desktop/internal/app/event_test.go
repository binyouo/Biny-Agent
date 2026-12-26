package app

import (
	"encoding/json"
	"testing"
)

func TestDecodeEventIgnoresMalformedPushes(t *testing.T) {
	r := newRig(t, 1200, 800)
	r.ready()
	for _, body := range []string{`{`, `[]`, `{"type":"timeline","rows":"x"}`, `{"type":"session","queued":7}`, `{"type":"unknown"}`} {
		r.store.OnEvent(DecodeEvent(json.RawMessage(body)))
	}
}

// 解码留在读取线程：界面线程收到的时间线已经是可以直接显示的行。
func TestDecodeEventReadsPayloadAhead(t *testing.T) {
	event := DecodeEvent(json.RawMessage(`{"type":"timeline","projectId":"p1","sessionId":"s1","view":2,"seq":1,"reset":true,"rows":[{"key":"a","kind":"assistant","text":"正文"}]}`))
	if event.timeline == nil || len(event.timeline.Rows) != 1 || event.timeline.Rows[0].Text != "正文" || event.ref().SessionID != "s1" {
		t.Fatalf("event = %+v", event)
	}
	if state := DecodeEvent(json.RawMessage(`{"type":"session","sessionId":"s1","busy":true}`)).state; state == nil || !state.Busy {
		t.Fatalf("state = %+v", state)
	}
}
