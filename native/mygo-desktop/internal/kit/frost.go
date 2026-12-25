package kit

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"
)

var (
	frostShader = shader.MustCompile(`package main

var Tint vec4

func Fragment(dst vec4, pos vec2) vec4 {
	b := backdropSample(pos)
	return vec4(mix(b.rgb, Tint.rgb, Tint.a), 1)
}
`)
	frostTint = frostShader.Uniform("Tint")
)

// Frost 是弹窗背后的模糊遮罩，对应 backdrop-filter。没有 GPU 时只保留着色，不做模糊。
type Frost struct {
	Blur   float32
	Tint   st.Color
	Radius float32
}

func (f Frost) PaintMaterial(p *ui.Painter, box ui.Rect, _ [4]float32) {
	if !p.Accelerated() || p.Preferences().ReduceTransparency {
		p.Fill(box, f.Tint, f.Radius)
		return
	}
	values := frostShader.NewValues().Color(frostTint, f.Tint)
	frostShader.Draw(p, box, shader.Options{Values: values, BackdropBlur: f.Blur, Radius: f.Radius})
}
