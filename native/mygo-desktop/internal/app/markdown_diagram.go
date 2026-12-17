package app

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"

	st "github.com/egoist/mygo/style"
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

type diagramResult struct {
	Image          string `json:"image"`
	ResourceErrors int    `json:"resourceErrors"`
}

// chatDiagram 把 Mermaid 和信息图交给 TS 渲染器，只在围栏闭合后请求静态位图。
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
	errMsg := ui.NewSignal("")
	loading := ui.NewSignal(false)
	attempt := ui.NewSignal(0)
	var seq int
	alive := true
	ui.OnCleanup(func() {
		alive = false
		seq++
	})

	current := func() diagramKey {
		return diagramKey{code: strings.TrimRight(block.Code(), "\n"), open: block.Open(), dark: c.Theme().Dark, attempt: attempt.Get()}
	}
	request := func(key diagramKey) {
		seq++
		my := seq
		if key.open || key.code == "" {
			loading.Set(false)
			image.Set(nil)
			rawImage.Set("")
			errMsg.Set("")
			return
		}
		loading.Set(true)
		errMsg.Set("")
		image.Set(nil)
		var result diagramResult
		s.call("render.diagram", params{"language": language, "code": key.code, "dark": key.dark}, &result, func(err error) {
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
			rawImage.Set(result.Image)
			image.Set(src)
		})
	}
	ui.Watch(current, func(key, _ diagramKey) { request(key) })

	openPanel := func(key diagramKey) {
		panel := panels.RenderingPanel{
			Language: language,
			Source:   key.code,
			Draw:     func(zoom int) { s.diagramCanvas(image, errMsg, loading, rawImage, attempt, zoom) },
			Save: func(source bool) {
				current := ui.Untrack(current)
				if source {
					s.saveChartFile(firstOf(language, "diagram")+".txt", "text/plain", []string{"txt"}, []byte(current.code))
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
				s.saveChartFile("diagram.png", "PNG 图像", []string{"png"}, bytes)
			},
		}
		s.panels.OpenRendering(panel)
	}

	ui.Dynamic(func() {
		key := current()
		if key.open || key.code == "" {
			markdown.DefaultCodeBlock(block)
			return
		}
		if msg := errMsg.Get(); msg != "" {
			ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text("图表绘制失败："+msg).Role(ui.RoleAlert).Selectable().Style(st.Grow(1), st.MinHeight(0), kit.Font(12), st.TextColor(kit.Red))
					kit.Button("重试绘制图表", func() { attempt.Set(attempt.Peek() + 1) })
				})
				markdown.DefaultCodeBlock(block)
			})
			return
		}
		if src := image.Get(); src != nil {
			ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
				ui.ButtonBase().Label("展开图表").Tooltip("在右侧面板查看图表").FocusRing(false).OnClick(func() { openPanel(ui.Untrack(current)) }).Style(
					st.AlignSelf(st.Start), st.MaxWidth(st.Fill), st.Padding(2), st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Code), st.Overflow(st.Clip), kit.FocusRing,
				).Children(func() {
					ui.Image(func() ui.ImageSource { return src }).Fit(ui.Contain).Style(st.MaxWidth(st.Fill), st.MaxHeight(360), st.MinWidth(40), st.MinHeight(24))
				})
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text(language+" 图表").Style(kit.Font(11), st.TextColor(kit.Tertiary))
					kit.FilledIconButton("copy", 24, 14, "复制图表代码", func() { ui.Current().WriteClipboard(ui.Untrack(current).code) })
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

// saveChartFile 让用户选择输出位置后写入图表或源码；取消不提示错误。
func (s *Store) saveChartFile(name, label string, extensions []string, data []byte) {
	body, err := json.Marshal(params{
		"title":       "保存图表",
		"defaultPath": name,
		"filters":     []params{{"name": label, "extensions": extensions}},
	})
	if err != nil {
		return
	}
	s.platform.Window("dialog.save", body, func(result any, err error) {
		if err != nil {
			s.warn(err.Error())
			return
		}
		fields, _ := result.(map[string]any)
		target, _ := fields["filePath"].(string)
		if target == "" {
			return
		}
		if err := os.WriteFile(target, data, 0o600); err != nil {
			s.warn(err.Error())
			return
		}
		s.tell("图表已保存")
	})
}
