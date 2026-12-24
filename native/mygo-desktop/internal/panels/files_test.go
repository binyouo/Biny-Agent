package panels

import (
	"encoding/base64"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestProjectTree(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.panels.SetWidth(670)
	r.backend.results["listWorkspaceDirectory"] = answer(func(args []any) (any, error) {
		if args[1] == "src" {
			return directory{Entries: []fileEntry{{"main.go", "src/main.go", "file"}}}, nil
		}
		return directory{Entries: []fileEntry{{"src", "src", "directory"}, {".env", ".env", "file"}, {"README.md", "README.md", "file"}}}, nil
	})
	r.backend.results["readWorkspaceFile"] = preview{Path: "src/main.go", Content: "package main", Bytes: 12, Truncated: true}
	r.open(Files)
	r.want("README.md", "src")
	r.wantNo(".env")
	r.click("显示隐藏文件")
	r.want(".env")
	r.click("src")
	r.click("src/main.go")
	r.want("package main", "文件过大")
	r.shot("file-browser")
	r.click("筛选文件")
	r.focus("按名称筛选文件")
	r.Type("MAin")
	r.settle()
	r.wantNo("README.md")
	r.want("main.go")
	r.KeyPress(0, ui.KeyEscape)
	r.settle()
	r.want("README.md")
	r.click("关闭当前文件")
	r.click("折叠所有目录")
	r.wantNo("main.go", "package main")
	r.clean()
}
func TestPreviewOrdering(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.holdOp("readWorkspaceFile")
	r.panels.PreviewFile("x.txt")
	r.run(400 * time.Millisecond)
	first := r.count("readWorkspaceFile", 1)
	r.click("重新读取")
	last := r.count("readWorkspaceFile", 2)
	last.reply <- response{value: preview{Content: "新版"}}
	r.settle()
	first.reply <- response{value: preview{Content: "旧版"}}
	r.settle()
	r.want("新版")
	r.wantNo("旧版")
	r.click("返回文件列表")
	r.panels.PreviewFile("bad.txt")
	r.settle()
	r.count("readWorkspaceFile", 3).reply <- response{err: errTest}
	r.settle()
	r.want("示例错误")
	r.click("重试读取")
	r.count("readWorkspaceFile", 4).reply <- response{value: preview{Binary: true}}
	r.settle()
	r.want("二进制文件")
	r.clean()
}
func TestFindAndAttachReference(t *testing.T) {
	r := newRig(t, 1240, 820)
	var attached Reference
	r.panels.AttachReference = func(ref Reference) { attached = ref }
	ref := Reference{URI: "biny://file/README.md", Label: "说明文档", Kind: "file", Content: "演示引用"}
	r.backend.results["referenceSearch"] = []Reference{ref}
	r.backend.results["referenceResolve"] = ref
	r.open(References)
	r.focus("查找引用")
	r.Type("README")
	r.KeyPress(0, ui.KeyEnter)
	r.settle()
	r.click("说明文档")
	r.want("演示引用")
	r.click("加入对话")
	if attached.URI != ref.URI || attached.ProjectID != "p1" {
		t.Fatal(attached)
	}
	r.click("返回引用列表")
	r.wantNo("演示引用")
	r.clean()
}

func imageDataURL() string {
	return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"></svg>`))
}

func TestImageAndMediaFilePreview(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.panels.SetWidth(670)
	r.backend.results["listWorkspaceDirectory"] = directory{Entries: []fileEntry{{"pic.png", "pic.png", "file"}, {"clip.mp4", "clip.mp4", "file"}}}
	r.backend.results["readWorkspaceFile"] = answer(func(args []any) (any, error) {
		return preview{Path: args[1].(string), Binary: true, Bytes: 12}, nil
	})
	r.backend.results["readInlineImage"] = imageDataURL()
	r.backend.results["getWorkspaceMediaUrl"] = fileMediaAddress{URL: "http://127.0.0.1:3210/media/clip.mp4", MimeType: "video/mp4"}
	r.open(Files)
	r.click("pic.png")
	r.want("缩小图片", "放大图片", "100%", "24 × 24", "向左旋转图片", "向右旋转图片", "适应窗口")
	if len(r.backend.named("readInlineImage")) != 1 {
		t.Fatal("did not load the project image")
	}
	r.click("放大图片")
	r.want("125%")
	r.click("适应窗口")
	r.want("100%")
	r.click("clip.mp4")
	r.want("播放视频", "clip.mp4")
	if calls := r.backend.named("getWorkspaceMediaUrl"); len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "clip.mp4" {
		t.Fatalf("media request: %#v", calls)
	}
	r.clean()
}

func TestMediaFilePreviewFailureAndRetry(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.results["listWorkspaceDirectory"] = directory{Entries: []fileEntry{{"clip.mp4", "clip.mp4", "file"}}}
	r.backend.results["readWorkspaceFile"] = preview{Path: "clip.mp4", Binary: true}
	r.backend.results["getWorkspaceMediaUrl"] = fileMediaAddress{URL: "http://127.0.0.1:3210/media/clip.mp4", MimeType: "text/plain"}
	r.open(Files)
	r.click("clip.mp4")
	r.want("媒体类型或播放地址不匹配")
	r.backend.results["getWorkspaceMediaUrl"] = fileMediaAddress{URL: "http://127.0.0.1:3210/media/clip.mp4", MimeType: "video/mp4"}
	r.click("重试媒体预览")
	r.want("播放视频")
	r.clean()
}

func TestRunHTMLPreviewOpensBrowser(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.results["listWorkspaceDirectory"] = directory{Entries: []fileEntry{{"site.html", "site.html", "file"}}}
	r.backend.results["readWorkspaceFile"] = preview{Path: "site.html", Content: "<h1>hello</h1>", Bytes: 16}
	r.backend.results["htmlPreviewUrl"] = map[string]any{"url": "http://127.0.0.1:4173/site.html"}
	r.open(Files)
	r.click("site.html")
	r.click("运行页面")
	action := r.count("browserAction", 1)
	a, _ := action.Args[1].(map[string]any)
	if a["type"] != "new" || a["url"] != "http://127.0.0.1:4173/site.html" {
		t.Fatalf("browser action: %#v", action.Args)
	}
	if !r.panels.Showing(Browser) {
		t.Fatal("did not open the browser panel")
	}
	r.clean()
}

func TestMessageSnippetRange(t *testing.T) {
	const content = "🍵重复🍵重复"
	if got := selectedRange(ui.SelectedText{Text: content, Start: 4, End: 6}); got != (snippetRange{6, 8, "重复"}) {
		t.Fatal(got)
	}
	r := newRig(t, 1240, 820)
	r.panels.SetWidth(510)
	var attached Reference
	r.panels.SearchZone = func() string { return "Asia/Shanghai" }
	r.panels.AttachReference = func(ref Reference) { attached = ref }
	ref := Reference{URI: "biny://thread/s1/message/m1", Kind: "message", Label: "之前的对话", Content: content, ProjectID: "p1"}
	r.backend.results["referenceKinds"] = []map[string]string{{"kind": "message", "label": "会话消息"}}
	r.backend.results["referenceSearch"] = []Reference{ref}
	r.backend.results["referenceResolve"] = ref
	r.backend.results["referenceCaptureSnippet"] = Reference{URI: "biny://snippet/q", Kind: "snippet", Content: content, Label: content}
	r.open(References)
	r.click("全部类型")
	r.click("会话消息")
	args := r.count("referenceSearch", 1).Args
	if args[1] != "" || args[2] != "message" || args[3] != "Asia/Shanghai" {
		t.Fatal(args)
	}
	r.click("之前的对话")
	box, ok := r.Find(content)
	if !ok {
		t.Fatal("未找到原文")
	}
	r.PressButton(at(box.X+1, box.Y+box.H/2), 0, 1)
	to := at(box.X+box.W-1, box.Y+box.H/2)
	r.MoveTo(to)
	r.ReleaseButton(to, 0)
	r.settle()
	r.click("引用所选文字")
	args = r.count("referenceCaptureSnippet", 1).Args
	if args[1] != ref.URI || args[2] != float64(0) || args[3] != float64(8) || attached.URI != "biny://snippet/q" {
		t.Fatalf("%+v %+v", args, attached)
	}
	r.clean()
}

// 独立工作树会话看到的文件、终端、预览和提交都来自它自己的目录，不是项目目录。
func TestIsolatedSessionUsesItsCheckout(t *testing.T) {
	isolated := ui.NewSignal(false)
	branches := map[string]string{}
	r := newRig(t, 1480, 920, func(r *rig) {
		r.panels.Isolated = isolated.Get
		r.panels.GitStatusChanged = func(project, branch string, dirty bool) { branches[project] = branch }
	})
	last := func(args []any) any { return args[len(args)-1] }
	r.backend.results["listWorkspaceDirectory"] = answer(func(args []any) (any, error) {
		return directory{Entries: []fileEntry{{Name: "README.md", Path: "README.md", Kind: "file"}}}, nil
	})
	r.backend.results["readWorkspaceFile"] = answer(func(args []any) (any, error) {
		return preview{Path: "README.md", Content: map[bool]string{true: "工作树里的内容", false: "项目里的内容"}[last(args) == "s1"]}, nil
	})
	r.backend.results["projectGitStatus"] = answer(func(args []any) (any, error) {
		if last(args) == "s1" {
			return gitStatus{Branch: "biny/wt", Revision: "w1", Files: []gitFile{{Path: "README.md", Status: " M"}}}, nil
		}
		return gitStatus{Branch: "main", Revision: "m1"}, nil
	})
	r.backend.results["projectPreviewAvailability"] = previewAvailability{Available: true, Command: "npm run dev"}
	r.backend.results["projectPreviewStatus"] = previewStatus{Kind: "stopped"}
	r.panels.PreviewFile("README.md")
	r.run(400 * time.Millisecond)
	r.want("项目里的内容")

	// 会话在工作树里执行这件事稍后才读到，打开着的面板换到新目录。
	isolated.Set(true)
	r.settle()
	r.click("README.md")
	r.want("工作树里的内容")
	r.wantNo("项目里的内容")

	r.panels.Show(Commit)
	r.settle()
	r.want("当前分支 biny/wt", "变更（1）")
	if node := r.node(ui.RoleButton, "当前分支 biny/wt"); !node.Disabled {
		t.Fatal("工作树固定在自己的分支上，不应能切换")
	}
	if len(r.backend.named("listProjectBranches")) != 0 || branches["p1"] == "biny/wt" {
		t.Fatalf("工作树的分支不能当成项目的分支：%v", branches)
	}
	r.panels.Show(Browser)
	r.settle()
	if args := r.backend.named("projectPreviewStatus"); len(args) == 0 || last(args[len(args)-1].Args) != "s1" {
		t.Fatalf("预览应针对工作树：%+v", args)
	}

	// 引用里的文件也按它的目录查找，不把消息限制在这个会话里。
	ref := Reference{URI: "biny://file/README.md", Label: "README.md", Kind: "file", ProjectID: "p1", Content: "# 说明", Truncated: true}
	r.backend.results["referenceSearch"], r.backend.results["referenceResolve"] = []Reference{ref}, ref
	r.panels.Show(References)
	r.settle()
	r.focus("查找引用")
	r.Type("README")
	r.KeyPress(0, ui.KeyEnter)
	r.settle()
	r.click("README.md")
	if args := r.count("referenceSearch", 1).Args; len(args) != 6 || args[4] != nil || args[5] != "s1" {
		t.Fatalf("查找引用没有带上会话：%v", args)
	}
	if args := r.count("referenceResolve", 1).Args; len(args) != 3 || args[1] != ref.URI || args[2] != "s1" {
		t.Fatalf("读取引用没有带上会话：%v", args)
	}
	r.want("# 说明", "文件较长，仅显示开头部分。")

	// 换到同一项目里不在工作树的会话，回到项目目录。
	isolated.Set(false)
	r.session.Set(desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	r.settle()
	r.panels.Show(Commit)
	r.settle()
	r.want("当前分支 main")
	r.clean()
}
