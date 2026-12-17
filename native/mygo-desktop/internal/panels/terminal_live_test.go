package panels

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/plugins/terminal"
)

func TestLiveNativeShell(t *testing.T) {
	if os.Getenv("BINY_MYGO_TEST_PTY") != "1" {
		t.Skip("需要本机 Ghostty 运行库")
	}
	dir := t.TempDir()
	term, err := terminal.New(terminal.Options{Dir: dir, Command: []string{"/bin/sh", "-c", "read line; printf 'terminal-output-%s' \"$line\""}})
	if err != nil {
		t.Fatal(err)
	}
	defer term.Close()
	term.Send([]byte("biny\r"))
	select {
	case <-term.Done():
	case <-time.After(8 * time.Second):
		t.Fatal("终端未响应")
	}
	if !strings.Contains(term.Text(), "terminal-output-biny") {
		t.Fatal(term.Text())
	}
}

func TestLiveTerminalProjectSwitch(t *testing.T) {
	if os.Getenv("BINY_MYGO_TEST_PTY") != "1" {
		t.Skip("需要本机 Ghostty 运行库")
	}
	t.Setenv("SHELL", "/bin/sh")
	first := desk.Project{ID: "p1", Path: t.TempDir()}
	r := newRig(t, 1440, 900, func(r *rig) { r.project.Set(first) })
	defer r.panels.Dispose()
	r.open(Terminal)
	g := r.panels.shells(first.ID)
	original := g.current.Peek()
	if original == nil || original.term == nil {
		t.Fatal("未能启动终端")
	}
	r.click("新建终端")
	if len(g.tabs.Peek()) != 2 || g.current.Peek() == original {
		t.Fatal("新标签页没有激活")
	}
	r.click("切换终端")
	if g.current.Peek() != original {
		t.Fatal("未能切回第一个终端")
	}
	r.project.Set(desk.Project{ID: "p2", Path: t.TempDir()})
	r.settle()
	r.open(Terminal)
	if r.panels.shells("p2").current.Peek() == original {
		t.Fatal("项目间复用了终端")
	}
	r.project.Set(first)
	r.settle()
	r.open(Terminal)
	if g.current.Peek() != original {
		t.Fatal("切换项目丢失了终端")
	}
	original.term.Send([]byte("printf '%s%s' mygo- restored\r"))
	for deadline := time.Now().Add(4 * time.Second); !strings.Contains(original.term.Text(), "mygo-restored"); {
		if time.Now().After(deadline) {
			t.Fatal("原来的 Shell 未响应")
		}
		r.settle()
	}
	r.click("关闭当前终端")
	if len(g.tabs.Peek()) != 1 {
		t.Fatal("没有关闭当前终端")
	}
	r.clean()
}
