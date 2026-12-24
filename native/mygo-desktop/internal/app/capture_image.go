package app

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	_ "image/png"
	"math"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	captureMaxPixels = 32_000_000
	captureRadius    = 12
)

// captureBackground 是截图外围的底：图片、渐变或纯色，全部为空时透明。
type captureBackground struct {
	ID, Label string
	File      string
	Colors    [2]color.RGBA
	Image     image.Image
}

func (b captureBackground) transparent() bool { return b.Image == nil && b.Colors[0].A == 0 }

// captureBackgrounds 是内置背景，图片从应用自带的资源目录读取。
var captureBackgrounds = []captureBackground{
	{ID: "sea", Label: "海岸", File: "sea.jpg"}, {ID: "canyon", Label: "峡谷", File: "canyon.jpg"}, {ID: "highland", Label: "山野", File: "highland.jpg"},
	{ID: "forest", Label: "薄雾", File: "mist.jpg"}, {ID: "ocean", Label: "地球", File: "ocean.jpg"},
	{ID: "mist", Label: "银灰", Colors: [2]color.RGBA{{0xee, 0xf0, 0xf3, 255}, {0xcb, 0xd4, 0xe1, 255}}},
	{ID: "azure", Label: "蔚蓝", Colors: [2]color.RGBA{{0x63, 0x8a, 0xe1, 255}, {0x12, 0x3a, 0xa4, 255}}},
	{ID: "indigo", Label: "靛青", Colors: [2]color.RGBA{{0x79, 0x62, 0xbf, 255}, {0x24, 0x19, 0x58, 255}}},
	{ID: "ember", Label: "暖橙", Colors: [2]color.RGBA{{0xe3, 0xb6, 0x8a, 255}, {0xa8, 0x4e, 0x4b, 255}}},
	{ID: "graphite", Label: "石墨", Colors: [2]color.RGBA{{0x4c, 0x52, 0x5b, 255}, {0x20, 0x24, 0x2a, 255}}},
}

// captureEdit 是可以撤销的一步：保留的区域和已打码的区域，坐标都以原图像素计。
type captureEdit struct {
	crop    image.Rectangle
	redacts []image.Rectangle
}

type captureLayout struct {
	captureEdit
	blurs      []image.Rectangle
	padding    int
	shadow     bool
	background captureBackground
}

func decodeCapture(data []byte) (*image.RGBA, error) {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, errors.New("图片读取失败")
	}
	if config.Width <= 0 || config.Height <= 0 || config.Width*config.Height > captureMaxPixels {
		return nil, errors.New("图片尺寸无效或超过 3200 万像素")
	}
	picture, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, errors.New("图片读取失败")
	}
	if rgba, ok := picture.(*image.RGBA); ok && rgba.Rect.Min == (image.Point{}) {
		return rgba, nil
	}
	out := image.NewRGBA(image.Rect(0, 0, config.Width, config.Height))
	draw.Draw(out, out.Rect, picture, picture.Bounds().Min, draw.Src)
	return out, nil
}

// composeCapture 合成最终图片。遮盖直接写进像素，导出的文件里不保留原内容。
func composeCapture(src *image.RGBA, l captureLayout) *image.RGBA {
	crop := l.crop.Intersect(src.Rect)
	pad := l.padding
	out := image.NewRGBA(image.Rect(0, 0, crop.Dx()+pad*2, crop.Dy()+pad*2))
	paintBackground(out, l.background)
	frame := image.Rect(pad, pad, pad+crop.Dx(), pad+crop.Dy())
	if l.shadow && pad > 0 {
		paintShadow(out, frame, float64(pad)/4, pad/5)
	}

	shot := image.NewRGBA(image.Rect(0, 0, crop.Dx(), crop.Dy()))
	draw.Draw(shot, shot.Rect, image.NewUniform(color.RGBA{0x20, 0x20, 0x20, 255}), image.Point{}, draw.Src)
	draw.Draw(shot, shot.Rect, src, crop.Min, draw.Over)
	for _, region := range l.blurs {
		blurRegion(shot, region.Sub(crop.Min))
	}
	for _, region := range l.redacts {
		draw.Draw(shot, region.Sub(crop.Min), image.NewUniform(color.RGBA{0x25, 0x25, 0x25, 255}), image.Point{}, draw.Src)
	}
	draw.DrawMask(out, frame, shot, image.Point{}, roundedMask{shot.Rect, captureRadius}, image.Point{}, draw.Over)
	return out
}

