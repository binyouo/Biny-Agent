package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
)

const (
	captureUploadBytes = 20 << 20
	captureHistory     = 50
	// captureSettle 是重拍前等弹窗退场的时间，否则弹窗会留在画面里。
	captureSettle = 350 * time.Millisecond
)

// captureMarks 记录画面里可以自动遮盖的标题，以及「当前内容」对应的区域。
type captureMarks struct {
	next     int
	titles   map[int]ui.Element
	contents map[int]ui.Element
	webs     map[int]captureWeb
}

// captureWeb 是画面里的一个网页视图。窗口截图在它的位置是透明的，要另外拍下再合成。
type captureWeb struct {
	el   ui.Element
	page interface{ CapturePage() ([]byte, error) }
}

func addMark[T any](m *captureMarks, to *map[int]T, value T) {
	if *to == nil {
		*to = map[int]T{}
	}
	m.next++
	id := m.next
	(*to)[id] = value
	ui.OnCleanup(func() { delete(*to, id) })
}

// markTitle 登记一处会话标题，截图时可以模糊。
func (s *Store) markTitle(el ui.Element) { addMark(&s.capture.marks, &s.capture.marks.titles, el) }

// markContent 登记主内容区。
func (s *Store) markContent(el ui.Element) { addMark(&s.capture.marks, &s.capture.marks.contents, el) }

// markWeb 登记一个显示在主窗口里的网页视图。
func (s *Store) markWeb(el ui.Element, page interface{ CapturePage() ([]byte, error) }) {
	addMark(&s.capture.marks, &s.capture.marks.webs, captureWeb{el, page})
}

type captureOptions struct {
	Scope   string
	Privacy bool
	Rect    *struct{ X, Y, Width, Height float32 }
	// settings 表示拍设置窗口，而不是主窗口。
	settings bool
}

const blankWebNotice = "有网页内容没有拍到，那一块是空白的"

type captureShot struct {
	image *image.RGBA
	// private 是会话标题和邮箱的位置。
	private []image.Rectangle
	// blank 表示有网页没有拍到，画面里那一块是空的。
	blank bool
}

// captureEditor 是「截取窗口」：拍下当前窗口，裁剪、打码、换背景后复制或保存。
type captureEditor struct {
	s      *Store
	marks  captureMarks
	window *ui.Context
	// settings 表示正在编辑的是设置窗口的截图，重拍和换范围时仍拍它。
	settings bool

	open, busy, failed  *ui.Signal[bool]
	notice              *ui.Signal[string]
	scope, mode         *ui.Signal[string]
	shot                *captureShot
	history             *ui.Signal[[]captureEdit]
	index               *ui.Signal[int]
	hidePrivate, shadow *ui.Signal[bool]
	hasPrivate          *ui.Signal[bool]
	// checking 期间还不知道邮箱在哪里，不能复制或保存。
	checking   *ui.Signal[bool]
	padding    *ui.Signal[float64]
	tint       *ui.Signal[st.Color]
	background *ui.Signal[string]
	pictures   map[string]image.Image
	swatches   *ui.Signal[map[string]ui.ImageSource]

	// shown 是已经画好的预览，指针位置按它换算，不受正在重画的新参数影响。
	shown             *ui.Signal[*capturePreview]
	drawing, redraw   bool
	seq               int
	zoom              *ui.Signal[float32]
	pan               *ui.Signal[ui.Point]
	draft             *ui.Signal[ui.Rect]
	port              *ui.Signal[ui.Size]
	dragging          *ui.Signal[bool]
	pressed           ui.Point
	pressing, panning bool
	loadedBackgrounds bool
}

type capturePreview struct {
	bitmap  ui.ImageSource
	size    ui.Size
	crop    image.Rectangle
	padding int
}

func newCaptureEditor(s *Store) *captureEditor {
	return &captureEditor{s: s, open: ui.NewSignal(false), busy: ui.NewSignal(false), failed: ui.NewSignal(false), notice: ui.NewSignal(""),
		scope: ui.NewSignal("window"), mode: ui.NewSignal("pan"), history: ui.NewSignalFunc[[]captureEdit](nil, nil), index: ui.NewSignal(0),
		hidePrivate: ui.NewSignal(true), shadow: ui.NewSignal(true), hasPrivate: ui.NewSignal(false), checking: ui.NewSignal(false), padding: ui.NewSignal(64.0), tint: ui.NewSignal(st.RGB(228, 232, 239)),
		background: ui.NewSignal("sea"), pictures: map[string]image.Image{}, swatches: ui.NewSignalFunc[map[string]ui.ImageSource](nil, nil),
		shown: ui.NewSignal[*capturePreview](nil), zoom: ui.NewSignal(float32(1)), pan: ui.NewSignal(ui.Point{}), draft: ui.NewSignal(ui.Rect{}),
		port: ui.NewSignal(ui.Size{}), dragging: ui.NewSignal(false)}
}

