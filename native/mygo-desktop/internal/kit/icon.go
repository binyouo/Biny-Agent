package kit

import (
	"sync"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var icons = map[string]*ui.SVG{}

// SVG 按 Icon.tsx 的名称取图标，首次使用时解析。名称写错属于编程错误，直接终止。
func SVG(name string) *ui.SVG {
	if icon := icons[name]; icon != nil {
		return icon
	}
	source, ok := iconSources[name]
	if !ok {
		panic("没有图标 " + name)
	}
	icon := ui.MustParseSVG([]byte(source))
	icons[name] = icon
	return icon
}

// Icon 的颜色跟随所在文字。
func Icon(name string, size float32) ui.Element {
	return ui.Icon(SVG(name)).Style(st.Size(size), st.NoShrink(true)).AccessHidden(true)
}

// IconOf 的图标随状态变化。
func IconOf(name func() string, size float32) ui.Element {
	return ui.Icon(func() *ui.SVG { return SVG(name()) }).Style(st.Size(size), st.NoShrink(true)).AccessHidden(true)
}

// PaintIcon 在 r 内画图标，用于自行绘制的内容。
func PaintIcon(p *ui.Painter, name string, r ui.Rect, color st.Color) { p.Icon(SVG(name), r, color) }

// AppIcon 是 Biny 的应用图标。
var AppIcon = sync.OnceValue(func() *ui.Bitmap { return asset("app-icon.png") })

// AppIconPNG 是应用图标的原始数据，供菜单栏使用。
func AppIconPNG() []byte {
	data, _ := assets.ReadFile("assets/app-icon.png")
	return data
}
