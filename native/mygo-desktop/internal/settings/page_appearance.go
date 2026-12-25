package settings

import (
	"cmp"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var (
	curatedFontFamilies = []option{
		{"system", "系统默认"},
		{"PingFang SC", "苹方"},
		{"Hiragino Sans GB", "冬青黑体"},
		{"Noto Sans SC", "思源黑体"},
		{"Songti SC", "宋体"},
		{"Kaiti SC", "楷体"},
		{"Yuanti SC", "圆体"},
	}
	windowsFontFamilies = []option{
		{"system", "系统默认"},
		{"Microsoft YaHei UI", "微软雅黑"},
		{"Noto Sans SC", "思源黑体"},
		{"SimSun", "宋体"},
		{"KaiTi", "楷体"},
	}
	fontFamiliesOnce sync.Once
	cachedFontList   []option
	cachedMonoList   []option
)

// availableFontFamilies 把常用中文字体放在最前，再补充系统已安装的界面字体。
func availableFontFamilies() []option {
	loadFontFamilies()
	return cachedFontList
}

// availableMonoFamilies 是内置的 Ioskeley Mono 加上系统已安装的等宽字体。
func availableMonoFamilies() []option {
	loadFontFamilies()
	return cachedMonoList
}

func loadFontFamilies() {
	fontFamiliesOnce.Do(func() {
		curated := curatedFontFamilies
		if !kit.Mac {
			curated = windowsFontFamilies
		}
		cachedFontList, cachedMonoList = fontOptions(curated, ui.FontFamilies())
	})
}

// fontOptions 只列出已安装的字体。macOS 有些字体（如楷体）要另外下载，没下载时用它排字会让系统接口长时间不返回，界面跟着卡住。
func fontOptions(curated []option, installed []ui.FontFamily) (fonts, monos []option) {
	present := map[string]bool{"system": true}
	for _, fam := range installed {
		present[strings.ToLower(strings.TrimSpace(fam.Name))] = true
	}
	monos = []option{{"", kit.MonoFamily + "（内置）"}}
	seen := map[string]bool{strings.ToLower(kit.MonoFamily): true}
	for _, item := range curated {
		if key := strings.ToLower(item.value); present[key] {
			seen[key] = true
			fonts = append(fonts, item)
		}
	}
	for _, fam := range installed {
		name := strings.TrimSpace(fam.Name)
		key := strings.ToLower(name)
		if name == "" || strings.HasPrefix(name, ".") || seen[key] {
			continue
		}
		seen[key] = true
		if fam.Monospaced {
			monos = append(monos, option{value: name, label: name})
		} else {
			fonts = append(fonts, option{value: name, label: name})
		}
	}
	return fonts, monos
}

// faceOf 让已安装的字体用自己的样子显示；没安装的（如从另一台电脑同步来的）返回空串，用界面字体写出名称。
func faceOf(installed []option, family string, stack func(string) string) string {
	if !slices.ContainsFunc(installed, func(item option) bool { return item.value == family }) {
		return ""
	}
	return stack(family)
}

// withCurrent 在列表里补上当前值，换过电脑或卸载了字体时也能看到正在用的是哪个。
func withCurrent(all []option, current string) []option {
	if slices.ContainsFunc(all, func(item option) bool { return item.value == current }) {
		return all
	}
	return append(slices.Clone(all), option{current, current})
}

var (
	densityOptions   = []option{{"compact", "紧凑"}, {"comfortable", "标准"}, {"spacious", "宽松"}}
	chatWidthOptions = []option{{"narrow", "窄"}, {"standard", "标准"}, {"wide", "较宽"}, {"full", "全宽"}}
	defaultFont      = desk.FontPreference{Family: "system", Size: kit.DefaultFontSize}
)

// appearancePage 是主题、字体和布局。主题和字体随桌面设置同步，密度、聊天宽度和代码字体只属于这台电脑，改了立即生效。
func (c *Center) appearancePage() {
	d := c.draft
	locked := func() bool { return d.locked() }
	font := func() desk.FontPreference { return d.appearance().Font }
	c.loadNotice()
	section("主题", func() {
		rows(func() {
			row("主题", "", func() {
				theme := func() string { return d.appearance().Theme }
				resetTo("主题", func() bool { return theme() != "system" }, func() { d.setAppearance(func(a *desk.Appearance) { a.Theme = "system" }) })
				segmented("外观", []option{{"system", "跟随系统"}, {"light", "浅色"}, {"dark", "深色"}}, theme, func(value string) {
					d.setAppearance(func(a *desk.Appearance) { a.Theme = value })
				}, locked)
			})
		})
	})
	section("字体", func() {
		rows(func() {
			row("界面字体", "未覆盖的字符自动回退至系统字体。", func() {
				resetTo("界面字体", func() bool { return font().Family != defaultFont.Family }, func() {
					d.setAppearance(func(a *desk.Appearance) { a.Font.Family = defaultFont.Family })
				})
				chooseFace("界面字体", func() []option { return withCurrent(availableFontFamilies(), font().Family) }, func() string { return font().Family }, func(value string) {
					d.setAppearance(func(a *desk.Appearance) { a.Font.Family = value })
				}, locked, func(family string) string { return faceOf(availableFontFamilies(), family, kit.UIStack) }).Style(st.Width(220))
			})
			row("代码字体", "代码块、终端和差异里使用的等宽字体。", func() {
				resetTo("代码字体", func() bool { return kit.CodeFont.Get() != "" }, func() { c.setLocal(kit.PrefCodeFont, kit.CodeFont, "") })
				chooseFace("代码字体", func() []option { return withCurrent(availableMonoFamilies(), kit.CodeFont.Get()) }, kit.CodeFont.Get, func(value string) {
					c.setLocal(kit.PrefCodeFont, kit.CodeFont, value)
				}, nil, func(family string) string {
					return faceOf(availableMonoFamilies(), family, func(family string) string {
						if family == "" {
							return kit.MonoFont
						}
						return family + ", " + kit.MonoFont
					})
				}).Style(st.Width(220))
			})
			row("字体大小", "调整基准字号，界面控件与对话正文同步缩放。", func() {
				resetTo("字体大小", func() bool { return font().Size != defaultFont.Size }, func() {
					d.setAppearance(func(a *desk.Appearance) { a.Font.Size = defaultFont.Size })
				})
				c.fontSizeStepper(font, locked)
			})
			c.fontPreview(font)
		})
	})
	section("布局", func() {
		rows(func() {
			row("界面密度", "侧栏和设置里每行的留白。", func() {
				resetTo("界面密度", func() bool { return kit.Density.Get() != kit.DefaultDensity }, func() { c.setLocal(kit.PrefDensity, kit.Density, kit.DefaultDensity) })
				segmented("界面密度", densityOptions, kit.Density.Get, func(value string) { c.setLocal(kit.PrefDensity, kit.Density, value) }, nil)
			})
			row("聊天宽度", "对话和输入框的最大宽度。窗口较窄时按窗口宽度显示。", func() {
				resetTo("聊天宽度", func() bool { return kit.ChatWidth.Get() != kit.DefaultChatWidth }, func() { c.setLocal(kit.PrefChatWidth, kit.ChatWidth, kit.DefaultChatWidth) })
				segmented("聊天宽度", chatWidthOptions, kit.ChatWidth.Get, func(value string) { c.setLocal(kit.PrefChatWidth, kit.ChatWidth, value) }, nil)
			})
		})
	})
}

// setLocal 修改只属于这台电脑的界面偏好：主窗口立即跟着变，同时写入本地偏好。
func (c *Center) setLocal(key string, value *ui.Signal[string], next string) {
	value.Set(next)
	if c.Prefs != nil {
		c.Prefs.Set(key, next)
	}
}

// resetTo 是设置行里的「恢复默认」，只在改过时出现。
func resetTo(what string, changed func() bool, reset func()) {
	ui.Show(changed, func() {
		squareButton("rotate-ccw", "恢复默认"+what, quiet, reset).Tooltip("恢复默认")
	})
}

func (c *Center) fontSizeStepper(font func() desk.FontPreference, locked func() bool) {
	d := c.draft
	size := func(value float32) { d.setAppearance(func(a *desk.Appearance) { a.Font.Size = value }) }
	ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(6)).Children(func() {
		stepBtn := func(label string, delta float32, disabled func() bool) {
			ui.ButtonBase().Label(label).Disabled(disabled).FocusRing(false).OnClick(func() {
				size(kit.ClampFont(ui.Untrack(font).Size + delta))
			}).Style(
				st.Size(px(28)), st.Radius(7), st.Align(st.Center), st.Justify(st.Center),
				st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Surface), st.TextColor(kit.Secondary),
				kit.Font(kit.SizeBody), st.FontWeight(st.Medium),
				st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), st.Pressed(st.Scale(0.95)),
				st.Disabled(st.Opacity(0.45)), focusOutline, colors(fast),
			).Children(func() {
				ui.Text(func() string {
					if delta < 0 {
						return "−"
					}
					return "+"
				})
			})
		}
		stepBtn("缩小字号", -1, func() bool { return locked() || font().Size <= kit.MinFontSize })
		box, field, text := numberText("字体大小", "", func() (float64, bool) { return float64(font().Size), true }, func(value float64, ok bool) {
			if ok && whole(value) && within(value, kit.MinFontSize, kit.MaxFontSize) {
				size(float32(value))
			}
		}, kit.MinFontSize, kit.MaxFontSize, 1, false)
		commit := func() {
			typed, err := strconv.ParseFloat(strings.TrimSpace(text.Peek()), 32)
			if err != nil {
				typed = float64(ui.Untrack(font).Size)
			}
			next := kit.ClampFont(float32(typed))
			text.Set(formatNumber(float64(next)))
			size(next)
		}
		field.OnSubmit(commit).OnFocus(func(in bool) {
			if !in {
				commit()
			}
		}).Style(st.PaddingLeft(0), st.TextAlign(st.Center))
		box.Disabled(locked).Style(st.Width(56))
		stepBtn("放大字号", 1, func() bool { return locked() || font().Size >= kit.MaxFontSize })
		ui.Text("px").Style(faint)
	})
}

