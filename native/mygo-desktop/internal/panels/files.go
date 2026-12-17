package panels

import (
	"encoding/base64"
	"fmt"
	"path"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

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
	Image             ui.ImageSource `json:"-"`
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
	if f.dirs[name] != nil && !refresh {
		return
	}
	d := &directory{loading: true}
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
			if result.Path == "" {
				result.Path = name
			}
			f.selected.Set(&result)
			return
		}
		if result.Path == "" {
			result.Path = name
		}
		if imagePath(name) {
			f.p.shell.Client.Invoke(func(source string, imageErr error) {
				if f.selected.Peek() != request || f.p.scope.Peek().files != f {
					return
				}
				if imageErr != nil {
					result.failure = imageErr.Error()
				} else if image := decodeDataImage(source); image != nil {
					result.Image = image
					result.Binary = false
				} else if result.failure == "" {
					result.failure = "无法显示这张图片，可以使用上方按钮在系统应用中打开。"
				}
				f.selected.Set(&result)
			}, "readInlineImage", f.project, name, false)
			return
		}
		f.selected.Set(&result)
	}, "readWorkspaceFile", f.project, name)
}

func imagePath(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".avif", ".bmp", ".gif", ".ico", ".jpeg", ".jpg", ".png", ".svg", ".webp":
		return true
	}
	return false
}

func decodeDataImage(url string) ui.ImageSource {
	head, body, found := strings.Cut(url, ";base64,")
	if !found || !strings.HasPrefix(head, "data:image/") {
		return nil
	}
	data, err := base64.StdEncoding.DecodeString(body)
	if err != nil {
		return nil
	}
	if strings.HasPrefix(head, "data:image/svg") {
		if svg, err := ui.ParseSVG(data); err == nil {
			return svg
		}
		return nil
	}
	if bitmap, err := ui.DecodeBitmap(data); err == nil {
		return bitmap
	}
	return nil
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
func (f *files) runHTML(name string) {
	f.p.shell.Client.Invoke(func(url string, err error) {
		if err != nil {
			f.p.shell.Fail(err)
			return
		}
		if url != "" {
			f.p.OpenBrowser(url)
		}
	}, "htmlPreviewUrl", f.project, name)
}

func (f *files) document(file *preview) {
	closeFile := func() { f.selected.Set(nil); f.hideTree.Set(false) }
	refresh := func() { f.preview(file.Path, true) }
	ext := strings.ToLower(path.Ext(file.Path))
	html := ext == ".html" || ext == ".htm"
	toolbar(func() {
		ui.Show(f.narrow, func() { toolButton("arrow-left", 24, 14, "返回文件列表", closeFile) })
		ui.Text(file.Path).Tooltip(file.Path).TruncateStart().Style(kit.Grow, st.SingleLine(true))
		if html && !file.loading && file.failure == "" {
			toolButton("play", 24, 14, "运行页面", func() { f.runHTML(file.Path) })
		}
		if !file.loading && file.failure == "" {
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
	switch {
	case file.loading:
		progress("正在读取文件…")
	case file.failure != "":
		errorBox(file.failure, "重试读取", refresh)
	case file.Image != nil:
		ui.Box().Style(rest, st.Align(st.Center), st.Justify(st.Center), st.Padding(12), st.Background(kit.Soft)).Children(func() {
			ui.Image(func() ui.ImageSource { return file.Image }).Style(st.Width(st.Fill), st.Height(st.Fill), st.MinHeight(0))
		})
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
