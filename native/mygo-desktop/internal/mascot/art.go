package mascot

import (
	"bytes"
	"embed"
	"encoding/json"
	"image"
	"image/draw"
	_ "image/png"
	"sync"

	"github.com/egoist/mygo/ui"
)

//go:embed assets
var assets embed.FS

const (
	sourceSize = 1254
	// gridSize 是变形网格每边的格数，深度只取格点上的值，变形因此平滑。
	gridSize = 32
)

// levels 是同一张图依次缩小一半的几份，size 是最大一份与原稿的比例。
// 头像只有几十像素宽，着色器取样不会自己缩小，要挑大小合适的一份。
type levels struct {
	images []*ui.Bitmap
	size   float32
}

// at 返回不小于 scale 的最小一份，以及它与原稿的比例。
func (l levels) at(scale float32) (*ui.Bitmap, float32) {
	index, size := 0, l.size
	for index+1 < len(l.images) && size/2 >= scale {
		index, size = index+1, size/2
	}
	return l.images[index], size
}

type eyeArt struct {
	// box 是分层在原稿里的位置，irisX、irisY 是虹膜中心。
	box          ui.Rect
	irisX, irisY float32
	// low 每一列存上睫毛下沿到 box 顶部的距离，0 表示这一列没有睫毛。
	low *ui.Bitmap
	// tip 是盖在眼睛前面的发梢。
	white, iris, lash levels
	tip               *ui.Bitmap
}

type art struct {
	// base 是抹掉眼、眉、嘴的立绘，存的是原稿一半大小。depth 的 R 是深度，G 是跟着头动的程度，B 是发梢摆动的程度。
	base  levels
	depth *ui.Bitmap
	eyes  [2]eyeArt
}

// loadArt 只解码一次，在后台进行，画第一帧时通常已经好了。
var loadArt = sync.OnceValue(func() *art {
	var rig struct {
		Eyes map[string]struct {
			Box, Low, Iris []float32
		}
	}
	data, err := assets.ReadFile("assets/rig.json")
	if err == nil {
		err = json.Unmarshal(data, &rig)
	}
	if err != nil {
		panic(err)
	}
	loaded := &art{base: shrink(decode("base.png"), 4, 0.5), depth: depthGrid(decode("depth.png"))}
	for i, side := range []string{"left", "right"} {
		shape := rig.Eyes[side]
		low := image.NewRGBA(image.Rect(0, 0, len(shape.Low), 1))
		for x, y := range shape.Low {
			if y > 0 {
				low.Pix[x*4] = uint8(y - shape.Box[1])
			}
			low.Pix[x*4+3] = 255
		}
		loaded.eyes[i] = eyeArt{
			box:   ui.Rect{X: shape.Box[0], Y: shape.Box[1], W: shape.Box[2], H: shape.Box[3]},
			irisX: shape.Iris[0], irisY: shape.Iris[1], low: ui.NewBitmap(low),
			white: shrink(decode("white-"+side+".png"), 3, 1), iris: shrink(decode("iris-"+side+".png"), 3, 1), lash: shrink(decode("lash-"+side+".png"), 3, 1),
			tip: ui.NewBitmap(decode("tip-" + side + ".png")),
		}
	}
	return loaded
})

// decode 读取随程序打包的图片，转成预乘透明度的像素。读不出来说明构建有误。
func decode(name string) *image.RGBA {
	data, err := assets.ReadFile("assets/" + name)
	if err != nil {
		panic(err)
	}
	source, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		panic(err)
	}
	out := image.NewRGBA(image.Rect(0, 0, source.Bounds().Dx(), source.Bounds().Dy()))
	draw.Draw(out, out.Rect, source, source.Bounds().Min, draw.Src)
	return out
}

func shrink(source *image.RGBA, count int, size float32) levels {
	out := levels{images: []*ui.Bitmap{ui.NewBitmap(source)}, size: size}
	for range count - 1 {
		source = halve(source)
		out.images = append(out.images, ui.NewBitmap(source))
	}
	return out
}

// halve 把每四个像素平均成一个；边长是奇数时最后一行一列重复一次。
func halve(source *image.RGBA) *image.RGBA {
	width, height := source.Rect.Dx(), source.Rect.Dy()
	out := image.NewRGBA(image.Rect(0, 0, (width+1)/2, (height+1)/2))
	for y := range out.Rect.Dy() {
		upper, lower := y*2*source.Stride, min(y*2+1, height-1)*source.Stride
		for x := range out.Rect.Dx() {
			left, right := x*8, min(x*2+1, width-1)*4
			for channel := range 4 {
				sum := int(source.Pix[upper+left+channel]) + int(source.Pix[upper+right+channel]) + int(source.Pix[lower+left+channel]) + int(source.Pix[lower+right+channel])
				out.Pix[y*out.Stride+x*4+channel] = uint8((sum + 2) / 4)
			}
		}
	}
	return out
}

// depthGrid 取出网格各点的深度，点与点之间由着色器插值。
func depthGrid(source *image.RGBA) *ui.Bitmap {
	out := image.NewRGBA(image.Rect(0, 0, gridSize+1, gridSize+1))
	width, height := source.Rect.Dx(), source.Rect.Dy()
	for row := range gridSize + 1 {
		for column := range gridSize + 1 {
			x, y := min(column*width/gridSize, width-1), min(row*height/gridSize, height-1)
			copy(out.Pix[row*out.Stride+column*4:], source.Pix[y*source.Stride+x*4:][:4])
		}
	}
	return ui.NewBitmap(out)
}