// CaptureWindow 打开「截取窗口」，settings 为真时截取设置窗口。
func (s *Store) CaptureWindow(settings bool) {
	if !s.capture.open.Peek() {
		s.capture.settings = settings
		s.capture.take(0)
	}
}

// surface 量出这次要保留的范围和标题位置，单位是窗口里的点。
func (e *captureEditor) surface(options captureOptions, window ui.Size) (area ui.Rect, titles []ui.Rect, err error) {
	area = ui.Rect{W: window.Width, H: window.Height}
	if options.Scope == "content" {
		found := false
		for _, el := range e.marks.contents {
			if b := el.Bounds(); b.W > 0 && b.H > 0 {
				area, found = b, true
			}
		}
		if !found {
			return area, nil, errors.New("当前没有可以截取的内容")
		}
	}
	if options.Rect != nil {
		area = ui.Rect{X: options.Rect.X, Y: options.Rect.Y, W: options.Rect.Width, H: options.Rect.Height}
	}
	for _, el := range e.marks.titles {
		if b := el.Bounds(); b.W > 0 && b.H > 0 {
			titles = append(titles, b)
		}
	}
	return area, titles, nil
}

// grab 拍下窗口并换算成像素。解码和识别在后台进行，done 回到界面线程。
func (e *captureEditor) grab(options captureOptions, done func(*captureShot, error)) {
	if options.settings {
		window, area, ok := e.s.settings.Surface()
		if !ok || e.s.platform.CaptureSettings == nil {
			done(nil, errors.New("设置窗口已关闭"))
			return
		}
		if options.Scope != "content" {
			area = ui.Rect{W: window.Width, H: window.Height}
		}
		e.develop(e.s.platform.CaptureSettings, window, area, nil, nil, done)
		return
	}
	if e.window == nil || e.s.platform.CaptureWindow == nil {
		done(nil, errors.New("当前窗口不可用"))
		return
	}
	window := e.window.Size().Peek()
	area, titles, err := e.surface(options, window)
	if err != nil {
		done(nil, err)
		return
	}
	var webs []capturedWeb
	for _, web := range e.marks.webs {
		if b := web.el.Bounds(); b.W > 0 && b.H > 0 {
			webs = append(webs, capturedWeb{bounds: b, data: captureWebPage(web.page)})
		}
	}
	e.develop(e.s.platform.CaptureWindow, window, area, titles, webs, done)
}

// develop 拍照并裁出要保留的部分。
func (e *captureEditor) develop(take func(func([]byte, error)), window ui.Size, area ui.Rect, titles []ui.Rect, webs []capturedWeb, done func(*captureShot, error)) {
	take(func(data []byte, err error) {
		go func() {
			var shot *captureShot
			if err == nil {
				shot, err = cutCapture(data, window, area, titles, webs)
			}
			e.s.client.Post(func() { done(shot, err) })
		}()
	})
}

// hideEmails 在后台找出画面里的邮箱，加进要遮盖的区域。
func (e *captureEditor) hideEmails(shot *captureShot, done func(error)) {
	reader := e.s.platform.TextReader
	if reader == "" {
		done(nil)
		return
	}
	go func() {
		emails, err := findEmails(reader, shot.image)
		e.s.client.Post(func() {
			shot.private = append(shot.private, emails...)
			done(err)
		})
	}()
}

type capturedWeb struct {
	bounds ui.Rect
	data   <-chan []byte
}

// captureWebPage 在后台拍下网页。网页没有响应时不让整张截图一直等待，那一块留空。
func captureWebPage(page interface{ CapturePage() ([]byte, error) }) <-chan []byte {
	done := make(chan []byte, 2)
	go func() {
		data, _ := page.CapturePage()
		done <- data
	}()
	time.AfterFunc(3*time.Second, func() { done <- nil })
	return done
}

// 命令行截图总共只等 20 秒，识别要在这之前给出结果。
const readerTimeout = 12 * time.Second

// 识别可能把点和字母认错，所以只看 @ 两侧，宁可多遮。@ 后面要求有字母，避免遮住 react@18.2.0 这类版本号。
const emailPattern = `[^\s@]+@[^\s@]*[A-Za-z]{2}[^\s@]*`