// fontPreview 用当前的界面字体、代码字体和字号排一段正文和代码，改动时马上看到效果。
func (c *Center) fontPreview(font func() desk.FontPreference) {
	ui.Row().Label("字体预览").Role(ui.RoleGroup).Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(px(20)), pad(14, 20)).Children(func() {
		rule()
		uiStack := func() string { return kit.UIStack(font().Family) }
		prose := st.Of(st.LineHeight(1.62), st.FontSize(func() float32 { return kit.ProseSize(font().Size) }), st.Font(uiStack))
		bodySample := st.Of(st.LineHeight(1.5), st.FontSize(func() float32 { return kit.BodySize(font().Size) }), st.Font(uiStack))
		codeSample := st.Of(kit.Mono, st.LineHeight(1.5), st.FontSize(func() float32 { return kit.ProseSize(font().Size) * 0.90 }))
		codeName := func() string { return cmp.Or(kit.CodeFont.Get(), kit.MonoFamily) }
		ui.Column().Style(kit.Grow, st.Gap(6)).Children(func() {
			ui.Text(func() string {
				return fmt.Sprintf("正文 %.1fpx · 界面 %.0fpx · 代码 %s", kit.ProseSize(font().Size), kit.BodySize(font().Size), codeName())
			}).Style(kit.Font(kit.SizeCaption), kit.Tabular, st.TextColor(kit.Tertiary))
			ui.Text("这是一段对话正文预览，用于检查字号、行高与中英文混排的阅读效果。").Style(prose)
			ui.Text("The quick brown fox jumps over the lazy dog. 0123456789").Style(bodySample, kit.Tabular, st.TextColor(kit.Secondary))
			ui.Row().Style(st.AlignSelf(st.Start), st.Padding(3, 8), st.Radius(6), st.Background(kit.InlineCodeBg)).Children(func() {
				ui.Text(func() string { return fmt.Sprintf("const font = %q; // 0123456789 {}[]=>", codeName()) }).Style(codeSample, st.TextColor(kit.Text))
			})
		})
	})
}
