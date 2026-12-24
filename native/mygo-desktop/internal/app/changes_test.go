package app

import (
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestChangeRevisionAndFilter(t *testing.T) {
	r := loadFixture(t).mount(t)
	r.backend.holdOp("change.read")
	update := func(status, revision string) {
		r.state("s1", func(s *SessionState) {
			s.Changes = []ChangedFile{{Path: "a.txt", Status: status, Operation: "update", Revision: revision, ChangeCount: 1}, {Path: "b.txt", Status: "completed", Operation: "delete", Revision: "d", ChangeCount: 1}}
		})
		r.settle()
	}
	update("writing", "w")
	r.store.panels.OpenChanges()
	r.settle()
	r.Advance(time.Second)
	if len(r.backend.named("change.read")) != 0 {
		t.Fatal("collapsed diff fetched")
	}
	r.click("变更 a.txt")
	update("completed", "c")
	calls := r.backend.named("change.read")
	if len(calls) != 2 || calls[0].Params["revision"] != "w" || calls[1].Params["revision"] != "c" {
		t.Fatal(calls)
	}
	r.answer("change.read", 1, params{"text": "-x\n", "next": 3}, nil)
	calls = r.backend.named("change.read")
	if len(calls) != 3 || calls[2].Params["offset"] != float64(3) {
		t.Fatal(calls)
	}
	tail := "+" + strings.Repeat("new", 100)
	r.answer("change.read", 2, params{"text": tail}, nil)
	r.answer("change.read", 0, params{"text": "obsolete"}, nil)
	r.click("复制差异 a.txt")
	if r.Clipboard() != "-x\n"+tail {
		t.Fatal(r.Clipboard())
	}
	r.click("折叠全部变更")
	r.click("筛选产物")
	r.Type("B.TXT")
	r.settle()
	if _, ok := r.AccessNamed("变更 a.txt"); ok {
		t.Fatal("unmatched row visible")
	}
	r.click("展开匹配的变更")
	r.answer("change.read", 3, nil, errors.New("offline"))
	r.click("重试读取差异")
	r.answer("change.read", 4, params{"text": "-deleted"}, nil)
	if _, ok := r.AccessNamed("预览 b.txt"); ok {
		t.Fatal("preview for deleted file")
	}
	r.click("复制差异 b.txt")
	if r.Clipboard() != "-deleted" {
		t.Fatal(r.Clipboard())
	}
}

func TestCompactDiff(t *testing.T) {
	var lines []string
	for i := range 20 {
		lines = append(lines, " line"+strconv.Itoa(i))
	}
	lines[10] = "+++added"
	text := "--- a/x.go\n+++ b/x.go\n@@ -1,20 +1,20 @@\n" + strings.Join(lines, "\n") + "\n"
	near, marks, trimmed := compactDiff(text)
	want := "--- a/x.go\n+++ b/x.go\n@@ -1,20 +1,20 @@\n⋯ 7 行未变更\n line7\n line8\n line9\n+++added\n line11\n line12\n line13\n⋯ 6 行未变更"
	if !trimmed || near != want || marks != "mmhhcccaccch" {
		t.Fatalf("%v %q\n%s", trimmed, marks, near)
	}
	if _, _, trimmed := compactDiff("@@ -1 +1 @@\n a\n-b\n+c\n d\n"); trimmed {
		t.Fatal("短差异不需要收起")
	}

	r := loadFixture(t).mount(t)
	r.backend.holdOp("change.read")
	r.state("s1", func(s *SessionState) {
		s.Changes = []ChangedFile{{Path: "x.go", Status: "completed", Operation: "update", Revision: "1", ChangeCount: 1}}
	})
	r.settle()
	r.store.panels.OpenChanges()
	r.settle()
	r.Advance(time.Second)
	r.click("变更 x.go")
	r.answer("change.read", 0, params{"text": text}, nil)
	r.want("⋯ 7 行未变更")
	r.click("显示完整上下文")
	r.wantNo("⋯ 7 行未变更")
	r.click("只显示变更附近")
	r.want("⋯ 7 行未变更")
	r.click("复制差异 x.go")
	if r.Clipboard() != text {
		t.Fatal("复制的差异应保持完整")
	}
}