// findEmails 用本机文字识别找出邮箱。图片只经管道传给随包程序，不写进临时文件。
func findEmails(reader string, img image.Image) ([]image.Rectangle, error) {
	var input bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&input, img); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), readerTimeout)
	defer cancel()
	command := exec.CommandContext(ctx, reader, "-", "--find", emailPattern)
	command.Stdin = &input
	out, err := command.Output()
	if err != nil {
		return nil, err
	}
	var found []image.Rectangle
	for line := range strings.Lines(string(out)) {
		var x, y, w, h int
		if _, err := fmt.Sscanf(line, "%d,%d,%d,%d", &x, &y, &w, &h); err != nil {
			return nil, err
		}
		// 识别出的边框紧贴文字，首尾还可能少算半个字母，左右多留一些。
		side, edge := max(3, h*4/5), max(3, h/6)
		found = append(found, image.Rect(x-side, y-edge, x+w+side, y+h+edge).Intersect(img.Bounds()))
	}
	return found, nil
}

func cutCapture(data []byte, window ui.Size, area ui.Rect, titles []ui.Rect, webs []capturedWeb) (*captureShot, error) {
	full, err := decodeCapture(data)
	if err != nil {
		return nil, err
	}
	sx, sy := float32(full.Rect.Dx())/max(1, window.Width), float32(full.Rect.Dy())/max(1, window.Height)
	pixels := func(r ui.Rect) image.Rectangle {
		floor := func(v float32) int { return int(math.Floor(float64(v))) }
		ceil := func(v float32) int { return int(math.Ceil(float64(v))) }
		return image.Rect(floor(r.X*sx), floor(r.Y*sy), ceil((r.X+r.W)*sx), ceil((r.Y+r.H)*sy)).Intersect(full.Rect)
	}
	keep := pixels(area)
	if keep.Empty() {
		return nil, errors.New("要截取的区域不在窗口里")
	}
	shot := &captureShot{image: image.NewRGBA(image.Rect(0, 0, keep.Dx(), keep.Dy()))}
	for _, web := range webs {
		if picture, err := decodeCapture(<-web.data); err == nil {
			underlayCapture(full, picture, pixels(web.bounds))
		} else if pixels(web.bounds).Overlaps(keep) {
			shot.blank = true
		}
	}
	for y := range keep.Dy() {
		copy(shot.image.Pix[y*shot.image.Stride:], full.Pix[full.PixOffset(keep.Min.X, keep.Min.Y+y):full.PixOffset(keep.Min.X, keep.Min.Y+y)+keep.Dx()*4])
	}
	for _, title := range titles {
		if r := pixels(title).Intersect(keep).Sub(keep.Min); !r.Empty() {
			shot.private = append(shot.private, r)
		}
	}
	return shot, nil
}

// SaveWindowCapture 供 Agent 的桌面命令使用：直接把截图写到指定的新文件，默认模糊标题和邮箱。
func (s *Store) SaveWindowCapture(body json.RawMessage, done func(any, error)) {
	input := struct {
		captureOptions
		OutputPath string
	}{captureOptions: captureOptions{Scope: "window", Privacy: true}}
	if err := json.Unmarshal(body, &input); err != nil || !filepath.IsAbs(input.OutputPath) {
		done(nil, errors.New("截图参数无效"))
		return
	}
	// 编辑界面里是还没打码的画面，不能拍进去。
	if s.capture.open.Peek() || s.capture.busy.Peek() {
		done(nil, errors.New("正在编辑窗口截图，关闭「截取窗口」后再试"))
		return
	}
	s.capture.grab(input.captureOptions, func(shot *captureShot, err error) {
		if err != nil {
			done(nil, err)
			return
		}
		save := func(regions []image.Rectangle) {
			go func() {
				for _, region := range regions {
					blurRegion(shot.image, region)
				}
				err := writeCapture(input.OutputPath, shot.image)
				s.client.Post(func() {
					if err != nil {
						done(nil, err)
						return
					}
					saved := map[string]any{"path": input.OutputPath, "width": shot.image.Rect.Dx(), "height": shot.image.Rect.Dy()}
					if shot.blank {
						saved["warning"] = blankWebNotice
					}
					done(saved, nil)
				})
			}()
		}
		if !input.Privacy {
			save(nil)
			return
		}
		s.capture.hideEmails(shot, func(err error) {
			if err != nil {
				done(nil, errors.New("没能检查画面里的邮箱，截图没有保存。请重试，或明确关闭隐私保护"))
				return
			}
			save(shot.private)
		})
	})
}

// writeCapture 只新建文件，不覆盖已有内容。
func writeCapture(path string, img image.Image) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	return errors.Join(png.Encode(file, img), file.Close())
}

