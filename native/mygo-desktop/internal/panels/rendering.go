package panels

import (
	"slices"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// RenderingPanel 仅保留用户实际打开过的图表，由聊天层提供当前主题的图和导出操作。
type RenderingPanel struct {
	Language, Source string
	Draw             func(zoom int)
	Save             func(source bool)
}

type renderingTab struct {
	RenderingPanel
	raw  bool
	zoom int // 0 适应窗口，否则为百分比
}

type renderings struct {
	items  []renderingTab
	active int
}

func (r renderings) open(value RenderingPanel) renderings {
	for i, tab := range r.items {
		if tab.Language == value.Language && tab.Source == value.Source {
			r.active = i
			return r
		}
	}
	r.active = len(r.items)
	r.items = append(slices.Clip(r.items), renderingTab{RenderingPanel: value})
	return r
}

func (r renderings) close() renderings {
	if len(r.items) > 0 {
		r.items = slices.Delete(slices.Clone(r.items), r.active, r.active+1)
		r.active = max(0, min(r.active, len(r.items)-1))
	}
	return r
}

func (r renderings) update(edit func(*renderingTab)) renderings {
	r.items = slices.Clone(r.items)
	edit(&r.items[r.active])
	return r
}

func (r renderings) move(delta int) renderings {
	if n := len(r.items); n > 0 {
		r.active = (r.active + delta + n) % n
	}
	return r
}

func scaleRendering(tab *renderingTab, delta int) {
	if delta == 0 {
		tab.zoom = 0
		return
	}
	if tab.zoom == 0 {
		tab.zoom = 100
	}
	tab.zoom = min(400, max(25, tab.zoom+delta))
}

func (r renderings) scale(delta int) renderings {
	return r.update(func(tab *renderingTab) { scaleRendering(tab, delta) })
}

// OpenRendering 在当前会话的预览面板里打开或切到同一张图表。
func (p *Panels) OpenRendering(value RenderingPanel) {
	p.sync()
	if p.scope.Peek().project == "" {
		return
	}
	s := p.scope.Peek()
	s.renderings.Set(s.renderings.Peek().open(value))
	p.Show(Rendering)
}

func (p *Panels) closeRendering() {
	s := p.scope.Peek()
	next := s.renderings.Peek().close()
	s.renderings.Set(next)
	if len(next.items) == 0 {
		p.renderFull.Set(false)
		p.view.Set(Files)
		p.Close()
	}
}

func (p *Panels) renderingView(s *scope) {
	ui.Shortcut(0, ui.KeyEscape, func() {
		if p.renderFull.Peek() && p.view.Peek() == Rendering && p.isActive(Rendering) {
			p.renderFull.Set(false)
		}
	})
	ui.Column().Style(fill, st.Background(kit.Surface)).Children(func() {
		ui.Dynamic(func() {
			current := s.renderings.Get()
			if len(current.items) == 0 {
				return
			}
			tab := current.items[current.active]
			edit := func(fn func(*renderingTab)) {
				s.renderings.Set(s.renderings.Peek().update(fn))
			}
			ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Height(headerHeight), st.Align(st.Center), st.Gap(4), st.Padding(0, 8), lineUnder, st.TextColor(kit.Secondary), text12).Children(func() {
				if len(current.items) > 1 {
					for i, item := range current.items {
						i, item := i, item
						ui.ButtonBase().Label("图表标签 "+item.Language+" "+itoa(i+1)).Tooltip(item.Language).FocusRing(false).OnClick(func() {
							s.renderings.Set(s.renderings.Peek().move(i - s.renderings.Peek().active))
						}).Style(st.Padding(4, 8), st.Radius(6), st.TextColor(kit.Secondary), st.When(func() bool { return i == current.active }, st.Background(kit.Selected), st.TextColor(kit.Text))).Children(func() {
							ui.Text(item.Language).Style(st.NoWrap(true), st.MaxWidth(80), st.SingleLine(true))
						})
					}
				}
				toolButton("code", 28, 15, func() string {
					if tab.raw {
						return "显示图表预览"
					}
					return "显示图表源码"
				}, func() { edit(func(t *renderingTab) { t.raw = !t.raw }) })
				toolButton("copy", 28, 15, "复制图表源码", func() { ui.Current().WriteClipboard(tab.Source) })
				toolButton("download", 28, 15, "保存图表", func() {
					if tab.Save != nil {
						tab.Save(tab.raw)
					}
				})
				toolButton("expand", 28, 15, func() string {
					if p.renderFull.Get() {
						return "退出全屏"
					}
					return "全屏预览"
				}, func() { p.renderFull.Set(!p.renderFull.Peek()) })
				ui.Spacer()
				toolButton("close", 28, 16, "关闭图表", p.closeRendering)
			})
			if !tab.raw {
				ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(4), st.Padding(4, 8), st.TextColor(kit.Secondary), text12).Children(func() {
					toolButton("zoom-out", 26, 14, "缩小图表", func() { edit(func(t *renderingTab) { scaleRendering(t, -25) }) })
					ui.Text(func() string {
						if tab.zoom == 0 {
							return "适应窗口"
						}
						return itoa(tab.zoom) + "%"
					}).Style(st.MinWidth(48), st.TextAlign(st.Center), kit.Tabular)
					toolButton("zoom-in", 26, 14, "放大图表", func() { edit(func(t *renderingTab) { scaleRendering(t, 25) }) })
					textButton("", "图表适应窗口", 26, func() { edit(func(t *renderingTab) { scaleRendering(t, 0) }) })
				})
			}
			ui.Dynamic(func() {
				active := s.renderings.Get()
				if len(active.items) == 0 {
					return
				}
				tab := active.items[active.active]
				if tab.raw {
					ui.ScrollView().Style(st.Grow(1), st.MinHeight(0), st.Width(st.Fill), st.Padding(12, 16)).Children(func() {
						ui.Text(tab.Source).Selectable().PreserveSpaces().Style(st.Font(kit.MonoFont), st.FontSize(12), st.LineHeight(1.55), st.TextColor(kit.Text), st.Width(st.Fill))
					})
					return
				}
				canvas := ui.Box().Style(st.Grow(1), st.MinHeight(0), st.Width(st.Fill), st.Background(kit.Code))
				kit.PanSurface(canvas, nil)
				canvas.Children(func() {
					if tab.Draw != nil {
						tab.Draw(tab.zoom)
					}
				})
			})
		})
	})
}
