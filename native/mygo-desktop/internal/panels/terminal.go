package panels

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/plugins/terminal"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 伪终端由原生进程持有，重建界面和切换项目时不会重复执行启动命令。
type shellTab struct {
	number     int
	title, err *ui.Signal[string]
	exit       *ui.Signal[*int]
	term       *terminal.Terminal
}
type terminals struct {
	tabs    *ui.Signal[[]*shellTab]
	current *ui.Signal[*shellTab]
	seq     int
}

func (p *Panels) shells(id string) *terminals {
	if p.terminals[id] == nil {
		p.terminals[id] = &terminals{tabs: ui.NewSignalFunc[[]*shellTab](nil, nil), current: ui.NewSignal[*shellTab](nil)}
	}
	return p.terminals[id]
}

func (p *Panels) ensureTerminal() {
	project := ui.Untrack(p.project.Get)
	if project.ID != "" && p.shells(project.ID).current.Peek() == nil {
		p.createTerminal()
	}
}

func (p *Panels) createTerminal() {
	project := ui.Untrack(p.project.Get)
	if project.ID == "" || project.Missing || !filepath.IsAbs(project.Path) {
		p.shell.Fail(fmt.Errorf("无法打开项目目录"))
		return
	}
	group := p.shells(project.ID)
	group.seq++
	tab := &shellTab{number: group.seq, title: ui.NewSignal(fmt.Sprintf("终端 %d", group.seq)), err: ui.NewSignal(""), exit: ui.NewSignal[*int](nil)}
	group.tabs.Set(append(slices.Clone(group.tabs.Peek()), tab))
	term, err := terminal.New(terminal.Options{
		Dir: project.Path, ShellIntegration: true, NoClipboardWrite: true,
		OnExit: func(code int) { p.shell.Client.Post(func() { tab.exit.Set(&code) }) },
		OnTitle: func(title string) {
			if strings.TrimSpace(title) != "" {
				p.shell.Client.Post(func() { tab.title.Set(title) })
			}
		},
	})
	if err != nil {
		tab.err.Set(err.Error())
	} else {
		tab.term = term
	}
	group.current.Set(tab)
}
func (g *terminals) remove(tab *shellTab) {
	tabs := slices.Clone(g.tabs.Peek())
	i := slices.Index(tabs, tab)
	if i < 0 {
		return
	}
	tabs = slices.Delete(tabs, i, i+1)
	g.tabs.Set(tabs)
	if g.current.Peek() == tab {
		if len(tabs) == 0 {
			g.current.Set(nil)
		} else {
			g.current.Set(tabs[min(i, len(tabs)-1)])
		}
	}
	if tab.term != nil {
		_ = tab.term.Close()
	}
}
func (p *Panels) terminalView(project string) {
	if project == "" {
		return
	}
	group := p.shells(project)
	toolbar(func() {
		ui.Box().Style(kit.Grow).Children(func() {
			ui.Dynamic(func() {
				tabs := group.tabs.Get()
				t := group.current.Get()
				if t == nil {
					ui.Text("终端")
					return
				}
				ui.ButtonBase().Label("切换终端").Style(st.Width(st.Fill), st.Align(st.Start)).OnClick(func() {
					if len(tabs) > 1 {
						group.current.Set(tabs[(slices.Index(tabs, t)+1)%len(tabs)])
					}
				}).Children(func() {
					ui.Text(func() string { return fmt.Sprintf("%d/%d  %s", slices.Index(tabs, t)+1, len(tabs), t.title.Get()) }).Style(st.SingleLine(true), st.Width(st.Fill))
				})
			})
		})
		toolButton("add", 26, 15, "新建终端", p.createTerminal)
		toolButton("copy", 26, 15, "复制终端内容", func() {
			if t := group.current.Peek(); t != nil && t.term != nil {
				ui.Current().WriteClipboard(t.term.Text())
			}
		})
		toolButton("trash", 26, 14, "关闭当前终端", func() {
			if t := group.current.Peek(); t != nil {
				group.remove(t)
			}
		})
	})
	ui.Show(func() bool { return p.active(Terminal) }, func() {
		ui.DynamicOn(group.current.Get, func(t *shellTab) {
			if t == nil {
				emptyState("terminal", "没有运行中的终端", "", func() { textButton("add", "启动终端", 30, p.createTerminal) })
				return
			}
			if t.term == nil {
				emptyState("terminal", "终端启动失败", t.err.Peek(), func() { textButton("refresh", "重试", 30, func() { group.remove(t); p.createTerminal() }) })
				return
			}
			terminal.View(t.term).Style(rest).Focus()
			ui.Show(func() bool { return t.exit.Get() != nil }, func() {
				toolbar(func() {
					ui.Text(fmt.Sprintf("进程已结束 · 退出码 %d", *t.exit.Peek()))
					textButton("refresh", "重新启动", 26, func() { group.remove(t); p.createTerminal() })
				})
			})
		})
	})
}

func (p *Panels) Dispose() {
	for _, g := range p.terminals {
		for _, t := range g.tabs.Peek() {
			if t.term != nil {
				_ = t.term.Close()
			}
		}
	}
	p.browser.dispose()
}