// take 关掉弹窗、拍照，再打开编辑界面。wait 是等弹窗退场的时间。
func (e *captureEditor) take(wait time.Duration) {
	if e.busy.Peek() || e.window == nil {
		return
	}
	e.seq++
	seq := e.seq
	e.open.Set(false)
	e.busy.Set(true)
	e.notice.Set("")
	e.failed.Set(false)
	e.window.After(wait, func() {
		e.grab(captureOptions{Scope: e.scope.Peek(), settings: e.settings}, func(shot *captureShot, err error) {
			if seq != e.seq {
				return
			}
			e.busy.Set(false)
			e.shown.Set(nil)
			e.shot = shot
			e.open.Set(true)
			if err != nil {
				e.history.Set(nil)
				e.fail(err)
				return
			}
			if shot.blank {
				e.notice.Set(blankWebNotice)
			}
			e.hasPrivate.Set(len(shot.private) > 0)
			e.history.Set([]captureEdit{{crop: shot.image.Rect}})
			e.index.Set(0)
			e.mode.Set("pan")
			e.resetView()
			e.loadBackgrounds()
			e.draw()
			e.checking.Set(true)
			e.hideEmails(shot, func(err error) {
				if seq != e.seq {
					return
				}
				e.checking.Set(false)
				if err != nil {
					e.fail(errors.New("没能检查画面里的邮箱，分享前请自行打码"))
					return
				}
				e.hasPrivate.Set(len(shot.private) > 0)
				e.draw()
			})
		})
	})
}

func (e *captureEditor) fail(err error) {
	e.failed.Set(true)
	e.notice.Set(err.Error())
}

func (e *captureEditor) resetView() {
	e.zoom.Set(1)
	e.pan.Set(ui.Point{})
}

func (e *captureEditor) closed() {
	e.seq++
	e.busy.Set(false)
	e.checking.Set(false)
	e.shot = nil
	e.shown.Set(nil)
	e.history.Set(nil)
	e.stopDrag()
}

func (e *captureEditor) ready() bool { return !e.busy.Get() && len(e.history.Get()) > 0 }

func (e *captureEditor) push(edit captureEdit) {
	history := append(slices.Clone(e.history.Peek()[:e.index.Peek()+1]), edit)
	history = history[max(0, len(history)-captureHistory):]
	e.history.Set(history)
	e.index.Set(len(history) - 1)
	e.draw()
}

func (e *captureEditor) step(by int) {
	if !ui.Untrack(e.ready) {
		return
	}
	e.stopDrag()
	if next := e.index.Peek() + by; next >= 0 && next < len(e.history.Peek()) {
		e.index.Set(next)
		e.draw()
	}
}

func (e *captureEditor) layout() captureLayout {
	l := captureLayout{captureEdit: e.history.Peek()[e.index.Peek()], padding: int(e.padding.Peek()), shadow: e.shadow.Peek()}
	if e.hidePrivate.Peek() {
		l.blurs = e.shot.private
	}
	id := e.background.Peek()
	l.background = captureBackground{ID: id, Image: e.pictures[id]}
	if id == "color" {
		c := e.tint.Peek()
		l.background.Colors[0] = color.RGBA{c.R, c.G, c.B, 255}
	}
	for _, preset := range captureBackgrounds {
		if preset.ID == id && preset.File == "" {
			l.background = preset
		}
	}
	return l
}

// draw 在后台重画预览。连续调整时只画最后一次，不排队。
func (e *captureEditor) draw() {
	if e.shot == nil || len(e.history.Peek()) == 0 {
		return
	}
	if e.drawing {
		e.redraw = true
		return
	}
	e.drawing = true
	shot, l, seq := e.shot, e.layout(), e.seq
	go func() {
		out := composeCapture(shot.image, l)
		e.s.client.Post(func() {
			e.drawing = false
			if seq == e.seq && e.shot == shot {
				e.shown.Set(&capturePreview{bitmap: ui.NewBitmap(out), size: ui.Size{Width: float32(out.Rect.Dx()), Height: float32(out.Rect.Dy())}, crop: l.crop, padding: l.padding})
			}
			if e.redraw {
				e.redraw = false
				e.draw()
			}
		})
	}()
}

