package app

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

type diagramKey struct {
	code       string
	open, dark bool
	attempt    int
}

// diagramPicture 是一张画好的图。切换主题和滚动回来时直接复用，不再显示一遍加载过程。
type diagramPicture struct {
	raw, svg string
	image    ui.ImageSource
	gaps     diagramGaps
}

// diagramGaps 是信息图里没有显示的图标和图片数：remote 需要联网，failed 加载失败。
type diagramGaps struct{ remote, failed int }

// diagramCacheSize 限制缓存的图表数，超出后整体清空。
const diagramCacheSize = 24

type diagramResult struct {
	Image           string `json:"image"`
	SVG             string `json:"svg"`
	RemoteResources int    `json:"remoteResources"`
	ResourceErrors  int    `json:"resourceErrors"`
}

// diagramDraftInterval 是流式输出时两次试画的最短间隔。
const diagramDraftInterval = 800 * time.Millisecond

// chatDiagram 把 Mermaid 和信息图交给 TS 渲染器。围栏闭合前按间隔试画，画不出来就保留上一张图；
// 源码保留在本机，图表随主题重绘，旧请求的迟到结果不会覆盖新内容。
func (s *Store) chatDiagram(block *markdown.CodeBlockView) {
	language := strings.ToLower(block.Language)
	if language != "mermaid" && language != "infographic" {
		markdown.DefaultCodeBlock(block)
		return
	}
	c := ui.Current()
	image := ui.NewSignal[ui.ImageSource](nil)
	rawImage := ui.NewSignal("")
	svg := ui.NewSignal("")
	errMsg := ui.NewSignal("")
	loading := ui.NewSignal(false)
	attempt := ui.NewSignal(0)
	gaps := ui.NewSignal(diagramGaps{})
	view := kit.NewPanZoom()
	show := func(p diagramPicture) {
		rawImage.Set(p.raw)
		svg.Set(p.svg)
		image.Set(p.image)
		gaps.Set(p.gaps)
	}
	// 图标名称和图片地址由模型写出，点按加载后才联网，之后重画同一张图沿用。
	networkKey := func(code string) string { return language + "\x00" + code }
	cacheKey := func(code string, dark bool) string {
		return strings.Join([]string{language, strconv.FormatBool(dark), code}, "\x00")
	}
	var seq int
	drafting := false
	alive := true
	ui.OnCleanup(func() {
		alive = false
		seq++
	})

	current := func() diagramKey {
		return diagramKey{code: strings.TrimRight(block.Code(), "\n"), open: block.Open(), dark: c.Theme().Dark, attempt: attempt.Get()}
	}
	// draft 画出未写完的图。同一时间只画一次，半截源码画不出来很正常，不提示错误。
	var draft func()
	draft = func() {
		if drafting {
			return
		}
		drafting = true
		c.After(diagramDraftInterval, func() {
			key := ui.Untrack(current)
			if !alive || !key.open || key.code == "" {
				drafting = false
				return
			}
			var result diagramResult
			s.call("render.diagram", params{"language": language, "code": key.code, "dark": key.dark}, &result, func(err error) {
				drafting = false
				now := ui.Untrack(current)
				if !alive || !now.open {
					return
				}
				if src := dataImage(result.Image); err == nil && src != nil {
					show(diagramPicture{raw: result.Image, svg: result.SVG, image: src})
				}
				if now.code != key.code {
					draft()
				}
			})
		})
	}
	request := func(key diagramKey) {
		seq++
		my := seq
		if key.open && key.code != "" {
			loading.Set(false)
			errMsg.Set("")
			draft()
			return
		}
		if key.code == "" {
			loading.Set(false)
			show(diagramPicture{})
			errMsg.Set("")
			return
		}
		errMsg.Set("")
		if cached, ok := s.diagrams[cacheKey(key.code, key.dark)]; ok {
			loading.Set(false)
			show(cached)
			return
		}
		// 切换主题会重建消息，重绘期间先显示另一主题的图，避免高度跳动。
		if other, ok := s.diagrams[cacheKey(key.code, !key.dark)]; ok {
			show(other)
		}
		loading.Set(true)
		in := params{"language": language, "code": key.code, "dark": key.dark}
		if s.diagramNetwork[networkKey(key.code)] {
			in["network"] = true
		}
		var result diagramResult
		s.call("render.diagram", in, &result, func(err error) {
			if !alive || my != seq {
				return
			}
			loading.Set(false)
			if err != nil {
				errMsg.Set(err.Error())
				return
			}
			src := dataImage(result.Image)
			if src == nil {
				errMsg.Set("图表不是有效的图像")
				return
			}
			if len(s.diagrams) >= diagramCacheSize {
				clear(s.diagrams)
			}
			picture := diagramPicture{raw: result.Image, svg: result.SVG, image: src, gaps: diagramGaps{result.RemoteResources, result.ResourceErrors}}
			s.diagrams[cacheKey(key.code, key.dark)] = picture
			show(picture)
		})
	}
	ui.Watch(current, func(key, _ diagramKey) { request(key) })

	loadGaps := func() {
		code := ui.Untrack(current).code
		s.diagramNetwork[networkKey(code)] = true
		delete(s.diagrams, cacheKey(code, true))
		delete(s.diagrams, cacheKey(code, false))
		attempt.Set(attempt.Peek() + 1)
	}

	openPanel := func(key diagramKey) {
		panel := panels.RenderingPanel{
			Language: language,
			Source:   key.code,
			Draw:     func(zoom int) { s.diagramCanvas(image, errMsg, loading, rawImage, attempt, zoom) },
			Save: func(source bool) {
				current := ui.Untrack(current)
				if source {
					s.saveFile("保存图表", firstOf(language, "diagram")+".txt", "text/plain", []string{"txt"}, []byte(current.code), "图表已保存")
					return
				}
				data := rawImage.Peek()
				if data == "" {
					return
				}
				bytes, err := decodeDiagramImage(data)
				if err != nil {
					s.warn(err.Error())
					return
				}
				s.saveFile("保存图表", "diagram.png", "PNG 图像", []string{"png"}, bytes, "图表已保存")
			},
		}
		s.inspect(func(p *panels.Panels) { p.OpenRendering(panel) })
	}

	// 源码每次增加几个字都会触发这里，只在显示方式改变时才重建。
	type mode struct {
		source, picture bool
		failure         string
	}
	ui.DynamicOn(func() mode {
		key, picture := current(), image.Get() != nil
		return mode{source: key.code == "" || key.open && !picture, picture: picture, failure: errMsg.Get()}
	}, func(now mode) {
		if now.source {
			markdown.DefaultCodeBlock(block)
			return
		}
		if msg := now.failure; msg != "" {
			ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text("图表绘制失败："+msg).Role(ui.RoleAlert).Selectable().Style(st.Grow(1), st.MinHeight(0), kit.Font(12), st.TextColor(kit.Red))
					kit.Button("重试绘制图表", func() { attempt.Set(attempt.Peek() + 1) })
				})
				markdown.DefaultCodeBlock(block)
			})
			return
		}
		if now.picture {
			ui.Column().Style(st.Width(st.Fill), st.Gap(4)).Children(func() {
				view.View(image.Get, "图表", 360, st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Code), st.When(loading, st.Opacity(0.5))).
					Tooltip("拖动查看，按住 " + strings.TrimSuffix(kit.Shortcut(""), "+") + " 滚动缩放")
				ui.Row().Style(st.Align(st.Center), st.Gap(2)).Children(func() {
					ui.Text(language+" 图表").Style(kit.Grow, kit.Font(11), st.TextColor(kit.Tertiary))
					view.Controls("对话中的图表")
					kit.IconButton("copy", 24, 13, "复制图表代码", func() { ui.Current().WriteClipboard(ui.Untrack(current).code) })
					kit.IconButton("image", 24, 13, "复制图表图片", func() {
						data, err := decodeDiagramImage(rawImage.Peek())
						if err != nil {
							s.warn("这张图表暂时无法复制，请重试绘制。")
							return
						}
						ui.Current().Clipboard().SetData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, data))))
						s.tell("图片已复制")
					})
					kit.IconButton("download", 24, 13, "导出 SVG", func() {
						s.saveFile("保存图表", language+".svg", "SVG 图像", []string{"svg"}, []byte(svg.Peek()), "图表已保存")
					}).Disabled(func() bool { return svg.Get() == "" })
					kit.IconButton("expand", 24, 13, "展开图表", func() { openPanel(ui.Untrack(current)) }).Tooltip("在右侧面板查看图表")
				})
				ui.DynamicOn(gaps.Get, func(now diagramGaps) {
					notice, action := "图标和图片需要联网加载", "加载"
					switch {
					case now.failed > 0:
						notice, action = "部分图标或图片未能加载", "重试"
					case now.remote == 0:
						return
					}
					ui.Row().Role(ui.RoleStatus).Style(st.Align(st.Center), st.Gap(6), kit.Font(12), st.TextColor(kit.Tertiary)).Children(func() {
						ui.Text(notice)
						kit.GhostButton(action, loadGaps).Tooltip("会把图标名称发给图标服务，并访问回复里写的图片地址").Disabled(loading).Style(kit.Font(12), st.Padding(3, 8))
					})
				})
			})
			return
		}
		ui.Row().Role(ui.RoleStatus).Style(st.Align(st.Center), st.Gap(8), st.Padding(8), st.TextColor(kit.Tertiary)).Children(func() {
			ui.Spinner().Style(st.Size(14))
			ui.Text("正在绘制图表…").Style(kit.Font(12))
		})
	})
}

