package panels

import (
	"github.com/egoist/mygo/ui"
	"testing"
	"time"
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
	r.backend.hold["readWorkspaceFile"] = true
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
