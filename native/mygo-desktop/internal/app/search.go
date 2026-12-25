package app

import (
	"fmt"
	"encoding/json"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	recentSearchKey   = "biny.desktop.recent-searches"
	recentSearchLimit = 6
	fileIndexMaxAge   = 15 * time.Second
	fileMatchLimit    = 8
)

type searchItem struct {
	ID, Label, Detail, Group, Kind, Project, Target string
	// keywords 是显示文字之外也能命中的内容。
	keywords string
}

type workspaceFile struct {
	Path string `json:"path"`
	Name string `json:"name"`
}

// search 是「快速打开」：项目、任务和当前项目的文件。已加载的内容立即匹配，历史会话和文件随后补上。
type search struct {
	s     *Store
	open       *ui.Signal[bool]
	query      *ui.Signal[string]
	items      *ui.Signal[[]searchItem]
	selectedID *ui.Signal[string]
	seq        int

	older, files *ui.Signal[[]searchItem]
	// historyPartial、fileState 说明结果为什么可能不完整。
	historyPartial *ui.Signal[bool]
	fileState      *ui.Signal[string]
	index          []workspaceFile
	indexKey       string
	indexRead      time.Time
	indexPartial   bool
}

func newSearch(s *Store) *search {
	list := func() *ui.Signal[[]searchItem] { return ui.NewSignalFunc[[]searchItem](nil, slices.Equal) }
	return &search{s: s, open: ui.NewSignal(false), query: ui.NewSignal(""), items: list(), selectedID: ui.NewSignal(""), older: list(), files: list(), historyPartial: ui.NewSignal(false), fileState: ui.NewSignal("")}
}

func (s *Store) OpenSearch() {
	s.search.query.Set("")
	s.search.run("")
	s.search.open.Set(true)
}

func (f *search) recent() []string {
	var recent []string
	_ = json.Unmarshal([]byte(f.s.prefs.Get(recentSearchKey)), &recent)
	return recent[:min(len(recent), recentSearchLimit)]
}

func (f *search) saveRecent(queries []string) {
	body, _ := json.Marshal(queries[:min(len(queries), recentSearchLimit)])
	f.s.prefs.Set(recentSearchKey, string(body))
}

func (f *search) forget(query string) {
	f.saveRecent(slices.DeleteFunc(f.recent(), func(q string) bool { return q == query }))
	f.run("")
}

func (f *search) sessionItem(session desk.Session) searchItem {
	project, known := f.s.catalog.project(session.ProjectID)
	name := "未知项目"
	if known {
		name = project.Name
	}
	return searchItem{
		ID: "session:" + session.ProjectID + ":" + session.ID, Label: sessionTitle(session), Detail: name + " · " + firstOf(session.FirstUserMessage, "空会话"), Group: "任务", Kind: "session",
		Project: session.ProjectID, Target: session.ID, keywords: project.Name + "\n" + project.Path + "\n" + session.FirstUserMessage,
	}
}

func (f *search) loaded() []searchItem {
	var items []searchItem
	for _, p := range f.s.catalog.projects.Peek() {
		items = append(items, searchItem{ID: "project:" + p.ID, Label: p.Name, Detail: p.Path, Group: "项目", Kind: "project", Project: p.ID, Target: p.ID, keywords: p.Path})
	}
	for _, session := range f.s.catalog.sessions.Peek() {
		items = append(items, f.sessionItem(session))
	}
	return items
}

func (f *search) run(query string) {
	f.seq++
	seq, query := f.seq, strings.TrimSpace(query)
	f.selectedID.Set("")
	f.older.Set(nil)
	f.files.Set(nil)
	f.historyPartial.Set(false)
	var items []searchItem
	loaded := f.loaded()
	if query == "" {
		for _, text := range f.recent() {
			items = append(items, searchItem{ID: "recent:" + text, Label: text, Detail: "最近搜索", Group: "最近搜索", Kind: "recent", Target: text})
		}
		f.items.Set(append(items, loaded...))
		return
	}
	lower := strings.ToLower(query)
	known := map[string]bool{}
	for _, item := range loaded {
		known[item.ID] = true
		if strings.Contains(strings.ToLower(item.Label+"\n"+item.keywords), lower) {
			items = append(items, item)
		}
	}
	f.items.Set(items)
	f.s.client.Invoke(func(result struct {
		Sessions   []desk.Session `json:"sessions"`
		Incomplete bool           `json:"incomplete"`
	}, err error) {
		if seq != f.seq {
			return
		}
		f.historyPartial.Set(err != nil || result.Incomplete)
		var older []searchItem
		for _, session := range result.Sessions {
			if item := f.sessionItem(session); !known[item.ID] {
				if _, shown := f.s.catalog.project(session.ProjectID); shown {
					older = append(older, item)
				}
			}
		}
		f.older.Set(older)
	}, "searchSessions", query)
	if project := f.s.project.Peek(); project != "" && len([]rune(query)) >= 2 {
		f.searchFiles(seq, project, query)
	}
}

