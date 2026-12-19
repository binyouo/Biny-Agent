package app

import (
	"fmt"
	"strings"
	"testing"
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
