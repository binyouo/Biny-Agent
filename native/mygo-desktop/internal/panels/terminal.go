package panels

import (
	"context"
	"crypto/rand"
	"fmt"
	"slices"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/plugins/terminal"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 适配器持有 PTY，Ghostty 仅负责输入、终端仿真和绘制。收起或换项目不结束进程。
type shellTab struct {
	terminalSlot
	title       *ui.Signal[string]
	exit        *ui.Signal[*int]
	term        *terminal.Terminal
	unsubscribe func()
}
type terminals struct {
	p         *Panels
	at        checkout
	requested string
	tabs      *ui.Signal[[]*shellTab]
	current   *ui.Signal[*shellTab]
	err       *ui.Signal[string]
	busy      *ui.Signal[bool]
}

func (p *Panels) shells(at checkout) *terminals {
	if p.terminals[at] == nil {
		p.terminals[at] = &terminals{p: p, at: at, tabs: ui.NewSignalFunc[[]*shellTab](nil, nil), current: ui.NewSignal[*shellTab](nil), err: ui.NewSignal(""), busy: ui.NewSignal(false)}
	}
	return p.terminals[at]
}

func (p *Panels) ensureTerminal() {
	at := p.scope.Peek().checkout
	g := p.shells(at)
	if g.busy.Peek() {
		return
	}
	g.err.Set("")
	g.busy.Set(true)
	p.shell.Client.Invoke(func(entries []terminalSlot, err error) {
		g.busy.Set(false)
		if !p.open.Peek() || p.view.Peek() != Terminal || p.scope.Peek().checkout != at {
			return
		}
		if err != nil {
			g.err.Set(err.Error())
			return
		}
		var tabs []*shellTab
		var selected *shellTab
		want := g.requested
		g.requested = ""
		if want == "" && g.current.Peek() != nil {
			want = g.current.Peek().SlotID
		}
		for _, entry := range entries {
			var tab *shellTab
			for _, old := range g.tabs.Peek() {
				if old.terminalSlot == entry {
					tab = old
					break
				}
			}
			if tab == nil {
				tab = newShellTab(entry)
			}
			tabs = append(tabs, tab)
			if tab.SlotID == want {
				selected = tab
			}
		}
		for _, old := range g.tabs.Peek() {
			if !slices.Contains(tabs, old) {
				old.detach()
			}
		}
		g.tabs.Set(tabs)
		if len(tabs) == 0 {
			g.current.Set(nil)
			g.connect(nil, "default", false)
			return
		}
		if selected == nil {
			selected = tabs[0]
		}
		g.selectTab(selected)
	}, "listTerminals", at.args()...)
}
func newShellTab(entry terminalSlot) *shellTab {
	title := "终端"
	if entry.SlotID == "preview" {
		title = "开发服务器"
	}
	return &shellTab{terminalSlot: entry, title: ui.NewSignal(title), exit: ui.NewSignal[*int](nil)}
}

// drop 放弃上一个后台进程里的全部终端，返回是否有还在运行的。
func (g *terminals) drop() (running bool) {
	for _, tab := range g.tabs.Peek() {
		running = running || tab.exit.Peek() == nil
		tab.detach()
	}
	g.tabs.Set(nil)
	g.current.Set(nil)
	g.err.Set("")
	return running
}

func (t *shellTab) detach() {
	if t.unsubscribe != nil {
		t.unsubscribe()
		t.unsubscribe = nil
	}
	if t.term != nil {
		_ = t.term.Close()
		t.term = nil
	}
}

func (g *terminals) selectTab(tab *shellTab) {
	g.current.Set(tab)
	if tab.term == nil {
		g.connect(tab, tab.SlotID, false)
	}
}

func (g *terminals) connect(previous *shellTab, slot string, restart bool) {
	if g.busy.Peek() {
		return
	}
	g.busy.Set(true)
	g.err.Set("")
	method, args := "createTerminal", []any{80, 24, slot}
	expected := ""
	if previous != nil && !restart {
		expected = previous.TerminalID
		args = append(args, expected)
	} else if restart && slot == "preview" {
		method, args = "startProjectPreview", []any{nil}
	} else if g.at.session != "" {
		args = append(args, nil)
	}
	tab := newShellTab(terminalSlot{SlotID: slot})
	var sequence int64
	var pending []terminalEvent
	failed := func(err error) {
		tab.detach()
		g.err.Set(err.Error())
	}
	apply := func(e terminalEvent) {
		ok, err := nextTerminalEvent(tab.TerminalID, sequence, tab.exit.Peek() != nil, e)
		if err != nil {
			failed(err)
			return
		}
		if !ok {
			return
		}
		sequence = e.Sequence
		if e.Type == "exit" {
			tab.exit.Set(&e.ExitCode)
			tab.unsubscribe()
			tab.unsubscribe = nil
			return
		}
		tab.term.Feed([]byte(e.Data))
	}
	client := g.p.shell.Client
	tab.unsubscribe = client.On("terminalEvent", func(e terminalEvent) {
		if tab.term == nil {
			if expected == "" || e.TerminalID == expected {
				pending = append(pending, e)
			}
			return
		}
		apply(e)
	})
	client.Invoke(func(handle terminalHandle, err error) {
		g.busy.Set(false)
		if err != nil {
			failed(err)
			return
		}
		if method == "startProjectPreview" && handle.Kind != "script" {
			failed(fmt.Errorf("这个项目使用静态预览，请在浏览器面板查看"))
			return
		}
		if handle.TerminalID == "" || expected != "" && handle.TerminalID != expected {
			failed(fmt.Errorf("终端进程已变化，请重新连接"))
			return
		}
		tab.TerminalID = handle.TerminalID
		ctx, cancel := context.WithCancel(context.Background())
		conn := &terminalConn{ctx: ctx, cancel: cancel, client: client, id: tab.TerminalID, fail: failed}
		term, err := terminal.New(terminal.Options{Conn: conn, Font: terminal.Font{Family: ui.Untrack(kit.MonoStack), Size: 13.5}, NoClipboardWrite: true, NoExitMessage: true,
			OnKey: func(mods ui.Modifiers, key ui.Key) bool {
				if mods == ui.Ctrl && key == ui.KeyBackquote {
					g.p.ToggleTerminal()
					return true
				}
				return false
			},
			OnTitle: func(title string) {
				if slot != "preview" && strings.TrimSpace(title) != "" {
					client.Post(func() { tab.title.Set(title) })
				}
			},
		})
		if err != nil {
			cancel()
			failed(err)
			return
		}
		tab.term = term
		sequence = handle.Sequence
		if handle.Replay != "" {
			term.Feed([]byte(handle.Replay))
		}
		for _, e := range pending {
			apply(e)
			if tab.term == nil {
				return
			}
		}
		pending = nil
		tabs := slices.Clone(g.tabs.Peek())
		if i := slices.Index(tabs, previous); i >= 0 {
			previous.detach()
			tabs[i] = tab
		} else {
			tabs = append(tabs, tab)
		}
		g.tabs.Set(tabs)
		g.current.Set(tab)
	}, method, g.at.args(args...)...)
}

func (g *terminals) closeCurrent() {
	tab := g.current.Peek()
	if g.busy.Peek() || tab == nil {
		return
	}
	g.busy.Set(true)
	g.p.shell.Client.Invoke(func(_ any, err error) {
		g.busy.Set(false)
		if err != nil {
			g.err.Set(err.Error())
			return
		}
		tab.detach()
		tabs := slices.DeleteFunc(slices.Clone(g.tabs.Peek()), func(t *shellTab) bool { return t == tab })
		g.tabs.Set(tabs)
		g.current.Set(nil)
		if len(tabs) > 0 {
			g.selectTab(tabs[0])
		}
	}, "disposeTerminal", tab.TerminalID)
}

func (p *Panels) terminalView(at checkout) {
	if at.project == "" {
		return
	}
	g := p.shells(at)
	move := func(key ui.Key) bool {
		tabs := g.tabs.Peek()
		if len(tabs) < 2 || g.busy.Peek() {
			return false
		}
		i := slices.Index(tabs, g.current.Peek())
		switch key {
		case ui.KeyHome:
			i = 0
		case ui.KeyEnd:
			i = len(tabs) - 1
		case ui.KeyLeft:
			i = (i + len(tabs) - 1) % len(tabs)
		case ui.KeyRight:
			i = (i + 1) % len(tabs)
		default:
			return false
		}
		g.selectTab(tabs[i])
		return true
	}
	add := func() { g.connect(nil, rand.Text(), false) }
	toolbar(func() {
		ui.ButtonBase().Label("切换终端").Style(kit.Grow, st.Align(st.Start)).Disabled(g.busy.Get).OnClick(func() { move(ui.KeyRight) }).OnKey(func(e ui.KeyEvent) bool { return move(e.Key) }).Children(func() {
			ui.Text(func() string {
				t := g.current.Get()
				if t == nil {
					return "终端"
				}
				tabs := g.tabs.Get()
				return fmt.Sprintf("%d/%d  %s", slices.Index(tabs, t)+1, len(tabs), t.title.Get())
			}).Style(st.SingleLine(true), st.Width(st.Fill))
		})
		toolButton("add", 26, 15, "新建终端", add).Disabled(g.busy.Get)
		toolButton("copy", 26, 15, "复制终端内容", func() {
			if t := g.current.Peek(); t != nil && t.term != nil {
				ui.Current().WriteClipboard(t.term.Text())
			}
		}).Disabled(func() bool { return g.busy.Get() || g.current.Get() == nil || g.current.Get().term == nil })
		toolButton("trash", 26, 14, "关闭当前终端", g.closeCurrent).Disabled(func() bool { return g.busy.Get() || g.current.Get() == nil })
	})
	ui.Show(func() bool { return p.active(Terminal) }, func() {
		ui.Show(func() bool { return g.err.Get() != "" }, func() { errorBox(g.err, "重试连接", p.ensureTerminal) })
		ui.Dynamic(func() {
			t := g.current.Get()
			if g.busy.Get() && (t == nil || t.term == nil) {
				ui.Row().Style(rest, st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.TextColor(kit.Tertiary)).Children(func() {
					kit.Orb(kit.OrbConnecting, 18)
					kit.Shimmer(func() string { return "正在连接终端…" }, text12)
				})
				return
			}
			if g.err.Get() != "" {
				return
			}
			if t == nil || t.term == nil {
				emptyState("terminal", "没有运行中的终端", "", func() { textButton("add", "启动终端", 30, add) })
				return
			}
			terminal.View(t.term).Style(rest).Focus()
			ui.Show(func() bool { return t.exit.Get() != nil }, func() {
				toolbar(func() {
					ui.Text(fmt.Sprintf("已退出 · %d", *t.exit.Peek())).Style(kit.Grow, st.SingleLine(true))
					textButton("refresh", "重新启动", 26, func() { g.connect(t, t.SlotID, true) })
				})
			})
		})
	})
}
func (p *Panels) Dispose() {
	for _, g := range p.terminals {
		for _, t := range g.tabs.Peek() {
			t.detach()
		}
	}
	p.browser.dispose()
}
