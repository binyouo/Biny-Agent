package app

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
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
	// 引用显示出来时核对一次，点开时再核对一次。
	calls := r.backend.named("referenceResolve")
	if len(calls) != 2 || len(calls[1].Args) != 2 || calls[1].Args[0] != "p1" || calls[1].Args[1] != "biny://file/p1/src/a.ts" {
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
	r.backend.set("referenceResolve", &bridge.Error{Code: "not_found", Message: "File is not available."})
	r.open("s1", 1, RowData{Key: "ref", Kind: "assistant", Turn: "t", Text: "[失效](biny://file/p1/missing.ts)", Done: true})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	target := "biny://file/p1/missing.ts"
	if len(r.backend.named("referenceResolve")) != 1 || !ui.Untrack(func() bool { return r.store.deadReference(target) }) {
		t.Fatal("找不到目标的引用没有标出来")
	}
	if color, _ := r.store.markdownOptions(14).LinkColor(target); color != kit.Tertiary {
		t.Error("失效引用没有换成弱化的颜色")
	}
	r.store.openLink(target)
	r.settle()
	r.want("引用已失效")
	// 目标回来后点开即恢复。
	r.backend.set("referenceResolve", map[string]any{"projectId": "p1", "uri": target, "kind": "file", "label": "missing.ts"})
	r.store.openLink(target)
	r.settle()
	if ui.Untrack(func() bool { return r.store.deadReference(target) }) {
		t.Error("重新可用的引用仍标为失效")
	}
	r.store.panels.Close()
	r.settle()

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

// 暂时读不到的引用不能标成失效，再次显示时重新核对。
func TestReferenceReadFailureIsNotDead(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.backend.set("referenceResolve", &bridge.Error{Code: "failed", Message: "正在恢复设置"})
	target := "biny://file/src/a.ts"
	r.open("s1", 1, RowData{Key: "ref", Kind: "assistant", Turn: "t", Text: "[文件](" + target + ")", Done: true})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	if ui.Untrack(func() bool { return r.store.deadReference(target) }) {
		t.Fatal("暂时读不到的引用被标成失效")
	}
	r.store.openLink(target)
	r.settle()
	r.want("暂时打不开这个引用：正在恢复设置")
	r.wantNo("引用已失效")
}

// 侧栏只列出最近的会话。链接指向更早的会话时到各项目里找，确实没有才说找不到。
func TestSessionLinkFindsUnlistedSession(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.store.catalog.putProject(desk.Project{ID: "p2", Name: "另一个项目", Path: "/work/other"})
	r.settle()
	r.backend.holdOp("referenceResolve")
	missing := &bridge.Error{Code: "not_found", Message: "Conversation is not available."}
	r.store.openLink("biny://session?s=old-1")
	r.settle()
	r.answer("referenceResolve", 0, nil, missing)
	r.settle()
	r.answer("referenceResolve", 1, params{"kind": "thread", "threadId": "old-1"}, nil)
	r.settle()
	calls := r.backend.named("referenceResolve")
	if len(calls) != 2 || calls[0].Args[0] != "p1" || calls[1].Args[0] != "p2" || calls[1].Args[1] != "biny://thread/old-1" {
		t.Fatalf("查找顺序不对：%+v", calls)
	}
	opened := r.backend.named("session.open")
	if len(opened) != 1 || opened[0].Params["projectId"] != "p2" || opened[0].Params["sessionId"] != "old-1" {
		t.Fatalf("没有打开找到的会话：%+v", opened)
	}
	r.store.openLink("biny://session?s=gone")
	r.settle()
	r.answer("referenceResolve", 2, nil, missing)
	r.settle()
	r.answer("referenceResolve", 3, nil, missing)
	r.settle()
	r.want("找不到对应的会话：gone")
}

// 默认在项目浏览器里打开网页，按住 Cmd 单击时交给系统浏览器。
func TestModifierClickOpensSystemBrowser(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.ready(sessionOne)
	r.store.browserLinks = true
	var opened []string
	r.store.platform.OpenURL = func(target string) { opened = append(opened, target) }
	r.open("s1", 1, RowData{Key: "a", Kind: "assistant", Turn: "t", Text: "[文档](https://example.com/docs)", Done: true})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	// 段落比链接宽，点在链接文字上。
	click := func() {
		box, _ := r.Find("文档")
		r.ClickAt(ui.Point{X: box.X + 8, Y: box.Y + box.H/2})
		r.settle()
	}
	r.HoldModifiers(ui.Cmd)
	click()
	r.HoldModifiers(0)
	if !slices.Equal(opened, []string{"https://example.com/docs"}) || r.store.panels.Showing(panels.Browser) {
		t.Fatalf("按住 Cmd 单击没有用系统浏览器：%v", opened)
	}
	click()
	if len(opened) != 1 || !r.store.panels.Showing(panels.Browser) {
		t.Fatal("普通单击应在项目浏览器里打开")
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

// 独立工作树放在项目目录里。回复里的路径按会话自己的目录解析，图片和文件也从那里读。
func TestWorktreeSessionReadsItsOwnFiles(t *testing.T) {
	r := newRig(t, 1180, 760)
	r.backend.holdOp("readInlineImage")
	r.backend.set("readWorkspaceFile", map[string]any{"path": "src/a.ts", "content": "工作树内容", "bytes": 15})
	r.ready(desk.Session{ID: "s1", Title: "会话一", Status: "completed", Isolation: "worktree"}, sessionTwo)
	project := r.store.workspace.Peek().Project.Path
	checkout := project + "/.biny/worktrees/wt-1"
	r.open("s1", 1)
	r.state("s1", func(s *SessionState) { s.Checkout = checkout })
	r.timeline("s1", 1, 2, map[string]any{"reset": true, "rows": []RowData{
		{Key: "a", Kind: "assistant", Turn: "t", Text: "[改动](" + checkout + "/src/a.ts)\n\n![图](" + checkout + "/shots/a.png)", Done: true},
	}})
	r.Advance(time.Second)
	r.settle()
	images := r.backend.named("readInlineImage")
	if len(images) != 1 || images[0].Args[1] != "shots/a.png" || images[0].Args[3] != "s1" {
		t.Fatalf("图片应从工作树读取：%+v", images)
	}
	r.click("a.ts")
	files := r.backend.named("readWorkspaceFile")
	if len(files) != 1 || files[0].Args[1] != "src/a.ts" || files[0].Args[2] != "s1" {
		t.Fatalf("文件应从工作树读取：%+v", files)
	}
	for target, want := range map[string]string{checkout + "/src/a.ts": "src/a.ts", project + "/src/a.ts": "src/a.ts", "src/b.ts": "src/b.ts"} {
		if path, ok := r.store.localPath(target); !ok || path != want {
			t.Errorf("%s 应解析为 %s，实际 %q %t", target, want, path, ok)
		}
	}
}
