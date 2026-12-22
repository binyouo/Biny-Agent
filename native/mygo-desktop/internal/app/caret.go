package app

import (
	"fmt"
	"math"
	"slices"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	caretMove          = 120 * time.Millisecond
	caretTrail         = 180 * time.Millisecond
	caretBlink         = 1200 * time.Millisecond
	caretIdleStop      = 10 * time.Second
	composerFontSize   = kit.SizeComposer
	composerLineHeight = float32(24)
)

var (
	caretEase   = ui.CubicBezier(0.22, 1, 0.36, 1)
	chipFill    = kit.Mix(kit.Accent, kit.Surface, 0.14)
	chipBorder  = kit.Fade(kit.Accent, 0.45)
	tokenFill   = kit.Fade(kit.Text, 0.06)
	tokenBorder = kit.Fade(kit.Text, 0.16)
	// 完全透明的颜色会被输入框当作没有设置，这里用看不见的最小不透明度。
	hiddenText = st.RGBA(0, 0, 0, 0.004)
)

// 标签的字重和内边距会推开后面的文字，排版图标和光标时要按同样的值计算。
const (
	skillWeight = st.Medium
	chipPadding = 4
)

type trail struct {
	x, width float32
	right    bool
	start    time.Time
}

type layoutKey struct {
	text       string
	chips      string
	width      float32
	fontSize   float32
	fontFamily string
}

// decorations 画出输入框里的引用、技能标签和呼吸光标。
type decorations struct {
	*composerView
	f     *field
	input *ui.TextAreaElement
	lines ui.Reader[ui.TextLines]
	// plain 为真时使用系统光标：组字时的文字还不在内容里，位置只有系统知道。
	plain *ui.Signal[bool]
	hover *ui.Signal[int]
	after func(time.Duration, func()) func()

	shown      bool
	at         caretAt
	x, y       float32
	fromX      float32
	moved      time.Time
	blinked    time.Time
	trails     []trail
	lastTrail  time.Time
	lastKey    layoutKey
	lastLayout *ui.TextLayout
}

func newDecorations(v *composerView, f *field, input *ui.TextAreaElement) *decorations {
	return &decorations{composerView: v, f: f, input: input, plain: ui.NewSignal(false), hover: ui.NewSignal(-1)}
}

func (d *decorations) skills() []skillToken { return skillTokens(d.f.text.Get(), d.knownSkill) }

func (d *decorations) attach() {
	c, focused := ui.Current(), d.complete.focused
	d.lines, d.after = d.input.TrackLines(), c.After
	calm := func() bool { return c.Preferences().ReduceMotion }
	breathing := func() bool { return focused.Get() && !d.plain.Get() && !d.locked() && !calm() }
	d.input.TextRanges(func() []ui.TextRange {
		// 引用的 @ 只占位置，图标画在上面。
		var ranges []ui.TextRange
		for i, token := range (draftText{d.f.text.Get(), d.f.tokens.Get()}).live() {
			border := tokenBorder
			if i == d.hover.Get() {
				border = kit.Accent
			}
			ranges = append(ranges, ui.TextRange{Start: token.Start, End: token.End, Background: tokenFill, BorderWidth: 1, BorderColor: border, Radius: 4, PaddingX: chipPadding})
			ranges = append(ranges, ui.TextRange{Start: token.Start, End: token.Start + 1, Color: hiddenText})
		}
		for _, token := range d.skills() {
			ranges = append(ranges, ui.TextRange{
				Start: token.Start, End: token.End,
				Color: kit.Accent, Weight: skillWeight,
				Background: chipFill, BorderWidth: 1, BorderColor: chipBorder,
				Radius: 4, PaddingX: chipPadding,
			})
		}
		return ranges
	}).Style(st.When(breathing, st.CaretColor(st.Transparent)))
	d.input.DrawOver(func(p *ui.Painter, r ui.Rect) { ui.Untrack(func() bool { d.draw(p, r, breathing()); return true }) })
	ui.Effect(func() {
		d.f.text.Get()
		d.f.tokens.Get()
		d.lines.Get()
		d.s.tools.Get()
		d.hover.Get()
		kit.FontSize.Get()
		kit.FontFamily.Get()
		breathing()
		d.input.Repaint()
	})
	d.input.OnPointer(d.pointer)
	d.input.OnHover(func(in bool) {
		if !in {
			d.hover.Set(-1)
		}
	})
}