// loadBackgrounds 首次打开时读取内置背景图。读不到的不显示。
func (e *captureEditor) loadBackgrounds() {
	if e.loadedBackgrounds {
		return
	}
	e.loadedBackgrounds = true
	dir := e.s.platform.CaptureBackgrounds
	go func() {
		pictures, swatches := map[string]image.Image{}, map[string]ui.ImageSource{}
		for _, preset := range captureBackgrounds {
			if preset.File == "" || dir == "" {
				continue
			}
			data, err := os.ReadFile(filepath.Join(dir, preset.File))
			if err != nil {
				continue
			}
			picture, err := decodeCapture(data)
			small, smallErr := ui.DecodeBitmapScaled(data, 96)
			if err == nil && smallErr == nil {
				pictures[preset.ID], swatches[preset.ID] = picture, small
			}
		}
		e.s.client.Post(func() {
			for id, picture := range pictures {
				e.pictures[id] = picture
			}
			e.swatches.Set(swatches)
			if id := e.background.Peek(); id == "sea" && e.pictures[id] == nil {
				e.background.Set("mist")
			}
			e.draw()
		})
	}()
}

func (e *captureEditor) choose(id string) {
	e.background.Set(id)
	e.draw()
}

func (e *captureEditor) upload() {
	body, _ := json.Marshal(params{"title": "选择背景图片", "properties": []string{"openFile"}, "filters": []params{{"name": "图片", "extensions": []string{"png", "jpg", "jpeg", "webp"}}}})
	e.s.platform.Window("dialog.open", body, func(result any, err error) {
		if err != nil {
			e.fail(err)
			return
		}
		fields, _ := result.(map[string]any)
		paths, _ := fields["filePaths"].([]string)
		if len(paths) == 0 {
			return
		}
		go func() {
			picture, err := readCaptureBackground(paths[0])
			e.s.client.Post(func() {
				if err != nil {
					e.fail(err)
					return
				}
				e.notice.Set("")
				e.failed.Set(false)
				e.pictures["custom"] = picture
				e.choose("custom")
			})
		}()
	})
}

func readCaptureBackground(path string) (image.Image, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.Size() > captureUploadBytes {
		return nil, errors.New("请选择不超过 20 MB 的 PNG、JPEG 或 WebP 图片")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return decodeCapture(data)
}

// export 按当前参数重新合成，不使用可能过期的预览。
func (e *captureEditor) export(save bool) {
	if !ui.Untrack(e.ready) || e.checking.Peek() || e.shot == nil {
		return
	}
	e.stopDrag()
	e.busy.Set(true)
	e.notice.Set("")
	e.failed.Set(false)
	shot, l, seq := e.shot, e.layout(), e.seq
	finish := func(message string, err error) {
		if seq != e.seq {
			return
		}
		e.busy.Set(false)
		if err != nil {
			e.fail(err)
			return
		}
		e.notice.Set(message)
	}
	go func() {
		var out bytes.Buffer
		err := png.Encode(&out, composeCapture(shot.image, l))
		e.s.client.Post(func() {
			switch {
			case err != nil:
				finish("", err)
			case seq != e.seq:
			case !save:
				e.window.Clipboard().SetData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, out.Bytes()))))
				finish("已复制", nil)
			default:
				body, _ := json.Marshal(params{"title": "保存窗口截图", "defaultPath": "Biny-" + time.Now().Format("20060102-150405") + ".png", "filters": []params{{"name": "PNG 图片", "extensions": []string{"png"}}}})
				e.s.platform.Window("dialog.save", body, func(result any, err error) {
					fields, _ := result.(map[string]any)
					target, _ := fields["filePath"].(string)
					if err != nil || target == "" {
						finish("", err)
						return
					}
					finish("已保存", os.WriteFile(target, out.Bytes(), 0o600))
				})
			}
		})
	}()
}

// scale 是预览在画布里的显示比例，先适应窗口再乘缩放。
func (e *captureEditor) scale() float32 {
	shown, port := e.shown.Get(), e.port.Get()
	if shown == nil || port.Width <= 0 {
		return 1
	}
	return min(1, (port.Width-32)/shown.size.Width, (port.Height-32)/shown.size.Height) * e.zoom.Get()
}

// at 把画布里的位置换算成原图像素，限制在当前保留的区域内。
func (e *captureEditor) at(p ui.Point) image.Point {
	shown, port, pan, scale := e.shown.Peek(), e.port.Peek(), e.pan.Peek(), ui.Untrack(e.scale)
	x := (p.X-port.Width/2-pan.X)/scale + shown.size.Width/2 - float32(shown.padding)
	y := (p.Y-port.Height/2-pan.Y)/scale + shown.size.Height/2 - float32(shown.padding)
	return image.Pt(min(shown.crop.Max.X, max(shown.crop.Min.X, shown.crop.Min.X+int(x))), min(shown.crop.Max.Y, max(shown.crop.Min.Y, shown.crop.Min.Y+int(y))))
}

