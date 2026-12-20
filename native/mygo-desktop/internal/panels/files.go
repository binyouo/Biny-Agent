package panels

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"path"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/video"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type fileEntry struct{ Name, Path, Kind string }
type directory struct {
	Entries []fileEntry
	loading bool
	failure string
}
type preview struct {
	Path, Content     string
	Bytes             int64
	Binary, Truncated bool
	loading           bool
	failure           string
}

type fileMediaAddress struct{ URL, MimeType string }

func (a fileMediaAddress) playable(kind string) bool {
	u, err := url.Parse(a.URL)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Port() == "" {
		return false
	}
	host := u.Hostname()
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return false
	}
	return strings.HasPrefix(a.MimeType, kind+"/")
}

func fileImageExt(ext string) bool {
	switch strings.ToLower(strings.TrimPrefix(ext, ".")) {
	case "avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp":
		return true
	}
	return false
}

func fileMediaKind(name string) string {
	switch strings.ToLower(strings.TrimPrefix(path.Ext(name), ".")) {
	case "mp4", "webm", "mov", "avi", "mkv", "m4v", "ogv", "mpeg", "mpg":
		return "video"
	case "mp3", "wav", "ogg", "oga", "flac", "aac", "m4a", "wma", "aif", "aiff", "opus":
		return "audio"
	}
	return ""
}

func decodeFileImage(data string) ui.ImageSource {
	head, body, ok := strings.Cut(data, ";base64,")
	if !ok || !strings.HasPrefix(head, "data:image/") {
		return nil
	}
	value, err := base64.StdEncoding.DecodeString(body)
	if err != nil {
		return nil
	}
	if strings.HasPrefix(head, "data:image/svg") {
		if svg, err := ui.ParseSVG(value); err == nil {
			return svg
		}
		return nil
	}
	if bitmap, err := ui.DecodeBitmap(value); err == nil {
		return bitmap
	}
	return nil
}

func fileLocation(name string) string {
	normalized := strings.ReplaceAll(name, "\\", "/")
	if strings.HasPrefix(normalized, "/tmp/") || strings.HasPrefix(normalized, "/var/tmp/") ||
		strings.HasPrefix(normalized, "/var/folders/") || strings.HasPrefix(normalized, "/private/var/folders/") ||
		strings.Contains(normalized, "/AppData/Local/Temp/") {
		return "临时"
	}
	for _, marker := range []string{"/.config/", "/.biny/", "/Library/Application Support/", "/AppData/Roaming/"} {
		if strings.Contains(normalized, marker) {
			return "全局"
		}
	}
	if !strings.HasPrefix(normalized, "/") && !strings.HasPrefix(normalized, "../") && !(len(normalized) > 2 && normalized[1] == ':' && normalized[2] == '/') {
		return "项目"
	}
	return ""
}

type files struct {
	p                        *Panels
	project                  string
	dirs                     map[string]*directory
	revision                 *ui.Signal[int]
	expanded                 *ui.Set[string]
	selected                 *ui.Signal[*preview]
	filter, hidden, hideTree *ui.Signal[bool]
	query                    *ui.Signal[string]
	treeWidth                *ui.Signal[float32]
}

