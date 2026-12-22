package app

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestDiffHighlightsByFileAndKeepsSidesApart(t *testing.T) {
	lines := strings.Split("diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -1,3 +1,3 @@\n package main\n-var a = `open\n+var a = 1\n func main() {}\ndiff --git a/b.unknown b/b.unknown\n+func main() {}", "\n")
	spans := diffSpans(lines, "mmmhcdacma", "")
	for i, line := range lines {
		var text strings.Builder
		for _, span := range spans[i] {
			text.WriteString(span.Text)
		}
		if text.String() != line {
			t.Errorf("第 %d 行文字变了：%q", i, text.String())
		}
	}
	// 删除行里没有闭合的反引号只影响旧文件一侧，新增行仍按代码着色。
	if len(spans[6]) < 4 {
		t.Errorf("新增行没有语法高亮：%v", spans[6])
	}
	if len(spans[3]) != 1 || len(spans[9]) != 1 {
		t.Errorf("段头和未知语言不应着色：%v %v", spans[3], spans[9])
	}
	if named := diffSpans([]string{"+func main() {}"}, "", "x.go"); len(named[0]) < 3 {
		t.Errorf("没有文件头时应采用给定的文件名：%v", named[0])
	}
}

func TestMediaFallsBackBetweenSources(t *testing.T) {
	r := mediaRig(t, `<video><source src="./a.webm"><source src="./b.mp4"></video>`)
	r.click("播放视频")
	r.answer("getWorkspaceMediaUrl", 0, nil, errors.New("offline"))
	calls := r.backend.named("getWorkspaceMediaUrl")
	if len(calls) != 2 || calls[0].Args[1] != "a.webm" || calls[1].Args[1] != "b.mp4" {
		t.Fatalf("应依次尝试两个地址：%#v", calls)
	}
	if r.HasText("offline") {
		t.Error("还有可用地址时不应报错")
	}
	r.answer("getWorkspaceMediaUrl", 1, mediaAddress{"file:///tmp/file", "text/plain"}, nil)
	r.click("重试播放")
	if calls = r.backend.named("getWorkspaceMediaUrl"); len(calls) != 3 || calls[2].Args[1] != "a.webm" {
		t.Fatalf("重试应从第一个地址开始：%#v", calls)
	}
}

func TestDiagramReusesRenderedPictures(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne, sessionTwo)
	r.backend.holdOp("render.diagram")
	r.open("s1", 1, RowData{Key: "a", Kind: "assistant", Text: diagramMarkdown, Turn: "t", Done: true})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	r.answer("render.diagram", 0, params{"image": mediaTestImage}, nil)
	r.SetDark(true)
	r.settle()
	r.shot("diagram-inline")
	if _, ok := r.AccessNamed("展开图表"); !ok {
		t.Error("切换主题重绘时应保留上一张图")
	}
	r.answer("render.diagram", 1, params{"image": mediaTestImage}, nil)
	r.SetDark(false)
	r.settle()
	if calls := r.backend.named("render.diagram"); len(calls) != 2 {
		t.Errorf("切回画过的主题不应再次请求：%d", len(calls))
	}
}
