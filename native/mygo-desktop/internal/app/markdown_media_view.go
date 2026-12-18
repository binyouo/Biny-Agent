package app

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/egoist/mygo/ui/video"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func (s *Store) chatBlock(doc *parser.Document, i int) bool {
	return s.chatBlockStream(doc, i, func() bool { return false })
}

func (s *Store) chatBlockStream(doc *parser.Document, i int, streaming func() bool) bool {
	b := doc.Block(i)
	if b.Kind == parser.Table {
		s.chatTable(doc, i, streaming, nil)
		return true
	}
	if b.Kind != parser.Paragraph && b.Kind != parser.HTMLBlock {
		return false
	}
	root := s.workspace.Peek().Project.Path
	raw := strings.TrimSpace(doc.Source()[b.Start:b.End])
	if strings.HasPrefix(raw, "<") {
		if media, ok := parseChatMedia(raw, root); ok {
			s.chatPlayer(media)
			return true
		}
	}
	if b.Kind != parser.Paragraph {
		return false
	}
	in := doc.Inlines(i)
	if name, ok := singleFileLink(in, root); ok {
		s.chatFileCard(name)
		return true
	}
	var images []parser.Inline
	for k := 0; k < len(in); k = in[k].Next {
		item := in[k]
		if item.Kind == parser.SoftBreak || item.Kind == parser.LineBreak || item.Kind == parser.Text && strings.TrimSpace(item.Text) == "" {
			continue
		}
		if item.Kind == parser.Link && k+1 < len(in) && in[k+1].Kind == parser.Image && item.Next == in[k+1].Next {
			k++
			item = in[k]
		}
		if item.Kind != parser.Image || item.Pending {
			return false
		}
		item.Text = parser.PlainText(in[k+1 : item.Next])
		images = append(images, item)
	}
	for _, img := range images {
		s.chatImage(img, root)
	}
	return len(images) > 0
}