func (d *decorations) layout() *ui.TextLayout {
	width := d.input.Bounds().W
	if width <= 0 {
		return nil
	}
	fontSize := kit.FontSize.Peek()
	type chip struct {
		start, end int
		weight     st.Weight
	}
	var chips []chip
	for _, token := range d.f.draft().live() {
		chips = append(chips, chip{token.Start, token.End, st.Regular})
	}
	for _, token := range ui.Untrack(d.skills) {
		chips = append(chips, chip{token.Start, token.End, skillWeight})
	}
	slices.SortFunc(chips, func(a, b chip) int { return a.start - b.start })
	key := layoutKey{text: d.f.text.Peek(), chips: fmt.Sprint(chips), width: width, fontSize: fontSize, fontFamily: kit.FontFamily.Peek()}
	if d.lastLayout != nil && key == d.lastKey {
		return d.lastLayout
	}
	scale := fontSize / kit.DefaultFontSize
	d.lastKey = key
	value, at := []rune(key.text), 0
	var spans []ui.Span
	for _, chip := range chips {
		if chip.start < at {
			continue
		}
		spans = append(spans, ui.Span{Text: string(value[at:chip.start])}, ui.Span{Text: string(value[chip.start:chip.end]), Style: st.Of(st.FontWeight(chip.weight), st.Padding(0, chipPadding))})
		at = chip.end
	}
	spans = append(spans, ui.Span{Text: string(value[at:])})
	d.lastLayout = ui.Current().ShapeRichText(spans, st.Of(kit.Drawn(composerFontSize), st.FixedLineHeight(composerLineHeight*scale)), width)
	return d.lastLayout
}

// pointer 单击引用时查看它的内容。
func (d *decorations) pointer(e ui.PointerEvent) {
	if e.Kind != ui.PointerMove && e.Kind != ui.PointerRelease {
		return
	}
	layout := d.layout()
	if layout == nil {
		return
	}
	lines := d.lines.Peek()
	x, y := e.X-lines.Origin.X, e.Y-lines.Origin.Y+lines.ScrollY
	hit := -1
	tokens := d.f.draft().live()
	for i, token := range tokens {
		for _, box := range layout.Selection(token.Start, token.End) {
			if x >= box.X && x <= box.X+box.W && y >= box.Y && y <= box.Y+box.H {
				hit = i
			}
		}
	}
	d.hover.Set(hit)
	start, end := d.input.TextSelection()
	if e.Kind == ui.PointerRelease && e.Button == 0 && hit >= 0 && start == end && !ui.Untrack(d.locked) {
		d.s.inspectReference(tokens[hit].URI, firstOf(tokens[hit].ProjectID, d.projectID))
	}
}