func newFiles(p *Panels, s *scope) *files {
	return &files{p: p, project: s.project, dirs: map[string]*directory{}, revision: ui.NewSignal(0), expanded: ui.NewSet[string](), selected: ui.NewSignal[*preview](nil), filter: ui.NewSignal(false), hidden: ui.NewSignal(false), hideTree: ui.NewSignal(false), query: ui.NewSignal(""), treeWidth: ui.NewSignal[float32](200)}
}
func (f *files) load() { f.readDir(".", false) }
func (f *files) readDir(name string, refresh bool) {
	prev := f.dirs[name]
	if prev != nil && !refresh {
		return
	}
	d := &directory{loading: true}
	if prev != nil {
		// 刷新时保留旧条目，避免整棵文件树塌成“正在读取目录…”。
		d.Entries = prev.Entries
	}
	f.dirs[name] = d
	f.revision.Set(f.revision.Peek() + 1)
	f.p.shell.Client.Invoke(func(result directory, err error) {
		if f.dirs[name] != d || f.p.scope.Peek().files != f {
			return
		}
		d.loading = false
		if err != nil {
			d.failure = err.Error()
		} else {
			d.Entries = result.Entries
		}
		f.revision.Set(f.revision.Peek() + 1)
	}, "listWorkspaceDirectory", f.project, name)
}
func (f *files) refresh() {
	for name := range f.dirs {
		if name == "." || f.expanded.PeekHas(name) {
			f.readDir(name, true)
		} else {
			delete(f.dirs, name)
		}
	}
	if current := f.selected.Peek(); current != nil {
		f.preview(current.Path, true)
	}
}
func (f *files) abandonLoading() {
	if cur := f.selected.Peek(); cur != nil && cur.loading {
		f.selected.Set(nil)
	}
}
func (f *files) preview(name string, refresh bool) {
	if current := f.selected.Peek(); !refresh && current != nil && current.Path == name && current.failure == "" {
		return
	}
	request := &preview{Path: name, loading: true}
	f.selected.Set(request)
	f.p.shell.Client.Invoke(func(result preview, err error) {
		if f.selected.Peek() != request || f.p.scope.Peek().files != f {
			return
		}
		if err != nil {
			result.failure = err.Error()
		}
		if result.Path == "" {
			result.Path = name
		}
		f.selected.Set(&result)
	}, "readWorkspaceFile", f.project, name)
}
func (f *files) toggle(name string) {
	if f.expanded.PeekHas(name) {
		f.expanded.Delete(name)
		return
	}
	f.expanded.Add(name)
	f.readDir(name, false)
}
func (f *files) narrow() bool { return f.p.Width() < 520 }
func (f *files) view() {
	tree := func() bool { return f.selected.Get() == nil || !f.narrow() && !f.hideTree.Get() }
	split := func() bool { return tree() && !f.narrow() }
	ui.Row().Style(fill).Children(func() {
		ui.Show(tree, func() {
			ui.Column().Style(st.Height(st.Fill), st.MinWidth(0), st.Width(func() float32 {
				if f.narrow() {
					return f.p.Width() - 1
				}
				return min(f.treeWidth.Get(), f.p.Width()-160)
			}), st.NoShrink(true)).Children(f.tree)
		})
		ui.Show(split, f.splitter)
		ui.Show(func() bool { return !f.narrow() || f.selected.Get() != nil }, func() {
			ui.Column().Style(kit.Grow, st.Height(st.Fill), st.Overflow(st.Clip)).Children(func() {
				ui.DynamicOn(f.selected.Get, func(file *preview) {
					if file == nil {
						emptyState("file", "选择要预览的文件", "从左侧文件树选择文件。", nil)
						return
					}
					f.document(file)
				})
			})
		})
	})
}
func (f *files) splitter() {
	var start, width float32
	dragging := false
	set := func(w float32) { f.treeWidth.Set(min(400, max(120, w), ui.Untrack(f.p.Width)-160)) }
	ui.Box().Role(ui.RoleSplitter).Label("调整文件树宽度").Orientation(ui.Vertical).Focusable().Style(st.Width(4), st.Height(st.Fill), st.NoShrink(true), st.BorderWidth(0, 0, 0, 1), st.BorderColor(kit.Border), st.Cursor(st.CursorResizeColumn), st.Hover(st.Background(kit.Accent))).OnPointer(func(e ui.PointerEvent) {
		switch e.Kind {
		case ui.PointerPress:
			if e.Button == 0 {
				dragging, start, width = true, e.Window.X, f.treeWidth.Peek()
			}
		case ui.PointerMove:
			if dragging {
				set(width + e.Window.X - start)
			}
		case ui.PointerRelease, ui.PointerCancel:
			dragging = false
		}
	}).OnKey(func(e ui.KeyEvent) bool {
		switch e.Key {
		case ui.KeyLeft:
			set(f.treeWidth.Peek() - 16)
		case ui.KeyRight:
			set(f.treeWidth.Peek() + 16)
		default:
			return false
		}
		return true
	})
}

