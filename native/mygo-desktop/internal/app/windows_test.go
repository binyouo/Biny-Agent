package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

const controlsWidth = 138

// asWindows 让界面按 Windows 的规则显示，窗口按钮占去右上角。
func asWindows(t *testing.T) {
	mac, controls := kit.Mac, kit.WindowControls
	kit.Mac, kit.WindowControls = false, func() float32 {
		ui.Current() // 真实宽度从当前窗口读取，在窗口之外调用会 panic。
		return controlsWidth
	}
	t.Cleanup(func() { kit.Mac, kit.WindowControls = mac, controls })
}

func TestWindowsButtonsStayClear(t *testing.T) {
	asWindows(t)
	const width = 1000
	r := newRig(t, width, 640)
	r.ready(desk.Session{ID: "s1", Title: "一个非常长的会话标题用来确认标题会在最小化最大化和关闭按钮之前截断而不是被它们盖住一部分文字", Status: "completed"})
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	r.settle()
	r.shot("windows-titlebar")
	group, ok := r.AccessByRole(ui.RoleGroup, "当前位置")
	if !ok || group.Bounds.X+group.Bounds.W > width-controlsWidth {
		t.Fatalf("标题伸到窗口按钮下面：%+v", group.Bounds)
	}
	if _, ok := r.AccessByRole(ui.RoleButton, "收起侧栏"); !ok {
		t.Fatal("缺少侧栏按钮")
	}
	r.store.panels.Show(panels.Files)
	r.Advance(time.Second)
	r.shot("windows-inspector")
	pin, last := r.bounds("切换会话时保持工具栏展开"), r.bounds("引用")
	if b := r.bounds("收起工作区工具"); b.X+b.W > width-controlsWidth || b.Y > 40 || last.X+last.W > pin.X {
		t.Fatalf("工具栏按钮被窗口按钮盖住或互相重叠：%+v %+v %+v", last, pin, b)
	}
}

func TestWindowsProjectPaths(t *testing.T) {
	for target, want := range map[string]string{
		`C:\work\biny\src\main.go`:              "src/main.go",
		`c:\Work\Biny\src\main.go:12`:           "src/main.go",
		"C:/work/biny/src/main.go":              "src/main.go",
		"file:///C:/work/biny/docs/a%20b.md":    "docs/a b.md",
		`src\main.go`:                           "src/main.go",
		"src/main.go":                           "src/main.go",
		`C:\work\binyx\main.go`:                 "",
		`C:\work\biny\..\secret.txt`:            "",
		`\\server\share\main.go`:                "",
		`D:\work\biny\main.go`:                  "",
		"https://example.com/C:/work/biny/a.go": "",
	} {
		got, ok := projectPath(target, `C:\work\biny`)
		if ok != (want != "") || ok && got != want {
			t.Errorf("projectPath(%q) = %q, %t，应为 %q", target, got, ok, want)
		}
	}
	if ref, ok := chatMediaReference(`C:\work\biny\图片 1.png`, mediaRoot{project: `C:\work\biny`}); !ok || ref.path != "图片 1.png" {
		t.Errorf("本地图片 %+v %t", ref, ok)
	}
	if _, ok := chatMediaReference(`C:\Users\me\secret.png`, mediaRoot{project: `C:\work\biny`}); ok {
		t.Error("项目外的图片不应显示")
	}
}
