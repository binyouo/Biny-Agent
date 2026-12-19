package app

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestFileLinkCardAndLocalReference(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.backend.set("readWorkspaceFile", map[string]any{"path": "src/a.ts", "content": "export const a = 1", "bytes": 18})
	r.backend.set("referenceResolve", map[string]any{"projectId": "p1", "uri": "biny://file/p1/src/a.ts", "kind": "file", "label": "src/a.ts"})
	r.ready(sessionOne)
	r.open("s1", 1,
		RowData{Key: "card", Kind: "assistant", Turn: "t", Text: "[说明](src/a.ts)", Done: true},
		RowData{Key: "ref", Kind: "assistant", Turn: "t2", Text: "[引用](biny://file/p1/src/a.ts)", Done: true},
	)
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	r.want("a.ts")
	r.want("项目")
	r.click("a.ts")
	if !r.store.panels.Showing("files") {
		t.Fatal("file card did not open the file panel")
	}
	if len(r.backend.named("readWorkspaceFile")) != 1 {
		t.Fatal("file card did not request the file")
	}
	r.store.panels.Close()
	r.settle()

	r.store.openLink("biny://file/p1/src/a.ts")
	r.settle()
	calls := r.backend.named("referenceResolve")
	if len(calls) != 1 || len(calls[0].Args) != 2 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "biny://file/p1/src/a.ts" {
		t.Fatalf("reference resolve: %#v", calls)
	}
	r.Advance(time.Second)
	r.settle()
	r.want("src/a.ts")
	r.click("复制文件内容")
	if got := r.Clipboard(); got != "export const a = 1" {
		t.Fatalf("file preview content: %q", got)
	}
}

func TestLocalReferenceInvalidAndDeepLinks(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne, sessionTwo)
	r.backend.set("referenceResolve", errors.New("not found"))
	r.open("s1", 1, RowData{Key: "ref", Kind: "assistant", Turn: "t", Text: "[失效](biny://file/p1/missing.ts)", Done: true})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	r.store.openLink("biny://file/p1/missing.ts")
	r.settle()
	r.want("引用已失效")
	if len(r.backend.named("referenceResolve")) != 1 {
		t.Fatal("invalid reference was not resolved")
	}

	r.store.openLink("biny://compose?text=" + "继续优化这个函数")
	r.settle()
	if !strings.Contains(r.input(), "继续优化这个函数") {
		t.Fatalf("compose deep link: %q", r.input())
	}
	r.store.openLink("biny://session?s=s2")
	r.settle()
	r.timeline("s2", 2, 1, map[string]any{"reset": true, "rows": []RowData{}})
	r.settle()
	if r.store.session.Peek() != "s2" {
		t.Fatalf("session deep link: %q", r.store.session.Peek())
	}
}

func TestChristmasMarker(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.open("s1", 1, RowData{Key: "c", Kind: "assistant", Turn: "t", Text: "<--Christmas--> Merry Christmas", Done: true})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	r.want("🎄 Merry Christmas")
	r.wantNo("<--Christmas-->")
}
