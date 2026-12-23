package app

import (
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"
)

const (
	// mathBatch 与后台单次接受的公式数一致。
	mathBatch = 32
	// mathPerDocument 是一份文档最多渲染的公式数，超出的显示源码。
	mathPerDocument = 512
	// mathCacheBytes 限制公式图片占用的内存，超出后先丢掉没在显示、最久没用的。
	mathCacheBytes = 64 << 20
	// mathRefresh 是公式分批到达时重排同一处内容的最短间隔。
	mathRefresh = 300 * time.Millisecond
	// mathAttempts 是一批公式渲染失败后最多尝试的次数。
	mathAttempts = 3
)

type formula struct {
	TeX     string  `json:"tex"`
	Size    float32 `json:"size"`
	Display bool    `json:"display"`
}

type mathKey struct {
	formula
	dark bool
}

type equation struct {
	Image                string
	Width, Height, Depth float32
	source               ui.ImageSource
	// views 是正在显示或等待这个公式的内容。
	views   map[*mathView]bool
	waiting bool
	used    int
}

// bytes 估算两倍图解码后的内存。
func (e *equation) bytes() int {
	if e.source == nil {
		return 0
	}
	return int(e.Width*(e.Height+e.Depth)) * 16
}

type mathResult struct{ Formulas []*equation }

// mathView 是界面上一处含公式的内容，用到的公式到达后重新排版。
type mathView struct {
	revision *ui.Signal[int]
	items    []*equation
}

// mathPress 渲染并缓存公式图片，一个窗口共用一份。消息滚出屏幕就会销毁，滚回来时直接用缓存，不会先闪一下源码。
// Markdown 的行内对象是同步构造的，绘制期间不能再发请求，所以先显示 TeX，图片到达后只重排用到它的部分。
type mathPress struct {
	s        *Store
	items    map[mathKey]*equation
	pending  []mathKey
	arrived  map[*mathView]bool
	shown    time.Time
	size     int
	used     int
	failures int
	busy     bool
	c        *ui.Context
	cancel   func()
}

func newMathPress(s *Store) *mathPress {
	return &mathPress{s: s, items: map[mathKey]*equation{}, arrived: map[*mathView]bool{}}
}

// lookup 返回已画好的公式。还没有图片时发起渲染并返回空，画好后通知 view。
func (p *mathPress) lookup(c *ui.Context, view *mathView, f formula) *equation {
	key := mathKey{f, c.Theme().Dark}
	item := p.items[key]
	if item == nil {
		item = &equation{views: map[*mathView]bool{}, waiting: true}
		p.items[key] = item
		p.pending = append(p.pending, key)
		p.schedule(c, 40*time.Millisecond)
	}
	p.used++
	item.used = p.used
	if !item.views[view] {
		item.views[view] = true
		view.items = append(view.items, item)
	}
	if item.source != nil {
		return item
	}
	// 切换主题后重画期间先显示另一主题的图，避免高度跳动。
	if other := p.items[mathKey{f, !key.dark}]; other != nil && other.source != nil {
		return other
	}
	return nil
}

func (p *mathPress) schedule(c *ui.Context, delay time.Duration) {
	if p.busy || p.cancel != nil && p.c == c {
		return
	}
	// 上次安排在另一个窗口上时改到当前窗口，那个窗口可能已经关闭。
	if p.cancel != nil {
		p.cancel()
	}
	p.c, p.cancel = c, c.After(delay, func() {
		p.cancel = nil
		p.flush(c)
	})
}

func (p *mathPress) flush(c *ui.Context) {
	dark := c.Theme().Dark
	// 已经滚走的内容和换掉的主题不用再画，快速翻过长对话时先画眼前的。
	p.pending = slices.DeleteFunc(p.pending, func(key mathKey) bool {
		stale := key.dark != dark || len(p.items[key].views) == 0
		if stale {
			delete(p.items, key)
		}
		return stale
	})
	if len(p.pending) == 0 {
		p.publish(c)
		return
	}
	batch := slices.Clone(p.pending[:min(mathBatch, len(p.pending))])
	p.pending = p.pending[len(batch):]
	formulas := make([]formula, len(batch))
	for i, key := range batch {
		formulas[i] = key.formula
	}
	p.busy = true
	var result mathResult
	p.s.call("render.diagram", params{"language": "math", "dark": dark, "formulas": formulas}, &result, func(err error) {
		p.busy = false
		if err != nil || len(result.Formulas) != len(batch) {
			// 渲染排队太多或后台重启时稍后再试，仍不成功就先显示源码，下次显示这段内容时再请求。
			p.publish(c)
			if p.failures++; p.failures < mathAttempts {
				p.pending = append(batch, p.pending...)
				p.schedule(c, time.Duration(p.failures)*time.Second)
				return
			}
			for _, key := range batch {
				delete(p.items, key)
			}
		} else {
			p.failures = 0
			for i, v := range result.Formulas {
				item := p.items[batch[i]]
				item.waiting = false
				if v == nil || v.Width <= 0 || v.Height <= 0 || v.Depth < 0 {
					continue
				}
				item.Width, item.Height, item.Depth, item.source = v.Width, v.Height, v.Depth, dataImage(v.Image)
				if item.source == nil {
					continue
				}
				p.size += item.bytes()
				for view := range item.views {
					p.arrived[view] = true
				}
			}
			p.prune()
		}
		if len(p.pending) == 0 || c.Now().Sub(p.shown) >= mathRefresh {
			p.publish(c)
		}
		if len(p.pending) > 0 {
			p.flush(c)
		}
	})
}

