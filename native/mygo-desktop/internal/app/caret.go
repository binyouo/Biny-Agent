package app

import (
	"fmt"
	"math"
	"slices"
	"time"
	"unicode/utf8"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	caretMove          = 120 * time.Millisecond
	caretTrail         = 180 * time.Millisecond
	caretTrailGap      = 32 * time.Millisecond
	caretBlink         = 1200 * time.Millisecond
	caretIdleStop      = 8 * time.Second
	caretFastTyping    = 120 * time.Millisecond
	caretWidth         = float32(2.5)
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

// caretMotion 是光标下一次移动的方式，与 Alma 一致。
type caretMotion int

const (
	caretSnap  caretMotion = iota // 连续打字、组字和重新排版：直接到位
	caretJump                     // 方向键和删除：直接到位，留下拖尾
	caretGlide                    // 点按和停顿后的输入：滑过去，留下拖尾
)

// caretState 是一次绘制时输入框的内容和光标，用来判断下一次怎么移动。
type caretState struct {
	text, composing string
	at              caretAt
	composeAt       int
	edge            ui.TextCaretPosition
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
	hover *ui.Signal[int]
	after func(time.Duration, func()) func()

	// composing 是输入法正在组的文字，composeAt 是其中的光标。它们还不在内容里，排版时插到光标处。
	composing string
	composeAt int
	// edge 是方向键停下的位置。自动换行处同一个序号有上一行末尾和下一行开头两个位置。
	edge    ui.TextCaretPosition
	pressed bool

	shown      bool
	last       caretState
	typed      time.Time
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
	return &decorations{composerView: v, f: f, input: input, hover: ui.NewSignal(-1)}
}

func (d *decorations) skills() []skillToken { return skillTokens(d.f.text.Get(), d.knownSkill) }

func (d *decorations) attach() {
	c, focused := ui.Current(), d.complete.focused
	d.lines, d.after = d.input.TrackLines(), c.After
	calm, active := func() bool { return c.Preferences().ReduceMotion }, c.WindowActive()
	// 与系统光标一样，窗口不在前台时不显示。
	visible := func() bool { return focused.Get() && active.Get() && !d.locked() }
	d.input.ObserveInput(func(e ui.InputEvent) {
		if e.Kind == ui.InputCompose {
			d.composing, d.composeAt = e.Text, e.Caret
		}
	})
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
	}).Style(st.CaretWidth(-1))
	d.input.DrawOver(func(p *ui.Painter, r ui.Rect) {
		ui.Untrack(func() bool { d.draw(p, r, visible(), calm()); return true })
	})
	ui.Effect(func() {
		d.f.text.Get()
		d.f.tokens.Get()
		d.lines.Get()
		d.s.tools.Get()
		d.hover.Get()
		kit.FontSize.Get()
		kit.FontFamily.Get()
		visible()
		calm()
		d.input.Repaint()
	})
	d.input.OnPointer(d.pointer)
	d.input.OnHover(func(in bool) {
		if !in {
			d.hover.Set(-1)
		}
	})
}

// composition 是输入框里正在组的文字和其中的光标位置。
func (d *decorations) composition() (string, int) {
	if !ui.Untrack(d.input.Composing) {
		return "", 0
	}
	return d.composing, max(0, min(d.composeAt, utf8.RuneCountInString(d.composing)))
}

// shaped 把内容里的位置换算成排版里的位置：光标之后的文字排在组字之后。
func (d *decorations) shaped(index int, starts bool) int {
	at, _ := d.input.TextSelection()
	if index > at || index == at && starts {
		text, _ := d.composition()
		index += utf8.RuneCountInString(text)
	}
	return index
}

