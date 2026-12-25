package panels

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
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
	home := t.TempDir()
	second := desk.Project{ID: "p2", Path: t.TempDir()}
	first := desk.Project{ID: "p1", Path: t.TempDir()}
	r := newRig(t, 1440, 900, func(r *rig) { r.project.Set(first) })
	// 只与临时 HOME 中的适配器通信。使用与安装包相同的 list/create/terminalEvent 生命周期。
	data := filepath.Join(home, "data")
	for _, sub := range []string{"desktop", "agent"} {
		if err := os.MkdirAll(filepath.Join(data, sub), 0700); err != nil {
			t.Fatal(err)
		}
	}
	state, err := json.Marshal(map[string]any{"version": 2, "projects": []desk.Project{first, second}})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(data, "desktop", "desktop-state.json"), state, 0600); err != nil {
		t.Fatal(err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	root, err := filepath.Abs("../../../..")
	if err != nil {
		t.Fatal(err)
	}
	cmd := bridge.Command{Node: node, Entry: filepath.Join(root, "src/desktop/bridge/main.ts"), Log: os.Stderr, Env: []string{
		"SHELL=/bin/sh", "HOME=" + home, "BINY_AGENT_DIR=" + filepath.Join(data, "agent"), "BINY_KEYCHAIN_SERVICE=com.biny.mygo-beta.test",
		"LANG=zh_CN.UTF-8", "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "NODE_OPTIONS=--import=file://" + filepath.Join(root, "node_modules/tsx/dist/loader.mjs"),
	}}
	if runtime := os.Getenv("BINY_MYGO_TEST_RUNTIME"); runtime != "" {
		cmd.Node = filepath.Join(runtime, "bin/node")
		cmd.Entry = filepath.Join(runtime, "dist/desktop/bridge/main.js")
		cmd.Env = cmd.Env[:len(cmd.Env)-1]
	}
	phase := make(chan error, 1)
	supervisor := bridge.NewSupervisor(cmd, func(p bridge.Phase, err error) {
		if p == bridge.Ready || p == bridge.Failed || p == bridge.Restarting {
			select {
			case phase <- err:
			default:
			}
		}
	}, func(b json.RawMessage) {
		var event struct {
			Method  string
			Payload json.RawMessage
		}
		if json.Unmarshal(b, &event) == nil && event.Method == "terminalEvent" {
			r.client.Post(func() { r.client.Emit(event.Method, event.Payload) })
		}
	})
	supervisor.Start()
	defer supervisor.Stop()
	defer r.panels.Dispose()
	select {
	case err := <-phase:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(25 * time.Second):
		t.Fatal("terminal backend unavailable")
	}
	r.client.Backend = supervisor
	wait := func() {
		t.Helper()
		g := r.panels.shells(checkout{project: r.project.Peek().ID})
		for deadline := time.Now().Add(8 * time.Second); g.busy.Peek(); {
			if time.Now().After(deadline) {
				t.Fatal("terminal request timeout")
			}
			r.settle()
		}
		if g.err.Peek() != "" {
			t.Fatal(g.err.Peek())
		}
	}
	r.open(Terminal)
	wait()
	g := r.panels.shells(checkout{project: first.ID})
	original := g.current.Peek()
	if original == nil || original.term == nil {
		t.Fatal("未能启动终端")
	}
	r.click("新建终端")
	wait()
	if len(g.tabs.Peek()) != 2 || g.current.Peek() == original {
		t.Fatal("新标签页没有激活")
	}
	r.click("切换终端")
	if g.current.Peek() != original {
		t.Fatal("未能切回第一个终端")
	}
	r.project.Set(second)
	r.settle()
	r.open(Terminal)
	wait()
	if r.panels.shells(checkout{project: "p2"}).current.Peek() == original {
		t.Fatal("项目间复用了终端")
	}
	r.project.Set(first)
	r.settle()
	r.open(Terminal)
	wait()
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
	wait()
	if len(g.tabs.Peek()) != 1 {
		t.Fatal("没有关闭当前终端")
	}
	r.clean()
}
