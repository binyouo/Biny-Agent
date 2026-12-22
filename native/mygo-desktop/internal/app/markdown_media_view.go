package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"slices"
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
			open := ui.NewSignal(false)
			w, h := ui.ImageSize(src)
			ui.ButtonBase().Label("预览图片 "+label).Tooltip(firstOf(img.Title, label)).OnClick(func() { open.Set(true) }).Style(st.AlignSelf(st.Start), st.Width(max(32, w)), st.MaxWidth(st.Fill), st.MinHeight(32), st.MaxHeight(360), st.AspectRatio(max(1, w)/max(1, h)), st.Radius(8), st.Overflow(st.Clip), kit.FocusRing).Children(func() {
				ui.Image(source.Get).Fit(ui.Contain).Style(st.Width(st.Fill), st.Height(st.Fill))
			})
			kit.Dialog(open, 960, label, nil, func() {
				kit.Header(label, func() { open.Set(false) })
				view := kit.NewImageView(src)
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(8, 12), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border)).Children(func() {
					view.Controls(26)
					ui.Spacer()
					ui.Show(func() bool { return raw.Get() != "" }, func() {
						kit.FilledIconButton("download", 26, 14, "下载图片", func() { s.saveInlineImage(fileName, label, raw.Peek()) })
					})
				})
				size := ui.Current().Size()
				view.Canvas(st.Height(func() float32 { return size.Get().Height * .72 }))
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
		name, play := media.sources[0].name(), "播放视频"
		if media.kind == "audio" {
			play = "播放音频"
		}
		if slices.ContainsFunc(media.sources, func(ref mediaReference) bool { return ref.remote != "" }) {
			play += "（联网）"
		}
		// 同一段媒体的多个地址是互相替代的格式，依次尝试，全部失败才报错。
		type attempt struct{ round, source int }
		current := ui.NewSignal(attempt{})
		ui.Watch(visible.Get, func(shown, _ bool) {
			if !shown {
				current.Set(attempt{})
			}
		})
		ui.DynamicOn(current.Get, func(now attempt) {
			next := func() { current.Set(attempt{round: now.round + 1}) }
			if now.round == 0 {
				poster := ui.NewSignal[ui.ImageSource](nil)
				if media.poster.path != "" {
					s.client.Invoke(func(data string, err error) {
						if src := dataImage(data); err == nil && src != nil {
							poster.Set(src)
						}
					}, "readInlineImage", project, media.poster.path, false)
				}
				media.posterView(poster)
				ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
					kit.FilledIconButton("play", 28, 14, play, next)
					kit.Ellipsis(name).Style(kit.Grow)
					if media.poster.remote != "" {
						s.remotePoster(media.poster.remote, poster)
					}
				})
				return
			}
			ref := media.sources[now.source]
			alive := true
			player := ui.NewSignal[*ui.VideoPlayer](nil)
			failure := ui.NewSignal("")
			ui.OnCleanup(func() {
				alive = false
				if p := player.Peek(); p != nil {
					p.Close()
				}
			})
			fail := func(why string) {
				if now.source+1 < len(media.sources) {
					current.Set(attempt{now.round, now.source + 1})
					return
				}
				failure.Set(why)
			}
			start := func(address string) {
				if !alive {
					return
				}
				p, err := video.OpenURL(address)
				if err != nil {
					fail(err.Error())
					return
				}
				p.SetLoop(media.loop).SetMuted(media.muted)
				player.Set(p)
			}
			ui.Watch(func() bool { p := player.Get(); return p != nil && p.Err() != nil }, func(broken, _ bool) {
				if broken {
					fail("系统播放器无法解码这份媒体")
				}
			})
			if ref.remote != "" {
				ui.OnCleanup(ui.Current().After(0, func() { start(ref.remote) }))
			} else {
				s.client.Invoke(func(a mediaAddress, err error) {
					switch {
					case !alive:
					case err != nil:
						fail(err.Error())
					case !a.playable(media.kind):
						fail("媒体类型或播放地址不匹配")
					default:
						start(a.URL)
					}
				}, "getWorkspaceMediaUrl", project, ref.path)
			}
			ui.Dynamic(func() {
				p, why := player.Get(), failure.Get()
				switch {
				case why != "":
					ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
						ui.Text(why).Role(ui.RoleAlert).Style(kit.Grow, st.TextColor(kit.Red))
						kit.FilledIconButton("refresh", 28, 14, "重试播放", next)
					})
				case p == nil:
					ui.Spinner().Style(st.Size(16))
				default:
					mediaControls(p, media, ref.name())
				}
			})
		})
	})
}