func (e *captureEditor) stopDrag() {
	e.pressing, e.panning = false, false
	e.dragging.Set(false)
	e.draft.Set(ui.Rect{})
}

func (e *captureEditor) pointer(ev ui.PointerEvent) {
	at := ui.Point{X: ev.X, Y: ev.Y}
	switch ev.Kind {
	case ui.PointerPress:
		if !ui.Untrack(e.ready) || e.shown.Peek() == nil || ev.Button == 1 {
			return
		}
		e.pressing, e.panning = true, e.mode.Peek() == "pan" || ev.Button == 2
		e.pressed = at
		if e.panning {
			pan := e.pan.Peek()
			e.pressed = ui.Point{X: at.X - pan.X, Y: at.Y - pan.Y}
			e.dragging.Set(true)
		}
	case ui.PointerMove:
		switch {
		case !e.pressing:
		case e.panning:
			e.pan.Set(ui.Point{X: at.X - e.pressed.X, Y: at.Y - e.pressed.Y})
		default:
			e.draft.Set(ui.Rect{X: min(at.X, e.pressed.X), Y: min(at.Y, e.pressed.Y), W: float32(math.Abs(float64(at.X - e.pressed.X))), H: float32(math.Abs(float64(at.Y - e.pressed.Y)))})
		}
	case ui.PointerRelease:
		selecting := e.pressing && !e.panning
		start := e.pressed
		e.stopDrag()
		if !selecting || e.shown.Peek() == nil {
			return
		}
		a, b := e.at(start), e.at(at)
		region := image.Rectangle{Min: a, Max: b}.Canon()
		// 点击时的轻微移动不算框选。
		if region.Dx() < 4 || region.Dy() < 4 || math.Hypot(float64(at.X-start.X), float64(at.Y-start.Y)) < 4 {
			return
		}
		edit := e.history.Peek()[e.index.Peek()]
		if e.mode.Peek() == "crop" {
			edit.crop = region
			e.resetView()
		} else {
			edit.redacts = append(slices.Clone(edit.redacts), region)
		}
		e.push(edit)
	case ui.PointerCancel:
		e.stopDrag()
	}
}

func (e *captureEditor) magnify(by float32) { e.zoom.Set(min(4, max(.25, e.zoom.Peek()*by))) }

// mount 在主窗口里登记编辑界面。
func (e *captureEditor) mount() {
	c := ui.Current()
	e.window = c
	ui.OnCleanup(func() {
		if e.window == c {
			e.window = nil
			e.open.Set(false)
			e.closed()
		}
	})
	ui.Watch(e.open.Get, func(open, was bool) {
		// 重拍也会关闭弹窗，那时 busy 已经置位，画面留到新的拍好再换。
		if was && !open && !e.busy.Peek() {
			e.closed()
		}
	})
	size := c.Size()
	kit.Dialog(e.open, 1000, "截取窗口", nil, func() {
		for _, bind := range []struct {
			mods ui.Modifiers
			key  ui.Key
			run  func()
		}{
			{ui.Cmd, ui.KeyZ, func() { e.step(-1) }}, {ui.Cmd | ui.Shift, ui.KeyZ, func() { e.step(1) }}, {ui.Cmd, ui.KeyY, func() { e.step(1) }},
			{ui.Cmd, ui.KeyC, func() { e.export(false) }}, {ui.Cmd, ui.KeyS, func() { e.export(true) }},
		} {
			ui.Shortcut(bind.mods, bind.key, bind.run)
		}
		kit.Header("截取窗口", func() { e.open.Set(false) })
		ui.Row().Style(st.Width(st.Fill), st.Height(func() float32 { return min(560, size.Get().Height-200) }), st.MinHeight(0)).Children(func() {
			ui.Column().Style(kit.Grow, st.MinWidth(0), st.Height(st.Fill), st.BorderWidth(0, 1, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
				e.toolbar()
				e.canvas()
			})
			e.sidebar()
		})
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(10, 16), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
			kit.Button("重拍", func() { e.take(captureSettle) }).Disabled(e.busy)
			ui.Text(func() string {
				if e.checking.Get() {
					return "正在检查画面里的邮箱…"
				}
				return e.notice.Get()
			}).Role(ui.RoleStatus).Style(kit.Grow, kit.Font(12), st.TextAlign(st.Center), st.TextColor(kit.Secondary), st.When(e.failed, st.TextColor(kit.Red)))
			blocked := func() bool { return !e.ready() || e.checking.Get() }
			kit.Button("保存…", func() { e.export(true) }).Disabled(blocked)
			kit.PrimaryButton("复制", func() { e.export(false) }).Disabled(blocked)
		})
	})
}