// publish 让用到新图片的内容重新排版。
func (p *mathPress) publish(c *ui.Context) {
	if len(p.arrived) == 0 {
		return
	}
	p.shown = c.Now()
	for view := range p.arrived {
		view.revision.Set(view.revision.Peek() + 1)
	}
	clear(p.arrived)
}

func (p *mathPress) prune() {
	if p.size <= mathCacheBytes {
		return
	}
	var idle []mathKey
	for key, item := range p.items {
		if len(item.views) == 0 && !item.waiting {
			idle = append(idle, key)
		}
	}
	slices.SortFunc(idle, func(a, b mathKey) int { return p.items[a].used - p.items[b].used })
	for _, key := range idle {
		if p.size <= mathCacheBytes/2 {
			return
		}
		p.size -= p.items[key].bytes()
		delete(p.items, key)
	}
}

func (d *chatDoc) lookup(view *mathView, f formula) *equation {
	if !d.seen[f] {
		if len(d.seen) >= mathPerDocument || len(f.TeX) > 4096 || strings.TrimSpace(f.TeX) == "" {
			return nil
		}
		d.seen[f] = true
	}
	return d.s.math.lookup(d.c, view, f)
}

// follow 显示一处含公式的内容，图片到达或主题变化后重新排版。
func (d *chatDoc) follow(show func(view *mathView)) {
	type version struct {
		revision int
		dark     bool
	}
	view := &mathView{revision: ui.NewSignal(0)}
	ui.OnCleanup(func() {
		for _, item := range view.items {
			delete(item.views, view)
		}
	})
	ui.DynamicOn(func() version { return version{view.revision.Get(), d.c.Theme().Dark} }, func(version) { show(view) })
}

func (d *chatDoc) inline(view *mathView) func(string, float32) (markdown.InlineObject, bool) {
	return func(tex string, size float32) (markdown.InlineObject, bool) {
		item := d.lookup(view, formula{tex, size, false})
		if item == nil {
			return markdown.InlineObject{}, false
		}
		return markdown.InlineObject{Width: item.Width, Height: item.Height, Depth: item.Depth, Draw: func(p *ui.Painter, r ui.Rect) { p.Image(item.source, r, ui.Contain) }}, true
	}
}

// equation 显示独立成行的公式。
func (d *chatDoc) equation(tex string, size float32) {
	d.follow(func(view *mathView) {
		item := d.lookup(view, formula{tex, size, true})
		ui.Column().Label("公式 "+tex).Role(ui.RoleGroup).Style(st.Width(st.Fill), st.Align(st.Center), st.MarginBottom(size*0.7)).Children(func() {
			if item == nil {
				ui.Text(tex).PreserveSpaces().Selectable()
				return
			}
			// 限制滚动窗口而非图片本身。短公式由外层居中，宽公式从左端开始。
			ui.Column().Style(st.Width(item.Width), st.MaxWidth(st.Fill), st.Overflow(st.ScrollX), st.Align(st.Start)).Children(func() {
				ui.Image(func() ui.ImageSource { return item.source }).Fit(ui.Contain).Style(st.Width(item.Width), st.NoShrink(true), st.Height(item.Height+item.Depth))
			})
		})
	})
}

// mathParagraph 返回含有行内公式的段落或标题的源码。脚注和引用式链接要靠文档其他位置的定义，单独排版会丢失，等写完再显示公式。
func mathParagraph(doc *parser.Document, i int) (string, bool) {
	b := doc.Block(i)
	if b.Kind != parser.Paragraph && b.Kind != parser.Heading {
		return "", false
	}
	math := false
	for _, span := range doc.Inlines(i) {
		switch span.Kind {
		case parser.Math:
			math = true
		case parser.FootnoteRef:
			return "", false
		case parser.Link, parser.Image:
			if !span.Auto && !strings.Contains(doc.Source()[span.Start:span.End], "](") {
				return "", false
			}
		}
	}
	source := strings.TrimRight(doc.Lines(i), "\n")
	if b.Kind == parser.Heading {
		source = strings.Repeat("#", b.Level) + " " + strings.ReplaceAll(source, "\n", " ")
	}
	return source, math
}