func paintBackground(out *image.RGBA, b captureBackground) {
	if b.transparent() {
		return
	}
	w, h := out.Rect.Dx(), out.Rect.Dy()
	if b.Image != nil {
		// 等比放大到铺满，超出的部分居中裁掉。
		from := b.Image.Bounds()
		scale := max(float64(w)/float64(from.Dx()), float64(h)/float64(from.Dy()))
		cw, ch := int(float64(w)/scale), int(float64(h)/scale)
		x, y := from.Min.X+(from.Dx()-cw)/2, from.Min.Y+(from.Dy()-ch)/2
		xdraw.ApproxBiLinear.Scale(out, out.Rect, b.Image, image.Rect(x, y, x+cw, y+ch), draw.Src, nil)
		return
	}
	a, z := b.Colors[0], b.Colors[1]
	if z.A == 0 {
		z = a
	}
	// 从左上到右下的渐变，只取决于沿对角线的位置。
	length := float64(w*w + h*h)
	for y := range h {
		row := out.Pix[y*out.Stride:]
		for x := range w {
			t := (float64(x*w) + float64(y*h)) / length
			mix := func(p, q uint8) uint8 { return uint8(float64(p) + (float64(q)-float64(p))*t + .5) }
			copy(row[x*4:], []uint8{mix(a.R, z.R), mix(a.G, z.G), mix(a.B, z.B), 255})
		}
	}
}

// paintShadow 画矩形的高斯投影。横纵两个方向可以分开算，不用真的模糊整张图。
func paintShadow(out *image.RGBA, frame image.Rectangle, sigma float64, down int) {
	falloff := func(size, from, to int) []float64 {
		values := make([]float64, size)
		for i := range values {
			at := float64(i) + .5
			values[i] = (math.Erf((at-float64(from))/(sigma*math.Sqrt2)) - math.Erf((at-float64(to))/(sigma*math.Sqrt2))) / 2
		}
		return values
	}
	sigma = max(sigma, .5)
	xs, ys := falloff(out.Rect.Dx(), frame.Min.X, frame.Max.X), falloff(out.Rect.Dy(), frame.Min.Y+down, frame.Max.Y+down)
	for y, v := range ys {
		row := out.Pix[y*out.Stride:]
		for x, h := range xs {
			alpha := h * v * .3
			if alpha < .002 {
				continue
			}
			pixel := row[x*4 : x*4+4]
			for i := range 3 {
				pixel[i] = uint8(float64(pixel[i]) * (1 - alpha))
			}
			pixel[3] = uint8(float64(pixel[3]) + (255-float64(pixel[3]))*alpha)
		}
	}
}

// underlayCapture 把网页垫在窗口画面下面。窗口画面在网页处是透明的，
// 盖在网页上的弹窗和滚动后被裁掉的部分不透明，因此不会被网页盖住。
func underlayCapture(window *image.RGBA, page image.Image, at image.Rectangle) {
	if at.Empty() {
		return
	}
	layer := image.NewRGBA(at)
	xdraw.ApproxBiLinear.Scale(layer, at, page, page.Bounds(), draw.Src, nil)
	draw.Draw(layer, at, window, at.Min, draw.Over)
	draw.Draw(window, at, layer, at.Min, draw.Src)
}

// blurRegion 用三遍方框模糊抹掉文字，半径随高度增加。
func blurRegion(img *image.RGBA, region image.Rectangle) {
	region = region.Intersect(img.Rect)
	w, h := region.Dx(), region.Dy()
	if w <= 0 || h <= 0 {
		return
	}
	radius := max(3, min(w, h)/3)
	line := make([]uint8, max(w, h)*4)
	pass := func(start, step, n int) {
		for i := range n {
			copy(line[i*4:i*4+4], img.Pix[start+i*step:start+i*step+4])
		}
		for c := range 4 {
			at := func(i int) int { return int(line[min(n-1, max(0, i))*4+c]) }
			sum := 0
			for i := -radius; i <= radius; i++ {
				sum += at(i)
			}
			for i := range n {
				img.Pix[start+i*step+c] = uint8(sum / (2*radius + 1))
				sum += at(i+radius+1) - at(i-radius)
			}
		}
	}
	for range 3 {
		for y := region.Min.Y; y < region.Max.Y; y++ {
			pass(img.PixOffset(region.Min.X, y), 4, w)
		}
		for x := region.Min.X; x < region.Max.X; x++ {
			pass(img.PixOffset(x, region.Min.Y), img.Stride, h)
		}
	}
}

// roundedMask 是带抗锯齿的圆角矩形。
type roundedMask struct {
	rect   image.Rectangle
	radius float64
}

func (m roundedMask) ColorModel() color.Model { return color.AlphaModel }
func (m roundedMask) Bounds() image.Rectangle { return m.rect }
func (m roundedMask) At(x, y int) color.Color {
	px, py := float64(x)+.5, float64(y)+.5
	dx := max(float64(m.rect.Min.X)+m.radius-px, px-float64(m.rect.Max.X)+m.radius, 0)
	dy := max(float64(m.rect.Min.Y)+m.radius-py, py-float64(m.rect.Max.Y)+m.radius, 0)
	if dx == 0 || dy == 0 {
		return color.Alpha{255}
	}
	return color.Alpha{uint8(255 * min(1, max(0, m.radius+.5-math.Hypot(dx, dy))))}
}