type treeRow struct {
	fileEntry
	depth   int
	message string
	retry   bool
}

// 展开只读取当前目录，按可见行虚拟化，避免把大项目的所有文件同时挂到窗口。
func (f *files) visible() []treeRow {
	f.revision.Get()
	query := strings.ToLower(strings.TrimSpace(f.query.Get()))
	hidden := f.hidden.Get()
	var items []treeRow
	var walk func(string, int)
	walk = func(name string, depth int) {
		d := f.dirs[name]
		status := func(text string, retry bool) {
			items = append(items, treeRow{fileEntry: fileEntry{Path: name, Kind: "state"}, depth: depth, message: text, retry: retry})
		}
		if d == nil || d.loading {
			status("正在读取目录…", false)
			return
		}
		if d.failure != "" {
			status(d.failure+" · 重试", true)
			return
		}
		before := len(items)
		for _, e := range d.Entries {
			if !hidden && strings.HasPrefix(e.Name, ".") || e.Kind != "directory" && !strings.Contains(strings.ToLower(e.Path), query) {
				continue
			}
			items = append(items, treeRow{fileEntry: e, depth: depth})
			if e.Kind == "directory" && f.expanded.Has(e.Path) {
				walk(e.Path, depth+1)
			}
		}
		if len(items) == before {
			if query != "" {
				status("没有匹配文件", false)
			} else {
				status("目录为空", false)
			}
		}
	}
	walk(".", 0)
	return items
}
func (f *files) tree() {
	toggleFilter := func() { f.filter.Set(!f.filter.Peek()); f.query.Set("") }
	toolbar(func() {
		ui.Show(func() bool { return f.narrow() || f.treeWidth.Get() >= 180 }, func() { ui.Text("文件").Style(kit.Grow, st.NoWrap(true)) })
		pressed(toolButton("search", 22, 14, "筛选文件", toggleFilter), f.filter.Get)
		ui.Show(f.hidden, func() { toolButton("eye", 22, 14, "隐藏点文件", func() { f.hidden.Set(false) }) }, func() { toolButton("eye-off", 22, 14, "显示隐藏文件", func() { f.hidden.Set(true) }) })
		toolButton("fold", 22, 14, "折叠所有目录", func() { f.expanded.Clear() })
		toolButton("refresh", 22, 14, "刷新文件", f.refresh)
	}).Style(st.Gap(2), st.Padding(4, 6))
	ui.Show(f.filter, func() {
		toolbar(func() {
			ui.TextInput(f.query).Label("按名称筛选文件").Placeholder("筛选文件…").AutoFocus().Style(kit.Grow, text12).OnKey(func(e ui.KeyEvent) bool {
				if e.Key == ui.KeyEscape {
					toggleFilter()
					return true
				}
				return false
			})
			toolButton("close", 20, 12, "清除筛选", func() { f.query.Set("") })
		})
	})
	ui.List(f.visible, func(row treeRow) treeRow { return row }, func(row treeRow, _ ui.ListRow) {
		if row.message != "" {
			if row.retry {
				plainButton(row.message, func() { f.readDir(row.Path, true) }).Style(st.TextColor(kit.Red))
			} else {
				ui.Text(row.message).Style(text12, st.PaddingLeft(10), st.TextColor(kit.Tertiary))
			}
			return
		}
		dir := row.Kind == "directory"
		active := func() bool { return f.selected.Get() != nil && f.selected.Get().Path == row.Path }
		open := func() bool { return f.expanded.Has(row.Path) }
		el := ui.ButtonBase().Label(row.Path).Tooltip(row.Path).FocusRing(false).OnClick(func() {
			if dir {
				f.toggle(row.Path)
			} else {
				f.p.PreviewFile(row.Path)
			}
		}).Style(st.Width(st.Fill), st.Height(28), st.Direction(st.Horizontal), st.Padding(0, 6, 0, float32(6+16*row.depth)), st.Gap(5), st.Align(st.Center), st.Radius(6), hoverFill, kit.FocusRing, st.When(active, st.Background(kit.Selected), st.TextColor(kit.Accent)))
		if dir {
			el.Expanded(open).OnKey(func(e ui.KeyEvent) bool {
				if e.Key == ui.KeyRight && !f.expanded.PeekHas(row.Path) || e.Key == ui.KeyLeft && f.expanded.PeekHas(row.Path) {
					f.toggle(row.Path)
					return true
				}
				return false
			})
		}
		el.Children(func() {
			if dir {
				kit.Disclosure(ui.NewMemo(open))
				kit.Icon("folder", 15).Style(st.TextColor(kit.Secondary))
			} else {
				ui.Box().Style(st.Width(13), st.NoShrink(true))
				kit.FileMarker(row.Name)
			}
			ui.Text(row.Name).TruncateMiddle().Style(kit.Grow, st.SingleLine(true), text12)
		})
	}).Label("工作区文件").RowHeight(28).RowStyle(st.Of(st.Width(st.Fill), st.Padding(0, 4), st.Align(st.Center))).Style(rest, st.Padding(5, 0))
}
func (f *files) runHtml(name string) {
	f.p.shell.Client.Invoke(func(result struct{ URL string }, err error) {
		if err != nil {
			f.p.shell.Fail(err)
			return
		}
		if result.URL == "" {
			f.p.shell.Fail(fmt.Errorf("没有可运行的 HTML 预览地址"))
			return
		}
		if f.p.scope.Peek().project != f.project {
			return
		}
		f.p.browser.action(f.project, map[string]any{"type": "new", "url": result.URL})
		f.p.Show(Browser)
	}, "htmlPreviewUrl", f.project, name)
}

