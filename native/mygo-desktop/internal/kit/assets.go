package kit

import (
	"embed"

	"github.com/egoist/mygo/ui"
)

//go:embed assets
var assets embed.FS

// asset 读取随程序打包的图片。图片由脚本生成，读不出来说明构建有误。
func asset(name string) *ui.Bitmap {
	data, err := assets.ReadFile("assets/" + name)
	if err != nil {
		panic(err)
	}
	bitmap, err := ui.DecodeBitmap(data)
	if err != nil {
		panic(err)
	}
	return bitmap
}