func (e *captureEditor) toolbar() {
	blocked := func() bool { return !e.ready() }
	tool := func(icon, label string, run func()) ui.Element {
		return kit.FilledIconButton(icon, 28, 15, label, run)
	}
	divider := func() {
		ui.Box().Style(st.Width(1), st.Height(16), st.NoShrink(true), st.Background(kit.Border))
	}
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(4), st.Padding(8, 12), st.Wrap(true)).Children(func() {
		settings.Segmented("截取范围", []kit.SelectOption{{Value: "window", Label: "整个窗口"}, {Value: "content", Label: "当前内容"}}, e.scope.Get, func(v string) {
			e.scope.Set(v)
			e.take(captureSettle)
		}, e.busy.Get)
		ui.Spacer()
		for _, m := range []struct{ id, icon, label string }{{"pan", "hand", "拖动"}, {"redact", "inspect", "打码"}, {"crop", "crop", "裁剪"}} {
			on := func() bool { return e.mode.Get() == m.id }
			tool(m.icon, m.label, func() { e.stopDrag(); e.mode.Set(m.id) }).Role(ui.RoleToggleButton).Checked(on).Disabled(blocked).
				Style(st.When(on, st.TextColor(kit.Text), st.Background(kit.Selected)))
		}
		divider()
		tool("undo", "撤销", func() { e.step(-1) }).Disabled(func() bool { return blocked() || e.index.Get() == 0 })
		tool("redo", "重做", func() { e.step(1) }).Disabled(func() bool { return blocked() || e.index.Get() >= len(e.history.Get())-1 })
		divider()
		tool("zoom-out", "缩小", func() { e.magnify(1 / 1.25) }).Disabled(func() bool { return blocked() || e.zoom.Get() <= .25 })
		ui.ButtonBase().Label("重置视图").Tooltip("重置视图").FocusRing(false).OnClick(e.resetView).Disabled(blocked).
			Style(st.MinWidth(44), st.Height(28), st.Align(st.Center), st.Justify(st.Center), st.Radius(6), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() {
			ui.Text(func() string { return fmt.Sprintf("%.0f%%", e.zoom.Get()*100) }).Style(kit.Font(12), kit.Tabular, st.TextColor(kit.Secondary))
		})
		tool("zoom-in", "放大", func() { e.magnify(1.25) }).Disabled(func() bool { return blocked() || e.zoom.Get() >= 4 })
	})
}

func (e *captureEditor) canvas() {
	box := ui.Box().Role(ui.RoleGroup).Label("截图预览").Style(kit.Grow, st.MinHeight(0), st.Width(st.Fill), st.Overflow(st.Clip), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.Code),
		st.When(func() bool { return e.mode.Get() == "pan" }, st.Cursor(st.CursorGrab)), st.When(func() bool { return e.mode.Get() != "pan" }, st.Cursor(st.CursorCrosshair)), st.When(e.dragging, st.Cursor(st.CursorGrabbing)))
	ui.Watch(box.Size().Get, func(size, _ ui.Size) { e.port.Set(size) })
	box.OnPointer(e.pointer).OnScroll(func(ev ui.ScrollEvent) bool {
		if !ui.Untrack(e.ready) || ev.DY == 0 {
			return false
		}
		e.magnify(float32(math.Exp(float64(-ev.DY) * .002)))
		return true
	}).OnPinch(func(pinch ui.Pinch) { e.magnify(pinch.Scale) }).Children(func() {
		ui.Show(func() bool { return e.shown.Get() != nil }, func() {
			ui.Image(func() ui.ImageSource {
				if shown := e.shown.Get(); shown != nil {
					return shown.bitmap
				}
				return nil
			}).Fit(ui.Contain).Style(st.NoShrink(true),
				st.Width(func() float32 { return e.extent().Width }), st.Height(func() float32 { return e.extent().Height }),
				st.X(func() float32 { return e.pan.Get().X }), st.Y(func() float32 { return e.pan.Get().Y }))
		}, func() {
			ui.Text(func() string {
				if len(e.history.Get()) > 0 || e.busy.Get() {
					return "正在准备截图…"
				}
				return "没有拍到画面"
			}).Style(st.TextColor(kit.Tertiary))
		})
		ui.Box().IgnoreInput(true).Hidden(func() bool { return e.draft.Get().W == 0 }).Style(st.Position(st.Absolute),
			st.Left(func() float32 { return e.draft.Get().X }), st.Top(func() float32 { return e.draft.Get().Y }),
			st.Width(func() float32 { return e.draft.Get().W }), st.Height(func() float32 { return e.draft.Get().H }),
			st.BorderWidth(1), st.BorderColor(kit.Accent), st.Background(kit.Fade(kit.Accent, .16)))
	})
	ui.Show(func() bool { return e.mode.Get() != "pan" }, func() {
		ui.Text(func() string {
			if e.mode.Get() == "crop" {
				return "拖拽框选要保留的区域"
			}
			return "拖拽框选要遮住的内容"
		}).Style(st.NoShrink(true), st.Width(st.Fill), st.TextAlign(st.Center), st.Padding(6), kit.Font(12), st.TextColor(kit.Tertiary))
	})
}