func (f *files) imageDocument(file *preview) {
	ext := strings.ToUpper(strings.TrimPrefix(path.Ext(file.Path), "."))
	attempt := ui.NewSignal(0)
	ui.DynamicOn(attempt.Get, func(n int) {
		source := ui.NewSignal[ui.ImageSource](nil)
		failure := ui.NewSignal("")
		f.p.shell.Client.Invoke(func(data string, err error) {
			if err != nil {
				failure.Set(err.Error())
				return
			}
			if src := decodeFileImage(data); src != nil {
				source.Set(src)
			} else {
				failure.Set("图片无法内联预览，请使用系统应用打开。")
			}
		}, "readInlineImage", f.project, file.Path, false)
		fit := ui.NewSignal(true)
		zoom := ui.NewSignal(100)
		rotation := ui.NewSignal(0)
		ui.Dynamic(func() {
			src := source.Get()
			why := failure.Get()
			toolbar(func() {
				ui.Text(ext).Style(kit.Font(11), st.TextColor(kit.Tertiary))
				if src != nil {
					w, h := ui.ImageSize(src)
					ui.Text(fmt.Sprintf("%d × %d", int(w), int(h))).Style(kit.Font(11), st.TextColor(kit.Tertiary), kit.Tabular)
					toolButton("minus", 24, 14, "缩小图片", func() { fit.Set(false); zoom.Update(func(v int) int { return max(25, int(float32(v)/1.25)) }) }).Disabled(func() bool { return !fit.Get() && zoom.Get() <= 25 })
					ui.Text(func() string { return fmt.Sprintf("%d%%", zoom.Get()) }).Style(kit.Font(11), st.TextColor(kit.Secondary), kit.Tabular)
					toolButton("add", 24, 14, "放大图片", func() { fit.Set(false); zoom.Update(func(v int) int { return min(400, int(float32(v)*1.25)) }) }).Disabled(func() bool { return !fit.Get() && zoom.Get() >= 400 })
					toolButton("undo", 24, 14, "向左旋转图片", func() { rotation.Update(func(v int) int { return v - 90 }) })
					toolButton("redo", 24, 14, "向右旋转图片", func() { rotation.Update(func(v int) int { return v + 90 }) })
					toolButton("expand", 24, 14, "适应窗口", func() { fit.Set(true); zoom.Set(100); rotation.Set(0) })
				}
			})
			switch {
			case why != "":
				errorBox(why, "重试读取图片", func() { attempt.Set(attempt.Peek() + 1) })
			case src == nil:
				progress("正在读取图片…")
			default:
				w, h := ui.ImageSize(src)
				scale := func() float32 { return float32(zoom.Get()) / 100 }
				swapped := func() bool {
					deg := rotation.Get() % 180
					return deg == 90 || deg == -90
				}
				ui.Box().Style(kit.Grow, st.MinHeight(0), st.Width(st.Fill), st.Overflow(st.Scroll), st.Background(kit.Code), st.Align(st.Center), st.Justify(st.Center)).Children(func() {
					ui.Show(fit.Get, func() {
						ui.Image(func() ui.ImageSource { return src }).Fit(ui.Contain).Style(
							st.MaxWidth(st.Percent(100)), st.MaxHeight(st.Percent(100)), st.Width(st.Fill), st.Height(st.Fill),
							st.Rotate(func() float32 { return float32(rotation.Get()) }),
						)
					}, func() {
						ui.Image(func() ui.ImageSource { return src }).Fit(ui.Contain).Style(
							st.Width(func() float32 {
								if swapped() {
									return max(24, h*scale())
								}
								return max(24, w*scale())
							}),
							st.Height(func() float32 {
								if swapped() {
									return max(16, w*scale())
								}
								return max(16, h*scale())
							}),
							st.Rotate(func() float32 { return float32(rotation.Get()) }),
						)
					})
				})
			}
		})
	})
}

