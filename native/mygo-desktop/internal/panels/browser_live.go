package panels

import (
	"bytes"
	"cmp"
	"encoding/json"
	"image"
	"image/draw"
	"image/jpeg"
	"time"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 共享标签的网页在辅助进程里运行。面板按需取画面，把鼠标、键盘和输入法转回去，
// 消息格式见 src/desktop/bridge/browserLive.ts。
type liveBox struct {
	X      float32 `json:"x"`
	Y      float32 `json:"y"`
	Width  float32 `json:"width"`
	Height float32 `json:"height"`
}

type liveChoices struct {
	liveBox
	Selected int
	Items    []struct {
		Label, Group string
		Disabled     bool
	}
}

// liveDialog 是网页自己的弹窗。Agree 不为空时是替网页提出的请求，例如使用摄像头。
type liveDialog struct {
	Confirm                bool
	Message, Refuse, Agree string
}

type liveUpdate struct {
	Frame *struct {
		Image         []byte
		Width, Height float32
	}
	Cursor  string
	Caret   *liveBox
	Choices *liveChoices
	// Dialog 消失时是 null，与没有变化不同。
	Dialog optional[liveDialog]
}

type optional[T any] struct {
	set   bool
	value *T
}

func (o *optional[T]) UnmarshalJSON(data []byte) error {
	o.set = true
	return json.Unmarshal(data, &o.value)
}

type liveInput map[string]any

// cover 铺在网页画面上。
var cover = st.Of(st.Position(st.Absolute), st.Insets(0))

var liveCursors = map[string]st.CursorShape{
	"pointer": st.CursorDefault, "hand": st.CursorPointer, "text": st.CursorText, "crosshair": st.CursorCrosshair, "wait": st.CursorWait, "help": st.CursorHelp,
	"move": st.CursorMove, "progress": st.CursorProgress, "none": st.CursorNone, "grab": st.CursorGrab, "grabbing": st.CursorGrabbing, "cell": st.CursorCell,
	"copy": st.CursorCopy, "alias": st.CursorAlias,
}

// liveKeys 是不产生文字的按键，名称与网页的 KeyboardEvent.key 相同。
var liveKeys = map[ui.Key]string{
	ui.KeyEnter: "Enter", ui.KeyEscape: "Escape", ui.KeyBackspace: "Backspace", ui.KeyTab: "Tab", ui.KeyDelete: "Delete", ui.KeyHome: "Home", ui.KeyEnd: "End",
	ui.KeyPageUp: "PageUp", ui.KeyPageDown: "PageDown", ui.KeyLeft: "ArrowLeft", ui.KeyRight: "ArrowRight", ui.KeyUp: "ArrowUp", ui.KeyDown: "ArrowDown", ui.KeyInsert: "Insert",
	ui.KeyF1: "F1", ui.KeyF2: "F2", ui.KeyF3: "F3", ui.KeyF4: "F4", ui.KeyF5: "F5", ui.KeyF6: "F6", ui.KeyF7: "F7", ui.KeyF8: "F8", ui.KeyF9: "F9", ui.KeyF10: "F10", ui.KeyF11: "F11", ui.KeyF12: "F12",
}

// liveCharacters 是组合键里的空格和标点。单独按下时由输入法给出文字。
var liveCharacters = map[ui.Key]string{
	ui.KeySpace: " ", ui.KeyMinus: "-", ui.KeyEqual: "=", ui.KeyComma: ",", ui.KeyPeriod: ".", ui.KeySlash: "/", ui.KeySemicolon: ";", ui.KeyQuote: "'",
	ui.KeyBracketLeft: "[", ui.KeyBracketRight: "]", ui.KeyBackslash: "\\", ui.KeyBackquote: "`",
}

// chordKey 是组合键里会打出文字的键对应的 KeyboardEvent.key。
func chordKey(key ui.Key, shift bool) string {
	switch {
	case key >= ui.KeyA && key <= ui.KeyZ:
		if shift && !kit.Mac {
			return string(rune('A' + int(key-ui.KeyA)))
		}
		return string(rune('a' + int(key-ui.KeyA)))
	case key >= ui.Key0 && key <= ui.Key9:
		return string(rune('0' + int(key-ui.Key0)))
	}
	return liveCharacters[key]
}

func liveModifiers(mods ui.Modifiers) int {
	bits := 0
	for i, mod := range []ui.Modifiers{ui.Alt, ui.Ctrl, ui.Super, ui.Shift} {
		if mods&mod != 0 {
			bits |= 1 << i
		}
	}
	return bits
}

// livePage 是面板里正在显示的一个共享标签。
type livePage struct {
	panels      *Panels
	project, id string
	area        ui.Element
	zoom        func() float32
	after       func(time.Duration, func()) (cancel func())
	closed      bool

	bitmap        *ui.Bitmap
	width, height float32
	shown         *ui.Signal[bool]
	failure       *ui.Signal[string]
	choices       *ui.Signal[*liveChoices]
	choosing      *ui.Signal[bool]
	dialog        *ui.Signal[*liveDialog]
	cursor        st.CursorShape
	caret         liveBox

	placed  liveBox
	queue   []liveInput
	sending bool

	composing string
	typing    int
	typed     bool
	held      map[ui.Key]string
	pressed   int
}

// place 告诉辅助进程网页区域在屏幕上的位置，画面大小、清晰度和系统选择器都以它为准。
func (l *livePage) place() {
	if l.closed {
		return
	}
	bounds, zoom := l.area.Bounds(), l.zoom()
	next := liveBox{X: bounds.X * zoom, Y: bounds.Y * zoom, Width: round(bounds.W * zoom), Height: round(bounds.H * zoom)}
	if next.Width < 1 || next.Height < 1 {
		return
	}
	if l.panels.WindowOrigin != nil {
		x, y := l.panels.WindowOrigin()
		next.X, next.Y = next.X+x, next.Y+y
	}
	if next == l.placed {
		return
	}
	first := l.placed == liveBox{}
	l.placed = next
	l.panels.shell.Client.Run(func(err error) {
		if !l.closed && first {
			l.placed = liveBox{}
			l.failure.Set(err.Error())
		}
	}, "browserLiveShow", l.project, l.id, next)
	if first {
		l.failure.Set("")
		l.next()
	}
}

// next 取下一份变化，处理完才取再下一份，网页画面再快也不会积压。
func (l *livePage) next() {
	client := l.panels.shell.Client
	client.Invoke(func(update *liveUpdate, err error) {
		switch {
		case l.closed:
		case err != nil:
			l.failure.Set(err.Error())
		case update == nil:
			// 浮窗接管或网页进程重启时画面会中断。仍要显示就重新连接。
			l.after(500*time.Millisecond, func() {
				if !l.closed && l.failure.Peek() == "" {
					l.placed = liveBox{}
					l.place()
				}
			})
		case update.Frame == nil:
			l.apply(update)
			l.next()
		default:
			go func() {
				picture, err := jpeg.Decode(bytes.NewReader(update.Frame.Image))
				client.Post(func() {
					if l.closed {
						return
					}
					if err == nil {
						l.show(picture, update.Frame.Width, update.Frame.Height)
					}
					l.apply(update)
					l.next()
				})
			}()
		}
	}, "browserLiveNext", l.project, l.id)
}

func (l *livePage) show(picture image.Image, width, height float32) {
	l.width, l.height = width, height
	size := picture.Bounds()
	if yuv, ok := picture.(*image.YCbCr); ok && yuv.SubsampleRatio == image.YCbCrSubsampleRatio420 {
		l.bitmap.UpdateYUV(&ui.YUVImage{Format: ui.I420, Width: size.Dx(), Height: size.Dy(), Planes: [3][]byte{yuv.Y, yuv.Cb, yuv.Cr},
			Strides: [3]int{yuv.YStride, yuv.CStride, yuv.CStride}, Matrix: ui.BT601, FullRange: true})
	} else {
		rgba := image.NewRGBA(image.Rect(0, 0, size.Dx(), size.Dy()))
		draw.Draw(rgba, rgba.Rect, picture, size.Min, draw.Src)
		l.bitmap.Update(rgba)
	}
	l.shown.Set(true)
	l.area.Repaint()
}

func (l *livePage) apply(update *liveUpdate) {
	if shape, ok := liveCursors[update.Cursor]; ok {
		l.cursor = shape
	} else if update.Cursor != "" {
		l.cursor = st.CursorDefault
	}
	if update.Caret != nil {
		l.caret = *update.Caret
	}
	if update.Choices != nil && len(update.Choices.Items) > 0 {
		l.choices.Set(update.Choices)
		l.choosing.Set(true)
	}
	if update.Dialog.set {
		l.dialog.Set(update.Dialog.value)
	}
}

// send 按顺序转发操作。上一批返回前积下的连续移动和滚动合并成一次。
func (l *livePage) send(event liveInput) {
	if l.closed {
		return
	}
	if n := len(l.queue); n > 0 {
		last := l.queue[n-1]
		same := last["type"] == event["type"] && last["modifiers"] == event["modifiers"]
		switch {
		case same && event["type"] == "move" && last["pressed"] == event["pressed"]:
			l.queue[n-1] = event
			return
		case same && event["type"] == "wheel":
			event["deltaX"] = event["deltaX"].(float32) + last["deltaX"].(float32)
			event["deltaY"] = event["deltaY"].(float32) + last["deltaY"].(float32)
			l.queue[n-1] = event
			return
		}
	}
	l.queue = append(l.queue, event)
	l.flush()
}

func (l *livePage) flush() {
	if l.sending || len(l.queue) == 0 || l.closed {
		return
	}
	batch := l.queue[:min(len(l.queue), 200)]
	l.queue = l.queue[len(batch):]
	l.sending = true
	l.panels.shell.Client.Invoke(func(_ any, _ error) {
		l.sending = false
		l.flush()
	}, "browserLiveInput", l.project, l.id, batch)
}

func (l *livePage) at(kind string, x, y float32, mods ui.Modifiers) liveInput {
	zoom := l.zoom()
	return liveInput{"type": kind, "x": x * zoom, "y": y * zoom, "modifiers": liveModifiers(mods)}
}

func (l *livePage) pointer(e ui.PointerEvent) {
	buttons := []string{"left", "right", "middle"}
	if e.Button < 0 || e.Button >= len(buttons) {
		return
	}
	event := l.at("move", e.X, e.Y, e.Mods)
	switch e.Kind {
	case ui.PointerMove:
		event["pressed"] = e.Button == 0
	case ui.PointerPress:
		// 窗口可能已经被拖到别处，系统选择器要出现在网页旁边。
		l.place()
		l.pressed = min(3, max(1, e.Clicks))
		event["type"], event["button"], event["clicks"] = "press", buttons[e.Button], l.pressed
	case ui.PointerRelease, ui.PointerCancel:
		event["type"], event["button"], event["clicks"] = "release", buttons[e.Button], max(1, l.pressed)
	}
	l.send(event)
}

// key 转发应用自己不用的按键。会打出文字的键等输入法给出结果再发，网页收到的才是真正打出的字。
func (l *livePage) key(e ui.KeyEvent) bool {
	if l.composing != "" || e.Key == ui.KeyUnknown || kit.Bound(e.Mods, e.Key) {
		return false
	}
	name, mods := liveKeys[e.Key], liveModifiers(e.Mods)
	// Windows 把 AltGr 报告成 Ctrl+Alt，它是用来打字的。
	if name == "" && e.Mods&(ui.Cmd|ui.Ctrl) != 0 && (kit.Mac || e.Mods&ui.Alt == 0) {
		name = chordKey(e.Key, e.Mods&ui.Shift != 0)
	}
	if name == "" {
		l.typing, l.typed = mods, true
		return false
	}
	if l.held == nil {
		l.held = map[ui.Key]string{}
	}
	l.held[e.Key] = name
	l.send(liveInput{"type": "keyDown", "key": name, "modifiers": mods, "repeat": e.Repeat})
	return true
}

func (l *livePage) KeyReleased(e ui.KeyEvent) bool {
	name, ok := l.held[e.Key]
	if ok {
		delete(l.held, e.Key)
		l.send(liveInput{"type": "keyUp", "key": name, "modifiers": liveModifiers(e.Mods)})
	}
	return ok
}

func (l *livePage) InsertText(text string, _ bool, _, _ int) {
	typed := l.typed && l.composing == "" && utf8.RuneCountInString(text) == 1
	l.typed, l.composing = false, ""
	if !typed {
		l.send(liveInput{"type": "text", "text": text})
		return
	}
	// ⌥ 或 AltGr 参与了打字，网页只该看到打出的字符。
	mods := l.typing & liveModifiers(ui.Shift)
	l.send(liveInput{"type": "keyDown", "key": text, "text": text, "modifiers": mods})
	l.send(liveInput{"type": "keyUp", "key": text, "modifiers": mods})
}

func (l *livePage) Compose(text string, caret int, _ bool, _, _ int) {
	l.typed, l.composing = false, text
	l.send(liveInput{"type": "compose", "text": text, "caret": min(caret, utf8.RuneCountInString(text))})
}

func (l *livePage) EndComposition() {
	if l.composing != "" {
		l.Compose("", 0, false, 0, 0)
	}
}

func (l *livePage) TextInputState() ui.TextInputState {
	bounds, zoom := l.area.Bounds(), l.zoom()
	caret := utf8.RuneCountInString(l.composing)
	return ui.TextInputState{Caret: ui.Rect{X: bounds.X + l.caret.X/zoom, Y: bounds.Y + l.caret.Y/zoom, W: 1, H: max(16, l.caret.Height/zoom)}, Text: l.composing, Start: caret, End: caret}
}

func (l *livePage) PointerCursor(_, _ float32) st.CursorShape { return l.cursor }

// Command 接「编辑」菜单，⌘C、⌘V 等由系统菜单先收到。
func (l *livePage) Command(name string, run bool) bool {
	switch name {
	case "copy", "cut", "paste", "pasteAndMatchStyle", "delete", "selectAll", "undo", "redo":
		if run {
			l.send(liveInput{"type": "command", "command": name})
		}
		return true
	}
	return false
}

func (l *livePage) close() {
	l.closed = true
	if l.placed != (liveBox{}) {
		l.panels.shell.Client.Run(nil, "browserLiveShow", l.project, l.id, desk.Null)
	}
}

func (l *livePage) choose(index int) {
	l.choosing.Set(false)
	l.choices.Set(nil)
	l.send(liveInput{"type": "choose", "index": index})
}

// liveView 显示一个共享标签的网页。面板收起或换标签后停止取画面。
func (p *Panels) liveView(project, id, title string) {
	c := ui.Current()
	l := &livePage{panels: p, project: project, id: id, zoom: func() float32 { return ui.Untrack(c.Zoom) }, after: c.After, cursor: st.CursorDefault,
		bitmap: ui.NewBitmap(image.NewRGBA(image.Rect(0, 0, 1, 1))), shown: ui.NewSignal(false), failure: ui.NewSignal(""),
		choices: ui.NewSignal[*liveChoices](nil), choosing: ui.NewSignal(false), dialog: ui.NewSignal[*liveDialog](nil)}
	ui.OnCleanup(l.close)
	ui.Box().Style(rest, st.Overflow(st.Clip), st.Background(st.RGB(255, 255, 255))).Children(func() {
		l.area = ui.Box().Label("网页 "+title).FocusRing(false).Style(st.Width(st.Fill), st.Height(st.Fill))
		l.area.TextClient(l).OnKey(l.key).OnPointer(l.pointer)
		l.area.OnPointerMove(func(x, y float32) {
			event := l.at("move", x, y, c.Modifiers())
			event["pressed"] = false
			l.send(event)
		})
		l.area.OnHover(func(in bool) {
			if !in {
				l.send(liveInput{"type": "move", "x": -1, "y": -1, "modifiers": 0, "pressed": false})
			}
		})
		l.area.OnScroll(func(e ui.ScrollEvent) bool {
			event := l.at("wheel", e.X, e.Y, e.Mods)
			event["deltaX"], event["deltaY"] = e.DX*l.zoom(), e.DY*l.zoom()
			l.send(event)
			return true
		})
		l.area.Draw(func(painter *ui.Painter, box ui.Rect) {
			if l.width > 0 {
				painter.Image(l.bitmap, ui.Rect{X: box.X, Y: box.Y, W: l.width / l.zoom(), H: l.height / l.zoom()}, ui.FillBox)
			}
		})
		size := l.area.Size()
		type placement struct {
			size        ui.Size
			scale, zoom float32
		}
		ui.Watch(func() placement { return placement{size.Get(), c.Scale().Get(), c.Zoom()} }, func(_, _ placement) { c.After(0, l.place) })
		l.choiceMenu()
		ui.Dynamic(func() {
			switch message := l.failure.Get(); {
			case message != "":
				ui.Column().Style(cover, st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.Padding(18), st.Background(kit.Surface)).Children(func() {
					ui.Text("网页画面中断："+message).Role(ui.RoleAlert).Selectable().Style(text12, st.TextColor(kit.Red), st.TextAlign(st.Center))
					textButton("refresh", "重新连接", 30, func() { l.placed = liveBox{}; l.place() })
				})
			case !l.shown.Get():
				ui.Box().Style(cover, st.Align(st.Center), st.Justify(st.Center), st.Background(kit.Surface)).Children(func() { ui.Spinner().Style(st.Size(18)) })
			}
		})
		ui.DynamicOn(l.dialog.Get, func(dialog *liveDialog) {
			if dialog != nil {
				l.dialogCard(*dialog)
			}
		})
	})
}

// choiceMenu 在网页下拉框的位置显示同样的选项。
func (l *livePage) choiceMenu() {
	ui.DynamicOn(l.choices.Get, func(choices *liveChoices) {
		if choices == nil {
			return
		}
		zoom := l.zoom()
		anchor := ui.Box().IgnoreInput(true).Style(st.Position(st.Absolute), st.Left(choices.X/zoom), st.Top(choices.Y/zoom), st.Width(choices.Width/zoom), st.Height(choices.Height/zoom))
		picked := false
		ui.Watch(l.choosing.Get, func(open, before bool) {
			if before && !open && !picked {
				l.choose(-1)
			}
		})
		kit.DropMenu(anchor, l.choosing, kit.MenuOption{Label: "网页选项", Width: max(140, min(420, choices.Width/zoom))}, func(m *kit.Menu) {
			group := ""
			for i, item := range choices.Items {
				if item.Group != group {
					group = item.Group
					if group != "" {
						m.Heading(group)
					}
				}
				m.Choice(item.Label, i == choices.Selected, func() { picked = true; l.choose(i) }).Disabled(item.Disabled)
			}
		})
	})
}

func (l *livePage) dialogCard(dialog liveDialog) {
	answer := func(accept bool) {
		l.dialog.Set(nil)
		l.send(liveInput{"type": "dialog", "accept": accept})
		l.area.Focus()
	}
	ui.Box().Style(cover, st.Align(st.Center), st.Justify(st.Center), st.Padding(18), st.Background(kit.DialogOverlay)).Children(func() {
		ui.Column().Role(ui.RoleDialog).Label("网页提示").Style(st.MaxWidth(360), st.Width(st.Fill), st.Gap(14), st.Padding(16), st.Radius(12), st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.Border), st.TextColor(kit.Text)).Children(func() {
			ui.Text(dialog.Message).Selectable().PreserveSpaces().Style(text13, st.LineHeight(1.5), st.MaxHeight(240), st.Overflow(st.Scroll))
			kit.Actions(func() {
				option := func(label string, accept, focused bool) {
					button := boxButton("", label, 12, st.Edges{Top: 5, Right: 12, Bottom: 5, Left: 12}, func() { answer(accept) })
					if focused {
						button.AutoFocus()
					}
				}
				// 请求可能在用户打字时弹出，不能被一次回车同意。
				request := dialog.Agree != ""
				if dialog.Confirm {
					option(cmp.Or(dialog.Refuse, "取消"), false, request)
				}
				option(cmp.Or(dialog.Agree, "确定"), true, !request)
			})
		}).OnShortcut(0, ui.KeyEscape, func() { answer(false) })
	})
}
