package kit

import (
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"
)

var (
	edgeShader = shader.MustCompile(`package main

var Tint vec4
var Solid float
var Span float
var Flip float

func Fragment(dst vec4, pos vec2) vec4 {
	y := mix(pos.y, Span-pos.y, Flip)
	a := 1 - clamp((y-Solid)/(Span-Solid), 0, 1)
	b := backdropSample(pos)
	return vec4(mix(b.rgb, Tint.rgb, Tint.a)*a, a)
}
`)
	edgeTint, edgeSolid, edgeSpan, edgeFlip = edgeShader.Uniform("Tint"), edgeShader.Uniform("Solid"), edgeShader.Uniform("Span"), edgeShader.Uniform("Flip")
)

// EdgeFade 让滚动内容在边缘逐渐虚化。前 Solid 一段保持满强度，之后淡出；Bottom 表示从下往上。
type EdgeFade struct {
	Solid  float32
	Bottom bool
}

func (f EdgeFade) PaintMaterial(p *ui.Painter, box ui.Rect, _ [4]float32) {
	if !p.Accelerated() || p.Preferences().ReduceTransparency {
		solid := box
		solid.H = f.Solid
		p.Fill(solid, Surface, 0)
		return
	}
	flip := float32(0)
	if f.Bottom {
		flip = 1
	}
	values := edgeShader.NewValues().Color(edgeTint, fade(Surface, 0.8, 0.8)).Float(edgeSolid, f.Solid).Float(edgeSpan, box.H).Float(edgeFlip, flip)
	edgeShader.Draw(p, box, shader.Options{Values: values, BackdropBlur: 4})
}