func (f *files) mediaDocument(file *preview, kind string) {
	attempt := ui.NewSignal(0)
	ui.DynamicOn(attempt.Get, func(n int) {
		address := ui.NewSignal(fileMediaAddress{})
		loaded := ui.NewSignal(false)
		failure := ui.NewSignal("")
		player := ui.NewSignal[*ui.VideoPlayer](nil)
		playFailure := ui.NewSignal("")
		ui.OnCleanup(func() {
			if p := player.Peek(); p != nil {
				p.Close()
			}
		})
		f.p.shell.Client.Invoke(func(a fileMediaAddress, err error) {
			loaded.Set(true)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			if !a.playable(kind) {
				failure.Set("媒体类型或播放地址不匹配")
				return
			}
			address.Set(a)
		}, "getWorkspaceMediaUrl", f.project, file.Path)
		open := func() {
			if p := player.Peek(); p != nil {
				p.Play()
				return
			}
			a := address.Peek()
			if a.URL == "" {
				return
			}
			p, err := video.OpenURL(a.URL)
			if err != nil {
				playFailure.Set(err.Error())
				return
			}
			player.Set(p)
			p.Play()
		}
		ui.Dynamic(func() {
			if why := failure.Get(); why != "" {
				errorBox(why, "重试媒体预览", func() { attempt.Set(attempt.Peek() + 1) })
				return
			}
			if !loaded.Get() || address.Get().URL == "" {
				progress("正在读取媒体…")
				return
			}
			if err := playFailure.Get(); err != "" {
				errorBox(err, "重试媒体预览", func() { attempt.Set(attempt.Peek() + 1) })
				return
			}
			p := player.Get()
			if p == nil {
				ui.Column().Style(st.Grow(1), st.MinHeight(0), st.Align(st.Center), st.Justify(st.Center), st.Gap(12)).Children(func() {
					kit.Icon("play", 28).Style(st.TextColor(kit.Tertiary))
					play := "播放视频"
					if kind == "audio" {
						play = "播放音频"
					}
					kit.Button(play, open)
					ui.Text(path.Base(file.Path)).Style(text12, st.TextColor(kit.Secondary))
				})
				return
			}
			ui.Box().Style(kit.Grow, st.MinHeight(0), st.Width(st.Fill), st.Padding(12), st.Gap(8)).Children(func() {
				ui.Show(func() bool { return p.Err() != nil }, func() {
					errorBox("系统播放器无法解码这份媒体", "重试媒体预览", func() { attempt.Set(attempt.Peek() + 1) })
				}, func() { fileMediaControls(p, kind, path.Base(file.Path)) })
			})
		})
	})
}