func (s *Store) chatImage(img parser.Inline, root string) {
	ref, ok := chatMediaReference(img.Dest, root)
	embedded := strings.HasPrefix(img.Dest, "data:image/")
	if !embedded && (!ok || ref.remote != "") {
		hint := "图片路径不在当前项目内"
		if ref.remote != "" {
			hint = "外部图片未自动加载"
		}
		ui.Text(firstOf(img.Text, "图片")+" · "+hint).Style(st.TextColor(kit.Tertiary), st.FontSize(12))
		return
	}
	project := s.project.Peek()
	label := firstOf(img.Text, "图片")
	if img.Text == "" && ref.path != "" {
		label = path.Base(ref.path)
	}
	attempt := ui.NewSignal(0)
	fileName := imageFileName(img.Dest, ref.path, label)
	ui.DynamicOn(attempt.Get, func(n int) {
		var initial ui.ImageSource
		initialFailure := ""
		rawData := ""
		if embedded {
			if src := dataImage(img.Dest); src != nil {
				initial = src
				rawData = img.Dest
			} else {
				initialFailure = "无法解码内嵌图片"
			}
		}
		source := ui.NewSignal(initial)
		raw := ui.NewSignal(rawData)
		failed := ui.NewSignal(initialFailure)
		if !embedded {
			s.client.Invoke(func(data string, err error) {
				if err != nil {
					failed.Set(err.Error())
					return
				}
				if src := dataImage(data); src != nil {
					raw.Set(data)
					source.Set(src)
				} else {
					failed.Set("图片不存在、过大或格式不支持")
				}
			}, "readInlineImage", project, ref.path, false)
		}
		ui.Dynamic(func() {
			src := source.Get()
			if src == nil {
				if why := failed.Get(); why != "" {
					ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
						ui.Text(label+" · "+why).Role(ui.RoleAlert).Style(kit.Grow, st.TextColor(kit.Red), st.FontSize(12))
						if !embedded {
							kit.FilledIconButton("refresh", 28, 14, "重新加载图片", func() { attempt.Set(n + 1) })
						}
					})
				} else {
					ui.Spinner().Style(st.Size(16))
				}
				return
			}
			open, zoom, rotation := ui.NewSignal(false), ui.NewSignal(100), ui.NewSignal(0)
			w, h := ui.ImageSize(src)
			ui.ButtonBase().Label("预览图片 "+label).Tooltip(firstOf(img.Title, label)).OnClick(func() { open.Set(true) }).Style(st.AlignSelf(st.Start), st.Width(max(32, w)), st.MaxWidth(st.Fill), st.MinHeight(32), st.MaxHeight(360), st.AspectRatio(max(1, w)/max(1, h)), st.Radius(8), st.Overflow(st.Clip), kit.FocusRing).Children(func() {
				ui.Image(source.Get).Fit(ui.Contain).Style(st.Width(st.Fill), st.Height(st.Fill))
			})
			kit.Dialog(open, 960, label, nil, func() {
				kit.Header(label, func() { open.Set(false) })
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(8, 12), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border)).Children(func() {
					kit.FilledIconButton("minus", 26, 14, "缩小图片", func() { zoom.Set(max(25, zoom.Peek()-25)) }).Disabled(func() bool { return zoom.Get() <= 25 })
					ui.Text(func() string { return fmt.Sprintf("%d%%", zoom.Get()) }).Style(kit.Font(12), st.TextColor(kit.Secondary), st.MinWidth(44), st.TextAlign(st.Center), kit.Tabular)
					kit.FilledIconButton("add", 26, 14, "放大图片", func() { zoom.Set(min(400, zoom.Peek()+25)) }).Disabled(func() bool { return zoom.Get() >= 400 })
					kit.FilledIconButton("expand", 26, 14, "适应窗口", func() { zoom.Set(100); rotation.Set(0) })
					kit.FilledIconButton("undo", 26, 14, "向左旋转图片", func() { rotation.Set(rotation.Peek() - 90) })
					kit.FilledIconButton("redo", 26, 14, "向右旋转图片", func() { rotation.Set(rotation.Peek() + 90) })
					ui.Spacer()
					ui.Show(func() bool { return raw.Get() != "" }, func() {
						kit.FilledIconButton("download", 26, 14, "下载图片", func() { s.saveInlineImage(fileName, label, raw.Peek()) })
					})
				})
				size := ui.Current().Size()
				ui.Column().Style(st.Width(st.Fill), st.Height(func() float32 { return size.Get().Height * .72 }), st.Background(kit.Code), st.Align(st.Center), st.Justify(st.Center), st.Overflow(st.Scroll)).Children(func() {
					scale := func() float32 { return float32(zoom.Get()) / 100 }
					ui.Image(source.Get).Fit(ui.Contain).Style(st.Width(func() float32 { return max(24, w*scale()) }), st.Height(func() float32 { return max(16, h*scale()) }), st.Rotate(func() float32 { return float32(rotation.Get()) }))
				})
			})
		})
	})
}

func imageFileName(src, refPath, label string) string {
	if refPath != "" {
		return path.Base(refPath)
	}
	ext := ".png"
	switch {
	case strings.HasPrefix(src, "data:image/svg"):
		ext = ".svg"
	case strings.HasPrefix(src, "data:image/jpeg"):
		ext = ".jpg"
	case strings.HasPrefix(src, "data:image/gif"):
		ext = ".gif"
	case strings.HasPrefix(src, "data:image/webp"):
		ext = ".webp"
	}
	name := strings.TrimSpace(label)
	if name == "" {
		name = "image"
	}
	if strings.EqualFold(path.Ext(name), ext) {
		return name
	}
	return name + ext
}

// saveInlineImage 把已读取的 data URL 解码后交给系统保存面板。
func (s *Store) saveInlineImage(name, label, src string) {
	if name == "" {
		name = "image.png"
	}
	if label == "" {
		label = "图片"
	}
	body, err := json.Marshal(params{
		"title": "保存图片", "defaultPath": name,
		"filters": []params{{"name": label, "extensions": []string{strings.TrimPrefix(path.Ext(name), ".")}}},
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
		_, encoded, found := strings.Cut(src, ",")
		if !found {
			s.warn("图片数据无效")
			return
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			s.warn("图片数据无效")
			return
		}
		if err := os.WriteFile(target, data, 0o600); err != nil {
			s.warn("保存图片失败：" + err.Error())
			return
		}
		s.tell("图片已保存")
	})
}