// extent 是预览图当前显示的大小。
func (e *captureEditor) extent() ui.Size {
	shown := e.shown.Get()
	if shown == nil {
		return ui.Size{}
	}
	scale := e.scale()
	return ui.Size{Width: shown.size.Width * scale, Height: shown.size.Height * scale}
}

func (e *captureEditor) sidebar() {
	heading := func(text string) {
		ui.Text(text).Style(kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Secondary))
	}
	ui.ScrollView().Style(st.Width(212), st.NoShrink(true), st.Height(st.Fill), st.Padding(14), st.Gap(12)).Disabled(e.busy).Children(func() {
		heading("背景")
		ui.Row().Role(ui.RoleGroup).Label("背景").Style(st.Width(st.Fill), st.Wrap(true), st.Gap(8)).Children(func() {
			swatch := func(id, label string, run func(), inside func()) ui.Element {
				on := func() bool { return e.background.Get() == id }
				return ui.ButtonBase().Role(ui.RoleToggleButton).Checked(on).Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(st.Size(30), st.Radius(8), st.Overflow(st.Clip), st.Align(st.Center), st.Justify(st.Center),
					st.BorderWidth(1), st.BorderColor(kit.Border), st.TextColor(kit.Secondary), st.When(on, st.BorderWidth(2), st.BorderColor(kit.Accent)), kit.FocusRing).Children(inside)
			}
			for _, preset := range captureBackgrounds {
				pick := func() { e.choose(preset.ID) }
				if preset.File == "" {
					a, b := preset.Colors[0], preset.Colors[1]
					swatch(preset.ID, preset.Label, pick, func() {}).Draw(func(p *ui.Painter, r ui.Rect) {
						p.FillGradient(r, ui.LinearGradient{From: st.RGB(a.R, a.G, a.B), To: st.RGB(b.R, b.G, b.B), Angle: 135}, 7)
					})
					continue
				}
				ui.Show(func() bool { return e.swatches.Get()[preset.ID] != nil }, func() {
					swatch(preset.ID, preset.Label, pick, func() {
						ui.Image(func() ui.ImageSource { return e.swatches.Get()[preset.ID] }).Fit(ui.Cover).Style(st.Size(30))
					})
				})
			}
			swatch("transparent", "透明背景", func() { e.choose("transparent") }, func() { kit.Icon("close", 14) })
			swatch("custom", "选择背景图片", e.upload, func() { kit.Icon("image", 14) })
		})
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween)).Children(func() {
			heading("自定义颜色")
			ui.ColorWell(e.tint).Label("自定义颜色").OnChange(func() { e.choose("color") })
		})
		ui.Row().Style(st.Width(st.Fill), st.Justify(st.SpaceBetween)).Children(func() {
			heading("边距")
			ui.Text(func() string { return fmt.Sprintf("%.0f px", e.padding.Get()) }).Style(kit.Font(12), kit.Tabular, st.TextColor(kit.Tertiary))
		})
		ui.Slider(e.padding, 0, 160).Step(8).Label("边距").Style(st.Width(st.Fill)).OnChange(func() {
			// 拖动时按 8 点一档取整。
			e.padding.Set(math.Round(e.padding.Peek()/8) * 8)
			e.resetView()
			e.draw()
		})
		option := func(label string, value *ui.Signal[bool]) {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween)).Children(func() {
				ui.Text(label)
				settings.Switch(label, value.Get, func(on bool) { value.Set(on); e.draw() }, e.busy.Get)
			})
		}
		option("阴影", e.shadow)
		hide, hint := "模糊会话标题和邮箱", "账号等其他内容不会自动遮住，很小的邮箱也可能漏掉。分享前请检查，需要时用「打码」框选。"
		if e.s.platform.TextReader == "" {
			hide, hint = "模糊会话标题", "邮箱、账号等其他内容不会自动遮住，请用「打码」框选。"
		}
		ui.Show(e.hasPrivate, func() { option(hide, e.hidePrivate) })
		ui.Text(hint).Style(kit.Font(11), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
	})
}