func fileMediaControls(p *ui.VideoPlayer, kind, name string) {
	height := float32(1)
	if kind == "video" {
		height = 260
	}
	ui.Video(p).Fit(ui.Contain).Style(st.Width(st.Fill), st.Height(height))
	ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
		ui.Show(p.IsPlaying, func() { kit.FilledIconButton("pause", 28, 14, "暂停播放", p.Pause) }, func() { kit.FilledIconButton("play", 28, 14, "继续播放", p.Play) })
		kit.Ellipsis(name).Style(kit.Grow)
		stamp := func(d time.Duration) string { return fmt.Sprintf("%d:%02d", int(d/time.Minute), int(d/time.Second)%60) }
		ui.Text(func() string { return stamp(p.Position()) + " / " + stamp(p.Duration()) }).Style(st.FontSize(11), st.TextColor(kit.Secondary), kit.Tabular)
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

func (f *files) document(file *preview) {
	closeFile := func() { f.selected.Set(nil); f.hideTree.Set(false) }
	refresh := func() { f.preview(file.Path, true) }
	toolbar(func() {
		ui.Show(f.narrow, func() { toolButton("arrow-left", 24, 14, "返回文件列表", closeFile) })
		ui.Text(file.Path).Tooltip(file.Path).TruncateStart().Style(kit.Grow, st.SingleLine(true))
		if !file.loading && file.failure == "" {
			ext := strings.ToLower(path.Ext(file.Path))
			if ext == ".html" || ext == ".htm" {
				textButton("globe", "运行页面", 24, func() { f.runHtml(file.Path) })
			}
			toolButton("external", 24, 14, "使用系统应用打开", func() { f.p.shell.Client.Run(f.p.shell.Fail, "openWorkspaceFile", f.project, file.Path) })
		}
		toolButton("refresh", 24, 14, "重新读取", refresh)
		ui.Show(func() bool { return !f.narrow() }, func() {
			toolButton("folder-panel", 24, 14, func() string {
				if f.hideTree.Get() {
					return "显示文件树"
				}
				return "隐藏文件树"
			}, func() { f.hideTree.Set(!f.hideTree.Peek()) })
		})
		toolButton("close", 24, 14, "关闭当前文件", closeFile)
	})
	ext := strings.ToLower(path.Ext(file.Path))
	switch {
	case file.loading:
		progress("正在读取文件…")
	case file.failure != "":
		errorBox(file.failure, "重试读取", refresh)
	case fileImageExt(ext):
		f.imageDocument(file)
	case fileMediaKind(file.Path) != "":
		f.mediaDocument(file, fileMediaKind(file.Path))
	case file.Binary:
		emptyState("file", "二进制文件", "可以使用上方按钮在系统应用中打开。", nil)
	case file.Content == "":
		emptyState("file", "空文件", "", nil)
	default:
		md := ext == ".md" || ext == ".markdown"
		source := ui.NewSignal(!md)
		toolbar(func() {
			if md {
				pressed(textButton("eye", "预览", 24, func() { source.Set(false) }), func() bool { return !source.Get() })
				pressed(textButton("code", "源码", 24, func() { source.Set(true) }), source.Get)
			}
			ui.Spacer()
			ui.Text(fmt.Sprintf("%d B", file.Bytes)).Style(text11, st.SingleLine(true))
			copyButton(24, 14, "复制文件内容", func() string { return file.Content })
		})
		if file.Truncated {
			ui.Text("文件过大，仅显示已读取的部分。").Style(st.Padding(8), text12, st.TextColor(kit.Amber))
		}
		ui.DynamicOn(source.Get, func(code bool) {
			if f.p.Document != nil {
				f.p.Document(file.Path, file.Content, !code)
				return
			}
			scroll(func() { ui.Text(file.Content).Selectable().PreserveSpaces().Style(mono, text12) })
		})
	}
}