func (s *Store) chatPlayer(media chatMedia) {
	if len(media.sources) == 0 {
		ui.Text("没有可播放的媒体地址").Role(ui.RoleAlert).Style(st.TextColor(kit.Red))
		return
	}
	project := s.project.Peek()
	box := ui.Column().Style(st.Width(st.Fill), st.Padding(8), st.Gap(6), st.Background(kit.Soft), st.Radius(10), st.FontSize(12))
	box.Children(func() {
		visible := box.InView(ui.InViewOptions{})
		for _, ref := range media.sources {
			name, play := path.Base(ref.path), "播放视频"
			if media.kind == "audio" {
				play = "播放音频"
			}
			if ref.remote != "" {
				name = ref.remote
				play += "（联网）"
			}
			attempt := ui.NewSignal(0)
			ui.Watch(visible.Get, func(shown, _ bool) {
				if !shown {
					attempt.Set(0)
				}
			})
			ui.DynamicOn(attempt.Get, func(n int) {
				next := func() { attempt.Set(n + 1) }
				if n == 0 {
					ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
						kit.FilledIconButton("play", 28, 14, play, next)
						kit.Ellipsis(name).Style(kit.Grow)
					})
					return
				}
				alive := true
				player := ui.NewSignal[*ui.VideoPlayer](nil)
				failure := ui.NewSignal("")
				ui.OnCleanup(func() {
					alive = false
					if p := player.Peek(); p != nil {
						p.Close()
					}
				})
				start := func(address string) {
					if !alive {
						return
					}
					p, err := video.OpenURL(address)
					if err != nil {
						failure.Set(err.Error())
						return
					}
					p.SetLoop(media.loop).SetMuted(media.muted)
					player.Set(p)
				}
				if ref.remote != "" {
					start(ref.remote)
				} else {
					s.client.Invoke(func(a mediaAddress, err error) {
						if !alive {
							return
						}
						if err != nil {
							failure.Set(err.Error())
							return
						}
						if !a.playable(media.kind) {
							failure.Set("媒体类型或播放地址不匹配")
							return
						}
						start(a.URL)
					}, "getWorkspaceMediaUrl", project, ref.path)
				}
				ui.Dynamic(func() {
					p, why := player.Get(), failure.Get()
					if p != nil && p.Err() != nil {
						why = "系统播放器无法解码这份媒体"
					}
					switch {
					case why != "":
						ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
							ui.Text(why).Role(ui.RoleAlert).Style(kit.Grow, st.TextColor(kit.Red))
							kit.FilledIconButton("refresh", 28, 14, "重试播放", next)
						})
					case p == nil:
						ui.Spinner().Style(st.Size(16))
					default:
						mediaControls(p, media.kind, name)
					}
				})
			})
		}
	})
}

func mediaControls(p *ui.VideoPlayer, kind, name string) {
	height := float32(1)
	if kind == "video" {
		height = 240
	}
	ui.Video(p).Fit(ui.Contain).Style(st.Width(st.Fill), st.Height(height))
	ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
		ui.Show(p.IsPlaying, func() { kit.FilledIconButton("pause", 28, 14, "暂停播放", p.Pause) }, func() { kit.FilledIconButton("play", 28, 14, "继续播放", p.Play) })
		kit.Ellipsis(name).Style(kit.Grow)
		stamp := func(d time.Duration) string { return fmt.Sprintf("%d:%02d", int(d/time.Minute), int(d/time.Second)%60) }
		ui.Text(func() string { return stamp(p.Position()) + " / " + stamp(p.Duration()) }).Style(st.FontSize(11), st.TextColor(kit.Secondary))
		muted := ui.NewSignal(p.Muted())
		ui.Show(muted, func() {
			kit.FilledIconButton("volume-off", 28, 14, "取消静音", func() { p.SetMuted(false); muted.Set(false) })
		}, func() { kit.FilledIconButton("volume", 28, 14, "静音", func() { p.SetMuted(true); muted.Set(true) }) })
	})
	ui.Show(func() bool { return p.Duration() > 0 }, func() {
		elapsed := ui.NewSignal(float64(0))
		ui.Watch(p.Position, func(now, _ time.Duration) { elapsed.Set(float64(now) / float64(ui.Untrack(p.Duration))) })
		ui.Slider(elapsed, 0, 1).Label("播放进度").Style(st.Width(st.Fill)).OnChange(func() { p.Seek(time.Duration(elapsed.Peek() * float64(ui.Untrack(p.Duration)))) })
	})
}
