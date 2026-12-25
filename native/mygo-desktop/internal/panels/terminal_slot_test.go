package panels

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

func TestTerminalEventOrdering(t *testing.T) {
	for _, f := range []struct {
		id                 string
		sequence           int64
		exited, apply, gap bool
	}{
		{"owned", 4, false, false, false}, {"other", 6, false, false, false}, {"owned", 5, false, false, false},
		{"owned", 6, false, true, false}, {"owned", 7, false, false, true}, {"owned", 6, true, false, false},
	} {
		apply, err := nextTerminalEvent("owned", 5, f.exited, terminalEvent{TerminalID: f.id, Sequence: f.sequence, Type: "data"})
		if apply != f.apply || (err != nil) != f.gap {
			t.Fatalf("%+v: %v %v", f, apply, err)
		}
	}
}

func (r *rig) emitTerminal(e terminalEvent) {
	b, _ := json.Marshal(e)
	r.client.Emit("terminalEvent", b)
	r.Frame()
}

func TestTerminalInitialListOwnsCreation(t *testing.T) {
	r := newRig(t, 800, 600)
	r.backend.holdOp("listTerminals")
	r.open(Terminal)
	pending := r.count("listTerminals", 1)
	r.panels.Close()
	pending.reply <- response{value: []terminalSlot{}}
	r.settle()
	r.count("createTerminal", 0)
	r.open(Terminal)
	retry := r.count("listTerminals", 2)
	retry.reply <- response{err: errors.New("offline")}
	r.settle()
	r.count("createTerminal", 0)
	r.click("重试连接")
	r.count("listTerminals", 3)
	r.clean()
}

func TestTerminalPreviewReplayAndRestart(t *testing.T) {
	r := newRig(t, 800, 600)
	defer r.panels.Dispose()
	r.backend.results["listTerminals"] = []terminalSlot{{SlotID: "default", TerminalID: "one"}, {SlotID: "preview", TerminalID: "web"}}
	r.backend.holdOp("createTerminal")
	r.backend.results["startProjectPreview"] = terminalHandle{TerminalID: "web2", Kind: "script", Replay: "boot"}
	r.panels.shells(checkout{project: "p1"}).requested = "preview"
	r.open(Terminal)
	request := r.count("createTerminal", 1)
	if len(request.Args) != 5 || request.Args[3] != "preview" || request.Args[4] != "web" {
		t.Fatal(request.Args)
	}
	r.emitTerminal(terminalEvent{TerminalID: "web", Sequence: 1, Type: "data", Data: "old"})
	r.emitTerminal(terminalEvent{TerminalID: "web", Sequence: 2, Type: "data", Data: "-new"})
	request.reply <- response{value: terminalHandle{TerminalID: "web", Replay: "old", Sequence: 1}}
	r.settle()
	group := r.panels.shells(checkout{project: "p1"})
	tab := group.current.Peek()
	if tab.term == nil || !strings.Contains(tab.term.Text(), "old-new") || strings.Contains(tab.term.Text(), "oldold") {
		t.Fatalf("replay mismatch: %v", group.err.Peek())
	}
	r.emitTerminal(terminalEvent{TerminalID: "web", Sequence: 3, Type: "exit", ExitCode: 23})
	if tab.exit.Peek() == nil || *tab.exit.Peek() != 23 {
		t.Fatal("exit not reflected")
	}
	r.click("重新启动")
	r.count("startProjectPreview", 1)
	if group.current.Peek().TerminalID != "web2" {
		t.Fatal("restarted wrong slot")
	}
	r.focus("切换终端")
	r.KeyPress(0, ui.KeyHome)
	r.run(20 * time.Millisecond)
	if group.current.Peek().SlotID != "default" {
		t.Fatal("Home did not select first slot")
	}
	r.count("createTerminal", 2).reply <- response{err: errors.New("exited")}
	r.settle()
	r.emitTerminal(terminalEvent{TerminalID: "one", Sequence: 1, Type: "data", Data: "late"})
	if group.current.Peek().term != nil || group.err.Peek() == "" {
		t.Fatal("failed attach accepted output")
	}
	r.clean()
}

func (r *rig) checkToolbar(width, height float32, names ...string) {
	r.t.Helper()
	var controls []ui.Rect
	for _, name := range names {
		nodes := r.nodes(name)
		if len(nodes) != 1 {
			r.t.Fatalf("%s: %d controls", name, len(nodes))
		}
		b := nodes[0].Bounds
		if b.X < 0 || b.Y < 0 || b.W < 12 || b.H < 10 || b.X+b.W > width+0.5 || b.Y+b.H > height+0.5 {
			r.t.Fatalf("%s: clipped at %vx%v: %+v", name, width, height, b)
		}
		for _, other := range controls {
			if min(b.X+b.W, other.X+other.W)-max(b.X, other.X) > .5 && min(b.Y+b.H, other.Y+other.H)-max(b.Y, other.Y) > .5 {
				r.t.Fatalf("%s: overlap %+v %+v", name, b, other)
			}
		}
		controls = append(controls, b)
	}
}

func TestTerminalToolbarMatrix(t *testing.T) {
	defer kit.FontSize.Set(kit.FontSize.Peek())
	for _, width := range []float32{800, 1440} {
		r := newRig(t, width, 600)
		r.backend.holdOp("listTerminals")
		r.panels.SetWidth(300)
		r.open(Terminal)
		for _, dark := range []bool{false, true} {
			r.SetDark(dark)
			for _, size := range []float32{10, 13, 32} {
				kit.FontSize.Set(size)
				r.Frame()
				r.checkToolbar(width, 600, "切换终端", "新建终端", "复制终端内容", "关闭当前终端")
			}
		}
		r.clean()
	}
}