func (f *search) searchFiles(seq int, project, query string) {
	show := func() {
		f.fileState.Set(map[bool]string{true: "partial"}[f.indexPartial])
		current, _ := f.s.catalog.project(project)
		var items []searchItem
		for _, file := range matchFiles(f.index, query) {
			items = append(items, searchItem{ID: "file:" + project + ":" + file.Path, Label: file.Name, Detail: file.Path, Group: firstOf(current.Name, "当前项目") + " · 文件", Kind: "file", Project: project, Target: file.Path})
		}
		f.files.Set(items)
	}
	args := f.s.fileArgs(project)
	// 独立工作树会话的文件和项目目录不同，索引分开保存。
	key := fmt.Sprint(args...)
	if f.indexKey == key && time.Since(f.indexRead) < fileIndexMaxAge {
		show()
		return
	}
	f.fileState.Set("loading")
	f.s.client.Invoke(func(index struct {
		Files      []workspaceFile `json:"files"`
		Incomplete bool            `json:"incomplete"`
	}, err error) {
		if err == nil {
			f.index, f.indexPartial, f.indexKey, f.indexRead = index.Files, index.Incomplete, key, time.Now()
		}
		if seq != f.seq {
			return
		}
		if err != nil {
			f.fileState.Set("failed")
			return
		}
		show()
	}, "workspaceFileIndex", args...)
}

// matchFiles 要求路径包含每个词，文件名命中的排在前面。
func matchFiles(files []workspaceFile, query string) []workspaceFile {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return nil
	}
	type ranked struct {
		file workspaceFile
		rank int
	}
	var matches []ranked
	for _, file := range files {
		path, name := strings.ToLower(file.Path), strings.ToLower(file.Name)
		if slices.ContainsFunc(terms, func(term string) bool { return !strings.Contains(path, term) }) {
			continue
		}
		rank := 3
		switch {
		case name == terms[0]:
			rank = 0
		case strings.HasPrefix(name, terms[0]):
			rank = 1
		case strings.Contains(name, terms[0]):
			rank = 2
		}
		matches = append(matches, ranked{file, rank})
	}
	slices.SortStableFunc(matches, func(a, b ranked) int {
		if a.rank != b.rank {
			return a.rank - b.rank
		}
		return len(a.file.Path) - len(b.file.Path)
	})
	var found []workspaceFile
	for _, match := range matches[:min(len(matches), fileMatchLimit)] {
		found = append(found, match.file)
	}
	return found
}

func (f *search) results() []searchItem {
	return slices.Concat(f.items.Get(), f.older.Get(), f.files.Get())
}

func (f *search) choose(item searchItem) {
	if item.Kind == "recent" {
		f.query.Set(item.Target)
		return
	}
	if query := strings.TrimSpace(f.query.Peek()); len([]rune(query)) >= 2 {
		rest := slices.DeleteFunc(f.recent(), func(q string) bool { return strings.EqualFold(q, query) })
		f.saveRecent(append([]string{query}, rest...))
	}
	f.open.Set(false)
	switch item.Kind {
	case "project":
		f.s.SelectProject(item.Target)
	case "session":
		f.s.OpenSession(desk.SessionRef{ProjectID: item.Project, SessionID: item.Target})
	default:
		if item.Project == f.s.project.Peek() {
			f.s.PreviewFile(item.Target)
		}
	}
}

func (f *search) view() {
	kit.Dialog(f.open, 680, "快速打开", nil, f.palette)
}

func (f *search) selectedIndex(results []searchItem) int {
	if len(results) == 0 {
		return -1
	}
	if id := f.selectedID.Get(); id != "" {
		for i, item := range results {
			if item.ID == id {
				return i
			}
		}
	}
	return 0
}

func (f *search) palette() {
	c := ui.Current()
	ui.Watch(f.query.Get, func(query, before string) {
		if query != before {
			f.run(query)
		}
	})
	key := func(k ui.TextKey) bool {
		results := ui.Untrack(f.results)
		if len(results) == 0 {
			return false
		}
		at := ui.Untrack(func() int { return f.selectedIndex(results) })
		switch k.Key {
		case ui.KeyDown:
			f.selectedID.Set(results[(at+1)%len(results)].ID)
		case ui.KeyUp:
			f.selectedID.Set(results[(at-1+len(results))%len(results)].ID)
		case ui.KeyEnter:
			f.choose(results[at])
		default:
			return false
		}
		return true
	}
	var input *ui.TextInputElement
	ui.Column().Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return min(560, c.Size().Get().Height-96) })).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Padding(12, 16), st.NoShrink(true), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border)).Children(func() {
			kit.Icon("search", 13).Style(st.TextColor(kit.Secondary))
			input = ui.TextInputBase(f.query).Placeholder("搜索项目、任务或当前项目文件…").OnTextKey(key)
			input.Label("搜索项目、任务或当前项目文件").FocusRing(false).AutoFocus().Style(kit.Grow, st.PlaceholderColor(kit.Secondary))
			ui.Text(func() string { return kit.KeyOf("search").String() }).Style(st.NoShrink(true))
		})
		results := ui.NewMemoFunc(f.results, slices.Equal)
		ui.Show(func() bool { return len(results.Get()) == 0 }, func() {
			ui.Text(f.emptyText).Style(st.Padding(24, 16), st.TextAlign(st.Center), st.TextColor(kit.Secondary), kit.Font(kit.SizeSmall))
		}, func() {
			ui.ScrollView().Role(ui.RoleListBox).Label("搜索结果").Style(st.Width(st.Fill), st.MinHeight(0), st.Padding(4), st.Shrink(1)).Children(func() {
				ui.Dynamic(func() {
					group := ""
					for i, item := range results.Get() {
						if item.Group != group {
							group = item.Group
							ui.Text(group).Style(st.Padding(4, 12), st.Margin(4, 0, 2, 0), kit.Font(kit.SizeCaption), st.FontWeight(st.Medium), st.TextColor(kit.Tertiary))
						}
						f.row(results, i, item)
					}
				})
			})
		})
		f.footer(func() { input.Focus() })
	})
}

