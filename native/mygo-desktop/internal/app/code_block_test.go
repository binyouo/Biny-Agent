package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestResolveCodeLanguage(t *testing.T) {
	cases := []struct {
		name, hint, target, text, want string
	}{
		{"hint", "bash", "", "ls", "Shell"},
		{"alias", "typescript", "", "const a = 1", "TypeScript"},
		{"path", "", "src/app.go", "package app", "Go"},
		{"json", "text", "", "{\"a\": [1, 2]}", "JSON"},
		{"plain output", "", "", "total 8\ndrwxr-xr-x  2 think", ""},
		{"broken json", "", "", "{not json}", ""},
	}
	for _, c := range cases {
		lang := resolveCodeLanguage(c.hint, c.target, c.text)
		got := ""
		if lang != nil {
			got = lang.Name
		}
		if got != c.want {
			t.Errorf("%s: language %q, want %q", c.name, got, c.want)
		}
	}
}

func TestCommandDetailCodeBlocks(t *testing.T) {
	r := executionRig(t)
	command := "cd ~/CodingAgent/biny && sed -n 270,330p src/desktop/renderer/src/components/Workspace.tsx"
	var lines []string
	for i := 1; i <= 33; i++ {
		lines = append(lines, fmt.Sprintf("output-line-%02d", i))
	}
	output := strings.Join(lines, "\n")
	r.executionDetail(2,
		params{
			"kind":   "parameters",
			"fields": []params{{"name": "description", "value": "查看 Workspace 中 composer 的 DOM 结构"}},
			"code":   []params{{"name": "command", "text": command, "language": "bash"}},
		},
		params{"kind": "command", "status": "success", "output": output},
	)
	r.shot("toolcode-collapsed")

	// 参数块以键名为标签，命令输出首屏只给 10 行。
	for _, want := range []string{"参数", "command", "sed -n 270,330p", "结果", "命令输出", "output-line-01", "output-line-10", "显示其余 23 行…"} {
		r.want(want)
	}
	r.wantNo("output-line-11")

	// 复制不依赖当前展开状态，始终是完整输出和原始命令。
	r.click("复制命令输出")
	if got := r.Clipboard(); got != output {
		t.Fatalf("collapsed copy lost lines: %d bytes, want %d", len(got), len(output))
	}
	r.click("复制command")
	if got := r.Clipboard(); got != command {
		t.Fatalf("copied command %q", got)
	}

	r.click("显示其余 23 行…")
	r.want("output-line-33")
	r.want("收起输出")
	r.shot("toolcode-expanded")
	r.click("收起输出")
	r.wantNo("output-line-11")
	r.want("显示其余 23 行…")

	if u := r.Untracked(); len(u) > 0 {
		t.Errorf("未追踪的读取：%s", strings.Join(u, "\n"))
	}
	if w := r.OwnedWrites(); len(w) > 0 {
		t.Errorf("绑定内写入：%s", strings.Join(w, "\n"))
	}
}

// 执行中的命令显示最后几行，结束后仍停在正在看的地方。
func TestRunningOutputShowsLatestLines(t *testing.T) {
	r := executionRig(t)
	show := func(seq, count int, running bool) {
		r.t.Helper()
		r.executionDetail(seq, params{"kind": "command", "command": "make", "running": running, "output": outputLines(count)})
	}
	show(2, 30, true)
	r.want("output-line-0030", "output-line-0021", "显示前面 20 行…")
	r.wantNo("output-line-0020")
	show(3, 40, true)
	r.want("output-line-0040", "显示前面 30 行…")
	r.wantNo("output-line-0030")
	r.click("复制命令输出")
	if got := r.Clipboard(); got != outputLines(40) {
		t.Fatalf("应复制全部输出：%d 字节", len(got))
	}
	r.click("显示前面 30 行…")
	r.want("output-line-0001", "收起输出")
	r.click("收起输出")
	show(4, 41, false)
	r.want("output-line-0041", "显示前面 31 行…")
}

func outputLines(count int) string {
	var lines []string
	for i := 1; i <= count; i++ {
		lines = append(lines, fmt.Sprintf("output-line-%04d", i))
	}
	return strings.Join(lines, "\n")
}