func (d *decorations) layout(width float32) *ui.TextLayout {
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
		chips = append(chips, chip{d.shaped(token.Start, true), d.shaped(token.End, false), st.Regular})
	}
	for _, token := range ui.Untrack(d.skills) {
		chips = append(chips, chip{d.shaped(token.Start, true), d.shaped(token.End, false), skillWeight})
	}
	slices.SortFunc(chips, func(a, b chip) int { return a.start - b.start })
	value, at := []rune(d.f.text.Peek()), 0
	if composing, _ := d.composition(); composing != "" {
		start, _ := d.input.TextSelection()
		value = slices.Insert(value, min(start, len(value)), []rune(composing)...)
	}
	key := layoutKey{text: string(value), chips: fmt.Sprint(chips), width: width, fontSize: fontSize, fontFamily: kit.FontFamily.Peek()}
	if d.lastLayout != nil && key == d.lastKey {
		return d.lastLayout
	}
	scale := fontSize / kit.DefaultFontSize
	d.lastKey = key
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

// key 记下方向键停在换行处的哪一侧，在输入框处理按键之前调用。
func (d *decorations) key(k ui.TextKey) {
	direction := 0
	switch {
	case k.Mods != 0:
	case k.Key == ui.KeyLeft:
		direction = -1
	case k.Key == ui.KeyRight:
		direction = 1
	}
	start, end := d.input.TextSelection()
	layout := d.layout(d.input.Bounds().W)
	if direction == 0 || start != end || layout == nil {
		d.edge = ui.TextCaretPosition{}
		return
	}
	if d.edge.Index != start {
		d.edge = ui.TextCaretPosition{Index: start}
	}
	d.edge = layout.MoveCaret(d.edge, direction)
}