func (s *Store) diagramCanvas(image *ui.Signal[ui.ImageSource], errMsg *ui.Signal[string], loading *ui.Signal[bool], rawImage *ui.Signal[string], attempt *ui.Signal[int], zoom int) {
	ui.Dynamic(func() {
		if msg := errMsg.Get(); msg != "" {
			ui.Column().Style(st.Width(st.Fill), st.Height(st.Fill), st.Align(st.Center), st.Justify(st.Center), st.Gap(10), st.Padding(24)).Children(func() {
				ui.Text("图表绘制失败："+msg).Role(ui.RoleAlert).Selectable().Style(kit.Font(12), st.TextColor(kit.Red))
				kit.Button("重试绘制图表", func() { attempt.Set(attempt.Peek() + 1) })
			})
			return
		}
		src := image.Get()
		if src == nil {
			ui.Column().Style(st.Width(st.Fill), st.Height(st.Fill), st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.TextColor(kit.Tertiary)).Children(func() {
				ui.Spinner().Style(st.Size(18))
				ui.Text("正在绘制图表…").Style(kit.Font(12))
			})
			return
		}
		w, h := ui.ImageSize(src)
		if zoom <= 0 {
			ui.Column().Style(st.Width(st.Fill), st.Height(st.Fill), st.Align(st.Center), st.Justify(st.Center), st.Padding(16)).Children(func() {
				ui.Image(image).Fit(ui.Contain).Style(st.MaxWidth(st.Fill), st.MaxHeight(st.Fill))
			})
			return
		}
		scale := float32(zoom) / 100
		ui.Column().Style(st.Width(st.Fill), st.MinHeight(st.Fill), st.Align(st.Center), st.Justify(st.Center), st.Padding(16)).Children(func() {
			ui.Image(image).Fit(ui.Contain).Style(st.Width(max(24, w*scale)), st.Height(max(16, h*scale)))
		})
	})
}

func decodeDiagramImage(data string) ([]byte, error) {
	_, body, found := strings.Cut(data, ";base64,")
	if !found {
		return nil, os.ErrInvalid
	}
	return base64.StdEncoding.DecodeString(body)
}

// saveFile 让用户选择位置后写入文件，完成后可以直接定位到它；取消时不提示。
func (s *Store) saveFile(title, name, filter string, extensions []string, data []byte, saved string) {
	body, err := json.Marshal(params{"title": title, "defaultPath": name, "filters": []params{{"name": filter, "extensions": extensions}}})
	if err != nil {
		return
	}
	s.platform.Window("dialog.save", body, func(result any, err error) {
		fields, _ := result.(map[string]any)
		target, _ := fields["filePath"].(string)
		if err == nil && target != "" {
			err = os.WriteFile(target, data, 0o644)
		}
		if err != nil {
			s.warn("保存失败：" + err.Error())
		} else if target != "" {
			s.notices.Saved(saved, target)
		}
	})
}