// remotePoster 点按后才下载封面。模型写出的地址不能自动发起请求。
func (s *Store) remotePoster(address string, poster *ui.Signal[ui.ImageSource]) {
	loading := ui.NewSignal(false)
	ctx, cancel := context.WithCancel(context.Background())
	ui.OnCleanup(cancel)
	ui.Show(func() bool { return poster.Get() == nil }, func() {
		kit.FilledIconButton("image", 28, 14, "加载封面（联网）", func() {
			loading.Set(true)
			go func() {
				src, err := downloadPoster(ctx, address)
				s.post(func() {
					if ctx.Err() != nil {
						return
					}
					loading.Set(false)
					if err != nil {
						s.warn("封面加载失败：" + err.Error())
						return
					}
					poster.Set(src)
				})
			}()
		}).Disabled(loading)
	})
}

const posterBytes = 12 << 20

func downloadPoster(ctx context.Context, address string) (ui.ImageSource, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, errors.New("地址无效")
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, errors.New("无法连接")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("服务器返回 %d", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, posterBytes+1))
	if err != nil {
		return nil, errors.New("下载中断")
	}
	if len(data) > posterBytes {
		return nil, errors.New("图片过大")
	}
	bitmap, err := ui.DecodeBitmapScaled(data, 1920)
	if err != nil {
		return nil, errors.New("图片格式不支持")
	}
	return bitmap, nil
}

// posterView 在播放前显示封面。没有封面时照常可以播放。
func (media chatMedia) posterView(poster *ui.Signal[ui.ImageSource]) {
	ui.Show(func() bool { return poster.Get() != nil }, func() {
		ui.Image(poster).Fit(ui.Contain).Label("视频封面").Style(st.Width(st.Fill), st.Height(func() float32 {
			w, h := ui.ImageSize(poster.Get())
			return media.frameHeight(w, h)
		}), st.Radius(6))
	})
}

// frameHeight 是画面高度。优先用声明的尺寸，其次用实际尺寸，都没有时用 240。
func (m chatMedia) frameHeight(w, h float32) float32 {
	switch {
	case m.kind != "video":
		return 1
	case m.height > 0:
		h = m.height
	case m.width > 0 && w > 0 && h > 0:
		h = m.width * h / w
	case h <= 0:
		h = 240
	}
	return min(480, max(80, h))
}

func mediaControls(p *ui.VideoPlayer, media chatMedia, name string) {
	ui.Video(p).Fit(ui.Contain).Style(st.Width(st.Fill), st.Height(func() float32 {
		w, h := 0, 0
		if p.Ready() {
			w, h = p.Size()
		}
		return media.frameHeight(float32(w), float32(h))
	}))
	ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
		ui.Show(p.IsPlaying, func() { kit.FilledIconButton("pause", 28, 14, "暂停播放", p.Pause) }, func() { kit.FilledIconButton("play", 28, 14, "继续播放", p.Play) })
		kit.Ellipsis(name).Style(kit.Grow)
		ui.Text(func() string { return kit.VideoTime(p.Position()) + " / " + kit.VideoTime(p.Duration()) }).Style(st.FontSize(11), st.TextColor(kit.Secondary))
		muted := ui.NewSignal(p.Muted())
		ui.Show(muted, func() {
			kit.FilledIconButton("volume-off", 28, 14, "取消静音", func() { p.SetMuted(false); muted.Set(false) })
		}, func() { kit.FilledIconButton("volume", 28, 14, "静音", func() { p.SetMuted(true); muted.Set(true) }) })
		if media.kind == "video" {
			kit.VideoFull(p, name)
		}
	})
	ui.Show(func() bool { return p.Duration() > 0 }, func() { kit.VideoSeek(p).Style(st.Width(st.Fill)) })
}