func (f *search) emptyText() string {
	long := len([]rune(strings.TrimSpace(f.query.Get()))) >= 2
	switch state := f.fileState.Get(); {
	case strings.TrimSpace(f.query.Get()) == "":
		return "还没有可搜索的项目或任务"
	case f.historyPartial.Get() || long && (state == "failed" || state == "partial"):
		return "未找到可显示的结果"
	case long && state == "loading":
		return "正在搜索当前项目文件…"
	}
	return "没有匹配结果"
}

func (f *search) row(results *ui.Memo[[]searchItem], index int, item searchItem) {
	current := func() bool {
		items := results.Get()
		at := f.selectedIndex(items)
		return at >= 0 && at < len(items) && items[at].ID == item.ID
	}
	icon, action := map[string]string{"recent": "search", "project": "folder", "session": "message", "file": "file-text"}[item.Kind], "打开"
	if item.Kind == "file" {
		action = "在侧边打开"
	}
	row := ui.ButtonBase().Role(ui.RoleOption).Label(item.Label+"，"+item.Detail).AccessSelected(current).FocusRing(false).OnPointerMove(func(_, _ float32) { f.selectedID.Set(item.ID) }).OnClick(func() { f.choose(item) }).Style(
		st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Padding(8, 12), st.Margin(0, 0, 2, 0), st.Radius(5), kit.Font(kit.SizeBody), st.When(current, st.Background(kit.Hover)))
	row.Children(func() {
		kit.Icon(firstOf(icon, "edit"), 14)
		ui.Column().Style(kit.Grow).Children(func() {
			ui.Text(item.Label).Style(st.SingleLine(true), st.FontWeight(st.Bold))
			ui.Text(item.Detail).Style(st.SingleLine(true), st.TextColor(kit.Secondary), kit.Font(11))
		})
		if item.Kind == "recent" {
			kit.FilledIconButton("close", 28, 14, "移除最近搜索："+item.Label, func() { f.forget(item.Target) })
			return
		}
		ui.Text(action).Style(st.NoShrink(true), st.TextColor(kit.Secondary), kit.Font(11))
	})
	ui.Watch(current, func(on, _ bool) {
		if on {
			row.ScrollIntoView(ui.ScrollIntoViewOptions{})
		}
	})
}

// footer 平时显示按键说明，结果不完整时改为说明原因。
func (f *search) footer(focus func()) {
	retry := func() { f.run(f.query.Peek()); focus() }
	notice := func(text string, again bool) {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.TextColor(kit.Secondary)).Children(func() {
			ui.Text(text).Role(ui.RoleStatus)
			if again {
				ui.ButtonBase().Label("重试").OnClick(retry).Children(func() { ui.Text("重试").Style(st.TextColor(kit.Text)) })
			}
		})
	}
	long := func() bool { return len([]rune(strings.TrimSpace(f.query.Get()))) >= 2 }
	ui.Row().Style(st.Align(st.Center), st.Gap(16), st.Padding(8, 16), st.NoShrink(true), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border), kit.Font(kit.SizeCaption)).Children(func() {
		ui.Dynamic(func() {
			state := f.fileState.Get()
			incomplete := long() && (state == "failed" || state == "partial")
			if f.historyPartial.Get() {
				notice("历史会话搜索不完整", true)
			}
			if incomplete && state == "failed" {
				notice("文件搜索失败", true)
			} else if incomplete {
				notice("文件扫描不完整", false)
			}
			if !f.historyPartial.Get() && !incomplete {
				for _, hint := range [][]string{{"切换", "↑", "↓"}, {"打开", "↵"}, {"关闭", "Esc"}} {
					ui.Row().Style(st.Align(st.Center), st.Gap(4)).Children(func() {
						for _, name := range hint[1:] {
							kit.KeyCap(name)
						}
						ui.Text(hint[0]).Style(st.TextColor(kit.Secondary))
					})
				}
			}
		})
	})
}
