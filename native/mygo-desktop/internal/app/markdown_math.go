package app

import (
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"
)

type formula struct {
	TeX     string  `json:"tex"`
	Size    float32 `json:"size"`
	Display bool    `json:"display"`
}

type equation struct {
	Image                string
	Width, Height, Depth float32
	source               ui.ImageSource
}

type mathResult struct{ Formulas []*equation }

// withMath 每个可见文档独立合批。先显示 TeX，得到真实基线后仅重排这个文档。
// Markdown 的行内对象是同步构造的，Draw 可能每帧调用，绘制期间不能再发请求。
func (s *Store) withMath(opts *markdown.Options, render func(*markdown.Options)) {
	c := ui.Current()
	open := map[string]*ui.Signal[bool]{}
	ui.DynamicOn(func() bool { return c.Theme().Dark }, func(dark bool) {
		cache := map[formula]*equation{}
		var pending []formula
		var cancel func()
		alive := true
		ui.OnCleanup(func() {
			alive = false
			if cancel != nil {
				cancel()
			}
		})
		revision := ui.NewSignal(0)
		var flush func()
		flush = func() {
			cancel = nil
			if !alive || len(pending) == 0 {
				return
			}
			batch := pending[:min(32, len(pending))]
			pending = pending[len(batch):]
			var result mathResult
			s.call("render.diagram", params{"language": "math", "dark": dark, "formulas": batch}, &result, func(err error) {
				if !alive {
					return
				}
				changed := false
				if err == nil && len(result.Formulas) == len(batch) {
					for i, v := range result.Formulas {
						if v == nil || v.Width <= 0 || v.Height <= 0 || v.Depth < 0 {
							continue
						}
						v.source = dataImage(v.Image)
						v.Image = ""
						if v.source != nil {
							cache[batch[i]] = v
							changed = true
						}
					}
				}
				if changed {
					revision.Set(revision.Peek() + 1)
				}
				if len(pending) > 0 && cancel == nil {
					flush()
				}
			})
		}
		lookup := func(f formula) *equation {
			if item, ok := cache[f]; ok {
				return item
			}
			if len(cache) >= 128 || len(f.TeX) > 4096 || strings.TrimSpace(f.TeX) == "" {
				return nil
			}
			cache[f] = nil
			pending = append(pending, f)
			if cancel == nil {
				cancel = c.After(40*time.Millisecond, flush)
			}
			return nil
		}
		options := &markdown.Options{Extensions: opts.Extensions, Theme: opts.Theme, ShareSelection: opts.ShareSelection, OnLink: opts.OnLink, LinkMenu: opts.LinkMenu, PreserveLineBreaks: opts.PreserveLineBreaks, Block: opts.Block, Code: opts.Code}
		options.HTML = func(raw string) { (&htmlView{s: s, o: options, open: open, key: raw}).show(raw) }
		options.InlineMath = func(tex string, size float32) (markdown.InlineObject, bool) {
			item := lookup(formula{tex, size, false})
			if item == nil {
				return markdown.InlineObject{}, false
			}
			return markdown.InlineObject{Width: item.Width, Height: item.Height, Depth: item.Depth, Draw: func(p *ui.Painter, r ui.Rect) { p.Image(item.source, r, ui.Contain) }}, true
		}
		// 单元格和 HTML 里的 Markdown 会另建视图，复用当前文档的公式缓存和折叠状态。
		options.Block = func(doc *parser.Document, i int) bool {
			switch {
			case (&htmlView{s: s, o: options, open: open}).inlineSection(doc, i):
				return true
			case opts.Block == nil:
				return false
			case doc.Block(i).Kind == parser.Table:
				s.chatTable(doc, i, func() bool { return false }, options)
				return true
			}
			return opts.Block(doc, i)
		}
		options.Math = func(tex string) {
			item := lookup(formula{tex, opts.Theme.FontSize, true})
			ui.Column().Label("公式 "+tex).Role(ui.RoleGroup).Style(st.Width(st.Fill), st.Align(st.Center), st.MarginBottom(opts.Theme.FontSize*0.7)).Children(func() {
				if item == nil {
					ui.Text(tex).PreserveSpaces().Selectable()
					return
				}
				// 限制滚动窗口而非图片本身。短公式由外层居中，宽公式从左端开始。
				ui.Column().Style(st.Width(item.Width), st.MaxWidth(st.Fill), st.Overflow(st.ScrollX), st.Align(st.Start)).Children(func() {
					ui.Image(func() ui.ImageSource { return item.source }).Fit(ui.Contain).Style(st.Width(item.Width), st.NoShrink(true), st.Height(item.Height+item.Depth))
				})
			})
		}
		ui.DynamicOn(revision.Get, func(int) { render(options) })
	})
}
