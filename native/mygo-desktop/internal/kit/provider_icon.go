package kit

import (
	"encoding/json"
	"sync"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// BrandIcon 是图标选择器里的一项。
type BrandIcon struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Group string `json:"group"`
}

type brandIcons struct {
	List   []BrandIcon       `json:"list"`
	Data   map[string]string `json:"data"`
	Glyphs map[string]string `json:"glyphs"`
	parsed map[string]*ui.SVG
}

var brands = sync.OnceValue(func() *brandIcons {
	data, err := assets.ReadFile("assets/provider-icons.json")
	icons := &brandIcons{parsed: map[string]*ui.SVG{}}
	if err == nil {
		err = json.Unmarshal(data, icons)
	}
	if err != nil {
		panic(err)
	}
	return icons
})

// BrandIcons 是可供挑选的全部品牌图标。
func BrandIcons() []BrandIcon { return brands().List }

// svg 取品牌图标，没有时用供应商类型的字形，再没有时用通用字形。
func (b *brandIcons) svg(iconID, tone string) *ui.SVG {
	key, source := "icon:"+iconID, b.Data[iconID]
	if source == "" {
		key, source = "glyph:"+tone, b.Glyphs[tone]
	}
	if source == "" {
		key, source = "glyph:", b.Glyphs[""]
	}
	icon := b.parsed[key]
	if icon == nil {
		icon = ui.MustParseSVG([]byte(source))
		b.parsed[key] = icon
	}
	return icon
}

// ProviderIcon 是供应商的品牌图标，保留品牌色，单色部分跟随文字颜色。iconID 没有图形时按 tone（供应商类型）显示字形。
func ProviderIcon(iconID, tone string, size float32) ui.Element {
	return ui.Image(brands().svg(iconID, tone)).Style(st.Size(size), st.NoShrink(true)).AccessHidden(true)
}

// ProviderIconOf 的图标随状态变化。
func ProviderIconOf(icon func() (iconID, tone string), size float32) ui.Element {
	return ui.Image(func() ui.ImageSource { return brands().svg(icon()) }).Style(st.Size(size), st.NoShrink(true)).AccessHidden(true)
}