func (d *decorations) draw(p *ui.Painter, r ui.Rect, breathing bool) {
	composing := d.input.Composing()
	if composing != d.plain.Peek() {
		d.after(0, func() { d.plain.Set(d.input.Valid() && d.input.Composing()) })
	}
	start, end := d.input.TextSelection()
	if at := (caretAt{start, end}); at != d.at {
		d.at = at
		d.after(0, d.complete.follow)
	}
	if composing {
		d.shown = false
		return
	}
	tokens := d.f.draft().live()
	if len(tokens) == 0 && (!breathing || start != end) {
		d.shown, d.trails = false, nil
		return
	}
	layout := d.layout()
	if layout == nil {
		return
	}
	lines := d.lines.Peek()
	x, y := r.X+lines.Origin.X, r.Y+lines.Origin.Y-lines.ScrollY
	p.Clip(r, 0, func() {
		scale := kit.Scale()
		for _, token := range tokens {
			// 图标盖在 @ 的位置上，紧贴名称。
			right, top, height := layout.Caret(token.Start + 1)
			kit.PaintIcon(p, kit.ReferenceInfo(token.Kind).Icon, ui.Rect{X: x + right - 13, Y: y + top + (height-12)/2, W: 12, H: 12}, kit.Secondary)
		}
		if !breathing || start != end {
			d.shown, d.trails = false, nil
			return
		}
		cx, cy, height := layout.Caret(start)
		caret := composerFontSize * 1.2 * scale
		d.caret(p, x+cx, y+cy+(height-caret)/2, caret)
	})
}

// caret 画呼吸光标。同一行内移动会滑过去并留下拖尾，换行时直接到位。
func (d *decorations) caret(p *ui.Painter, x, y, height float32) {
	now := p.Now()
	if d.blinked.IsZero() || !d.shown {
		d.blinked = now
	}
	shown := d.current(now)
	if x != d.x || y != d.y {
		if snap := !d.shown || float32(math.Abs(float64(y-d.y))) >= 0.5; snap {
			d.fromX, d.moved, d.trails = x, time.Time{}, nil
		} else {
			distance := x - d.x
			d.fromX, d.moved = shown, now
			if math.Abs(float64(distance)) >= 2 && now.Sub(d.lastTrail) >= 32*time.Millisecond {
				d.lastTrail = now
				width := min(96, float32(math.Abs(float64(distance))))
				left := x
				if distance > 0 {
					left = x - width
				}
				d.trails = append(d.trails, trail{x: left, width: width, right: distance > 0, start: now})
			}
		}
		d.x, d.y = x, y
		d.blinked = now
	}
	d.shown = true
	kept := d.trails[:0]
	for _, t := range d.trails {
		progress := float32(now.Sub(t.start)) / float32(caretTrail)
		if progress >= 1 {
			continue
		}
		kept = append(kept, t)
		eased := caretEase(progress)
		width, angle, left := t.width*(1-eased), float32(90), t.x
		if t.right {
			left += t.width - width
		} else {
			angle = 270
		}
		p.FillGradient(ui.Rect{X: left, Y: y, W: width, H: height}, ui.LinearGradient{From: kit.Fade(kit.Text, 0), To: kit.Fade(kit.Text, 0.6*(1-eased)), Angle: angle}, 1)
	}
	d.trails = kept
	idle := now.Sub(d.blinked) >= caretIdleStop && len(d.trails) == 0 && now.Sub(d.moved) >= caretMove
	alpha := float32(1)
	if !idle {
		// 不透明度在 1 和 0.3 之间来回，每段都按 ease-in-out 变化。
		phase := float32(now.Sub(d.blinked)%caretBlink) / float32(caretBlink)
		alpha = 1 - 0.7*ui.EaseInOut(1-float32(math.Abs(float64(2*phase-1))))
	}
	box := ui.Rect{X: d.current(now), Y: y, W: 2.5, H: height}
	p.Shadow(box, 1, 0, 0, 4, 0, kit.Fade(kit.Text, 0.25*alpha))
	p.Fill(box, kit.Fade(kit.Text, alpha), 1)
	if len(d.trails) > 0 || now.Sub(d.moved) < caretMove {
		p.AnimationFrame()
	} else if !idle {
		p.AnimationFrameRate(10)
	}
}

func (d *decorations) current(now time.Time) float32 {
	progress := float32(now.Sub(d.moved)) / float32(caretMove)
	if d.moved.IsZero() || progress >= 1 {
		return d.x
	}
	return d.fromX + (d.x-d.fromX)*caretEase(progress)
}