// 每次更新都会重建输出框：在末尾时跟着新内容，往上翻过就停在原处，翻回末尾后继续跟随。
func TestOutputFollowsEnd(t *testing.T) {
	r := started(t)
	for _, test := range []struct {
		name  string
		first int
		at    func(*outputFollow) (position, end float64)
	}{
		{"短输出", 60, func(f *outputFollow) (float64, float64) { return float64(f.scroll.Y()), float64(f.scroll.MaxY()) }},
		{"虚拟化输出", codeVirtualLines + 200, func(f *outputFollow) (float64, float64) {
			return f.editor.ScrollY(), f.editor.LineTop(f.editor.Buffer.LineCount()) - f.editor.ViewportHeight()
		}},
	} {
		follow, text := &outputFollow{live: true}, ui.NewSignal(outputLines(test.first))
		view := ui.NewTester(func() {
			ui.Dynamic(func() {
				r.store.toolCodeBlock(toolCodeOpts{Text: text.Get(), Output: true, Wrap: true, MaxHeight: 200, Follow: follow})
			})
		}, 600, 400)
		add := func(count int) (float64, float64) {
			text.Set(outputLines(test.first + count))
			view.Frame()
			view.Frame()
			return test.at(follow)
		}
		view.Frame()
		if at, end := test.at(follow); end < 100 || at < end-1 {
			t.Errorf("%s：应从末尾开始，位置 %v，末尾 %v", test.name, at, end)
		}
		if at, end := add(10); at < end-1 {
			t.Errorf("%s：应跟着新内容，位置 %v，末尾 %v", test.name, at, end)
		}
		view.Scroll(ui.Point{X: 100, Y: 100}, 0, -300)
		view.Advance(time.Second)
		up, _ := test.at(follow)
		if at, end := add(20); at != up || at > end-200 {
			t.Errorf("%s：往上翻后应停在 %v，实际 %v，末尾 %v", test.name, up, at, end)
		}
		view.Scroll(ui.Point{X: 100, Y: 100}, 0, 5000)
		view.Advance(time.Second)
		if at, end := add(30); at < end-1 {
			t.Errorf("%s：翻回末尾后应继续跟随，位置 %v，末尾 %v", test.name, at, end)
		}
		view.Close()
	}
}

func TestShortOutputAndErrorBlocks(t *testing.T) {
	r := executionRig(t)
	r.executionDetail(2,
		params{"kind": "command", "status": "failed", "exitCode": 2, "output": "第一行\n第二行"},
		params{"kind": "error", "text": "命令失败：找不到文件"},
	)
	for _, want := range []string{"命令输出 · 退出码 2", "第一行", "第二行", "错误", "命令失败：找不到文件"} {
		r.want(want)
	}
	r.wantNo("显示其余")
	r.click("复制错误")
	if got := r.Clipboard(); got != "命令失败：找不到文件" {
		t.Fatalf("copied error %q", got)
	}
}

func TestFileAndLargeOutputBlocks(t *testing.T) {
	r := executionRig(t)
	r.executionDetail(2, params{
		"kind": "file", "path": "src/app.go", "language": "go", "count": "3 行",
		"text": "package app\n\nfunc Hello() string { return \"hi\" }",
	})
	r.want("src/app.go 3 行")
	r.want("func Hello()")

	// 超过虚拟化阈值的文本走 editor.View，不能卡住或崩溃。
	r.executionDetail(3, params{"kind": "file", "path": "src/large.ts", "language": "typescript", "text": strings.Repeat("const value = 42;\n", 1000)})
	r.want("src/large.ts")
}

func TestLongCodeKeepsCopyInView(t *testing.T) {
	r := started(t)
	var code strings.Builder
	for i := range 80 {
		fmt.Fprintf(&code, "fmt.Println(%d)\n", i)
	}
	r.open("s1", 1, userRow("t", "看一段代码"), RowData{Key: "reply", Kind: "assistant", Turn: "t", Done: true, Text: "```go\n" + code.String() + "```\n\n后文"})
	r.wait()
	r.Scroll(ui.Point{X: 600, Y: 300}, 0, -700)
	r.wait()
	list, _ := r.AccessByRole(ui.RoleList, "对话")
	block, _ := r.AccessByRole(ui.RoleGroup, "代码块 go")
	button, ok := r.AccessByRole(ui.RoleButton, "复制代码")
	if block.Bounds.H < list.Bounds.H {
		t.Fatalf("没有滚到代码块中间：代码块 %+v，列表 %+v", block.Bounds, list.Bounds)
	}
	if !ok || button.Bounds.Y < list.Bounds.Y || button.Bounds.Y > list.Bounds.Y+40 {
		t.Fatalf("代码块滚到中间时复制按钮不在顶部：%+v，列表 %+v", button.Bounds, list.Bounds)
	}
	r.click("复制代码")
	r.want("已复制")
	if r.Clipboard() != code.String() {
		t.Fatalf("复制的代码不完整：%d 字节", len(r.Clipboard()))
	}
}