// pointer 单击引用时查看它的内容。
func (d *decorations) pointer(e ui.PointerEvent) {
	switch e.Kind {
	case ui.PointerPress:
		d.pressed, d.edge = true, ui.TextCaretPosition{}
		return
	case ui.PointerMove, ui.PointerRelease:
	default:
		return
	}
	layout := d.layout(d.input.Bounds().W)
	if layout == nil {
		return
	}
	lines := d.lines.Peek()
	x, y := e.X-lines.Origin.X, e.Y-lines.Origin.Y+lines.ScrollY
	hit := -1
	tokens := d.f.draft().live()
	for i, token := range tokens {
		for _, box := range layout.Selection(d.shaped(token.Start, true), d.shaped(token.End, false)) {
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

func (d *decorations) draw(p *ui.Painter, r ui.Rect, visible, calm bool) {
	start, end := d.input.TextSelection()
	composing, composeAt := d.composition()
	last, text := d.last, d.f.text.Peek()
	if d.edge.Index != start || text != last.text {
		d.edge = ui.TextCaretPosition{Index: start}
	}
	now := caretState{text: text, composing: composing, at: caretAt{start, end}, composeAt: composeAt, edge: d.edge}
	d.last = now
	if now.at != last.at {
		d.after(0, d.complete.follow)
	}
	motion := d.motion(last, now, p.Now())
	visible = visible && (start == end || composing != "")
	tokens := d.f.draft().live()
	if len(tokens) == 0 && !visible {
		d.shown, d.trails = false, nil
		return
	}
	layout := d.layout(r.W)
	if layout == nil {
		return
	}
	at := d.edge
	if composing != "" {
		at = ui.TextCaretPosition{Index: start + composeAt}
	}
	cx, cy, height := layout.CaretAt(at)
	lines := d.lines.Peek()
	// 滚动位置要等这一帧画完才更新。光标刚动过时按输入框的规则先算出来，否则换行那一帧会画到框外。
	scroll, view := lines.ScrollY, r.H-lines.Origin.Y
	if now != last {
		scroll = max(min(scroll, cy), cy+height-view)
	}
	scroll = max(0, min(scroll, layout.Height-view))
	x, y := r.X+lines.Origin.X, r.Y+lines.Origin.Y-scroll
	p.Clip(r, 0, func() {
		for _, token := range tokens {
			// 图标盖在 @ 的位置上，紧贴名称。
			right, top, height := layout.Caret(d.shaped(token.Start+1, false))
			kit.PaintIcon(p, kit.ReferenceInfo(token.Kind).Icon, ui.Rect{X: x + right - 13, Y: y + top + (height-12)/2, W: 12, H: 12}, kit.Secondary)
		}
		if !visible {
			d.shown, d.trails = false, nil
			return
		}
		if now != last {
			d.blinked = p.Now()
		}
		if calm {
			motion = caretSnap
		}
		caret := composerFontSize * 1.2 * kit.Scale()
		// 写满一行时光标仍留在框内。
		d.caret(p, min(x+cx, r.X+r.W-caretWidth), y+cy+(height-caret)/2, caret, motion, calm)
	})
}

// motion 按内容和光标的变化决定怎么移动。
func (d *decorations) motion(last, now caretState, at time.Time) caretMotion {
	pressed := d.pressed
	d.pressed = false
	if now.text != last.text {
		since := at.Sub(d.typed)
		d.typed = at
		change := utf8.RuneCountInString(now.text) - utf8.RuneCountInString(last.text)
		switch {
		case since < caretFastTyping && change != 0 && change >= -2 && change <= 2:
			return caretSnap
		case change < 0:
			return caretJump
		}
		return caretGlide
	}
	switch {
	case now.at == last.at:
		// 换行处的方向键只换一侧，序号不变，位置必然换行，直接到位即可。
		return caretSnap
	case pressed:
		return caretGlide
	}
	return caretJump
}

// caret 画呼吸光标。只有同一行内的移动才会滑动或留下拖尾，换行时直接到位。
func (d *decorations) caret(p *ui.Painter, x, y, height float32, motion caretMotion, calm bool) {
	now := p.Now()
	if d.blinked.IsZero() || !d.shown {
		d.blinked = now
	}
	if x != d.x || y != d.y || !d.shown {
		from, distance := d.current(now), x-d.x
		sameLine := d.shown && float32(math.Abs(float64(y-d.y))) < 0.5
		d.moved = time.Time{}
		if !sameLine {
			d.trails = nil
		} else if motion != caretSnap {
			if motion == caretGlide {
				d.fromX, d.moved = from, now
			}
			if math.Abs(float64(distance)) >= 2 && now.Sub(d.lastTrail) >= caretTrailGap {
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
	alpha := float32(1)
	if since := now.Sub(d.blinked); !calm && since < caretIdleStop {
		alpha = blink(p, since)
	}
	box := ui.Rect{X: d.current(now), Y: y, W: caretWidth, H: height}
	p.Shadow(box, 1, 0, 0, 4, 0, kit.Fade(kit.Text, 0.25*alpha))
	p.Fill(box, kit.Fade(kit.Text, alpha), 1)
	if len(d.trails) > 0 || now.Sub(d.moved) < caretMove {
		p.AnimationFrame()
	}
}

// blink 是光标的不透明度：停在 1，淡到 0.3 并停住，再淡回来。停住时只约定下一次变化，不持续重绘。
func blink(p *ui.Painter, since time.Duration) float32 {
	cycle := since % caretBlink
	phase := float32(cycle) / float32(caretBlink)
	hold := func(until time.Duration) { p.RepaintAfter(min(until-cycle, caretIdleStop-since)) }
	switch {
	case phase < 0.4:
		hold(caretBlink * 4 / 10)
		return 1
	case phase < 0.5:
		p.AnimationFrameRate(30)
		return 1 - 0.7*ui.EaseInOut((phase-0.4)/0.1)
	case phase < 0.9:
		hold(caretBlink * 9 / 10)
		return 0.3
	}
	p.AnimationFrameRate(30)
	return 0.3 + 0.7*ui.EaseInOut((phase-0.9)/0.1)
}

func (d *decorations) current(now time.Time) float32 {
	progress := float32(now.Sub(d.moved)) / float32(caretMove)
	if d.moved.IsZero() || progress >= 1 {
		return d.x
	}
	return d.fromX + (d.x-d.fromX)*caretEase(progress)
}
