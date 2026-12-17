package app

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestChangeRevisionAndFilter(t *testing.T) {
	r := loadFixture(t).mount(t)
	r.backend.hold["change.read"] = true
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
