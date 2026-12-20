package app

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const completionMenuDelay = 120 * time.Millisecond

type caretAt struct{ start, end int }

// findings 是一次引用搜索的结果，只对应发起时的查询。
type findings struct {
	key, err string
	items    []reference
}

// completion 是输入框里「/」和「@」的补全。
type completion struct {
	*composerView
	focused *ui.Signal[bool]
	at      *ui.Signal[caretAt]
	// dismissed 是用户已经关掉或选定的那一处，继续输入后重新出现。
	dismissed *ui.Signal[string]
	index     *ui.Signal[int]
	found     *ui.Signal[findings]
	input     *ui.TextAreaElement
}

func newCompletion(v *composerView) *completion {
	return &completion{
		composerView: v, focused: ui.NewSignal(false), at: ui.NewSignal(caretAt{}), dismissed: ui.NewSignal(""), index: ui.NewSignal(0),
		found: ui.NewSignalFunc(findings{}, nil),
	}
}

func (p *completion) draft() draftText {
	f := p.field()
	return draftText{f.text.Get(), f.tokens.Get()}
}

func (p *completion) usable() bool { return p.focused.Get() && !p.locked() && p.projectID != "" }

// slash 是光标处正在输入的命令，ok 为假时不显示补全。
func (p *completion) slash() (from, to int, query string, ok bool) {
	at := p.at.Get()
	from, to, query, ok = findSlash(p.field().text.Get(), at.start, at.end)
	return from, to, query, ok && p.usable() && p.dismissed.Get() != slashKey(from, to, query)
}

func slashKey(from, to int, query string) string { return fmt.Sprintf("/%d:%d:%s", from, to, query) }

func (p *completion) slashOptions() []slashItem {
	if from, _, query, ok := p.slash(); ok {
		items := slashItems(p.s.tools.Get().Skills)
		if from != 0 {
			// 句中斜杠仅支持技能调用，不列出仅句首生效的斜杠命令。
			items = slices.DeleteFunc(items, func(item slashItem) bool { return !item.Skill })
		}
		return filterSlash(items, query)
	}
	return nil
}

// mention 是光标处正在输入的引用。
func (p *completion) mention() (mention, bool) {
	at := p.at.Get()
	found, ok := findMention(p.draft(), at.start, at.end)
	return found, ok && p.usable() && p.dismissed.Get() != "@"+found.key()
}

func (p *completion) searchKey() string {
	if found, ok := p.mention(); ok && found.Unknown == "" {
		return found.key() + "|" + found.Kind
	}
	return ""
}

// referenceOptions 先列搜索结果，再列可以限定的种类。
func (p *completion) referenceOptions() (items []reference, kinds []string, loading bool, failure string) {
	found, ok := p.mention()
	if !ok {
		return nil, nil, false, ""
	}
	key, answer := p.searchKey(), p.found.Get()
	answered := key != "" && answer.key == key
	if answered {
		items, failure = answer.items, answer.err
	}
	if found.Kind == "" && (found.Unknown != "" || answered && failure == "") {
		kinds = suggestKinds(firstOf(found.Unknown, found.Query))
	}
	if found.Unknown != "" && len(kinds) == 0 {
		failure = "未知引用种类：" + found.Unknown
	}
	return items, kinds, key != "" && !answered, failure
}

func (p *completion) open() bool {
	_, _, _, slash := p.slash()
	_, mention := p.mention()
	return slash || mention
}

func (p *completion) count() int {
	items, kinds, _, _ := p.referenceOptions()
	return len(p.slashOptions()) + len(items) + len(kinds)
}

func (p *completion) selected() int { return max(0, min(p.index.Get(), p.count()-1)) }

// typed 在文字变化后重新开始补全。
func (p *completion) typed() {
	p.index.Set(0)
	p.dismissed.Set("")
	p.follow()
}

// follow 让补全跟上光标。
func (p *completion) follow() {
	if p.input != nil && p.input.Valid() {
		start, end := p.input.TextSelection()
		p.at.Set(caretAt{start, end})
	}
}

func (p *completion) dismiss() {
	ui.Untrack(func() bool {
		if from, to, query, ok := p.slash(); ok {
			p.dismissed.Set(slashKey(from, to, query))
		} else if found, ok := p.mention(); ok {
			p.dismissed.Set("@" + found.key())
		}
		return true
	})
}

// key 处理补全打开时的按键，返回假表示交给输入框。
func (p *completion) key(k ui.TextKey) bool {
	if !ui.Untrack(p.open) {
		return false
	}
	if k.Key == ui.KeyEscape {
		p.dismiss()
		return true
	}
	if k.Mods != 0 {
		return false
	}
	count, selected := ui.Untrack(p.count), ui.Untrack(p.selected)
	if count == 0 {
		if _, mention := p.untrackMention(); mention && k.Key == ui.KeyEnter {
			if trimmed(p.field().text.Peek()) == "@" {
				return true
			}
			p.dismiss()
		}
		return false
	}
	switch k.Key {
	case ui.KeyDown:
		p.index.Set((selected + 1) % count)
	case ui.KeyUp:
		p.index.Set((selected - 1 + count) % count)
	case ui.KeyEnter, ui.KeyTab:
		p.choose(selected)
	default:
		return false
	}
	return true
}

func (p *completion) untrackMention() (found mention, ok bool) {
	ui.Untrack(func() bool { found, ok = p.mention(); return ok })
	return found, ok
}

func (p *completion) choose(index int) {
	ui.Untrack(func() bool { p.insert(index); return true })
	p.input.Focus()
}

func (p *completion) insert(index int) {
	f := p.field()
	draft := f.draft()
	value := []rune(draft.Value)
	if from, to, _, ok := p.slash(); ok {
		options := p.slashOptions()
		if index >= len(options) {
			return
		}
		if to < len(value) && value[to] == ' ' {
			to++
		}
		text := options[index].Text + " "
		next := string(value[:from]) + text + string(value[to:])
		f.apply(draftText{next, carry(draft, next)}, from+len([]rune(text)))
		p.typed()
		p.dismiss()
		return
	}
	found, ok := p.mention()
	if !ok {
		return
	}
	items, kinds, _, _ := p.referenceOptions()
	if index < len(items) {
		item := items[index]
		item.Label = item.name()
		next, caret, valid := insertReference(draft, found.Start, found.End, item)
		if !valid {
			p.s.warn("无法插入这条引用。")
			return
		}
		f.apply(next, caret)
		p.typed()
		p.dismiss()
		return
	}
	if index -= len(items); index < len(kinds) {
		text := "@" + kinds[index] + ":"
		if found.Unknown != "" {
			text += found.Query
		}
		next := string(value[:found.Start]) + text + string(value[found.End:])
		f.apply(draftText{next, carry(draft, next)}, found.Start+len([]rune(text)))
		p.typed()
	}
}

// search 在查询稳定后搜索引用，迟到的结果不会覆盖新的查询。
func (p *completion) search() {
	c := ui.Current()
	cancel := func() {}
	ui.Effect(func() {
		key := p.searchKey()
		cancel()
		cancel = func() {}
		if key == "" {
			return
		}
		found, _ := p.untrackMention()
		cancel = c.After(completionMenuDelay, func() {
			if p.input == nil || !p.input.Valid() || p.input.Composing() {
				return
			}
			p.s.client.Invoke(func(items []reference, err error) {
				if ui.Untrack(p.searchKey) != key {
					return
				}
				answer := findings{key: key, items: items}
				if err != nil {
					answer = findings{key: key, err: err.Error()}
				}
				p.found.Set(answer)
			}, "referenceSearch", p.projectID, found.Query, optional(found.Kind), localTimeZone(), map[string]any{"sessionId": optional(p.sessionID)})
		})
	})
}

func (p *completion) attach(box ui.Element, input *ui.TextAreaElement) {
	p.input = input
	p.search()
	input.OnFocus(func(in bool) {
		p.focused.Set(in)
		p.follow()
	})
	mentioning := func() bool { _, ok := p.mention(); return ok }
	panel := func(label string, width, height float32, content func(), footer func()) {
		ui.AttachTo(box, ui.Placement{Side: ui.SideTop, Offset: 8, EdgeMargin: 8}, func(panel ui.Element) {
			panel.Style(
				st.Width(width), st.Padding(6), st.BorderWidth(1), st.BorderColor(kit.BorderStrong), st.Radius(12), st.Background(kit.Raised), st.TextColor(kit.Text), st.Overflow(st.Clip),
				st.Shadow(st.BoxShadow{Y: 16, Blur: 40, Color: kit.ShadowHeavy}),
			)
			ui.ScrollView().Role(ui.RoleListBox).Label(label).Style(st.Width(st.Fill), st.MaxHeight(height)).Children(func() { ui.Dynamic(content) })
			if footer != nil {
				footer()
			}
		})
	}
	ui.Show(func() bool { _, _, _, ok := p.slash(); return ok }, func() { panel("命令和技能", 400, 380, p.slashList, nil) })
	ui.Show(mentioning, func() { panel("本地引用", 340, 275, p.referenceList, p.referenceKeys) })
}

func completionEmpty(text string, role ui.AccessRole) {
	ui.Text(text).Role(role).Style(st.Width(st.Fill), st.Padding(12, 9), st.TextColor(kit.Secondary), kit.Font(12))
}

// option 是补全里的一行。鼠标按下不会让输入框失去焦点。
func (p *completion) option(index int, label string, content func()) {
	c, selected := ui.Current(), func() bool { return p.selected() == index }
	row := ui.ButtonBase().Role(ui.RoleOption).Label(label).KeepFocus().FocusRing(false).AccessSelected(selected).OnClick(func() { p.choose(index) }).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Gap(9), st.Padding(6, 9), st.Radius(8), st.Hover(st.Background(kit.Hover)), st.When(selected, st.Background(kit.Hover)),
	).Children(content)
	ui.Watch(selected, func(now, _ bool) {
		if now {
			c.After(0, func() { row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true}) })
		}
	})
}

func (p *completion) slashList() {
	options := p.slashOptions()
	if len(options) == 0 {
		completionEmpty("没有匹配的命令或技能", ui.RoleStatus)
	}
	for index, item := range options {
		p.option(index, item.Text, func() {
			tone := kit.Tertiary
			if item.Skill {
				tone = kit.Accent
			}
			kit.Icon(item.Icon, 14).Style(st.TextColor(tone))
			ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Baseline), st.Gap(7)).Children(func() {
					ui.Text(item.Text).Style(st.SingleLine(true), st.MinWidth(0), st.Font(kit.MonoFont), kit.Font(13), st.FixedLineHeight(17))
					if item.Hint != "" {
						ui.Text(item.Hint).Style(st.SingleLine(true), st.MinWidth(0), st.Italic(true), kit.Font(11), st.FixedLineHeight(15), st.TextColor(kit.Tertiary))
					}
				})
				ui.Text(item.Description).Style(st.Width(st.Fill), st.SingleLine(true), kit.Font(12), st.FixedLineHeight(16), st.TextColor(kit.Secondary))
			})
		})
	}
}

func (p *completion) referenceList() {
	found, _ := p.mention()
	items, kinds, loading, failure := p.referenceOptions()
	switch {
	case failure != "":
		completionEmpty(failure, ui.RoleAlert)
	case len(items) > 0:
	case loading:
		completionEmpty("正在查找引用…", ui.RoleStatus)
	case len(kinds) == 0:
		completionEmpty("没有匹配的引用", ui.RoleStatus)
	}
	grouped := found.Query == "" || found.Kind != "" || !slices.ContainsFunc(items, func(r reference) bool { return r.Kind != "file" })
	for index, item := range items {
		info := kit.ReferenceInfo(item.Kind)
		if grouped && (index == 0 || items[index-1].Kind != item.Kind) {
			heading := info.Label
			if item.Kind == "file" && found.Query != "" {
				heading = "匹配的文件"
			}
			ui.Text(heading).Style(st.Margin(8, 9, 3, 9), st.TextColor(kit.Secondary), kit.Font(11))
		}
		p.option(index, item.name(), func() {
			detail := item.detail()
			kit.Icon(info.Icon, 16).Style(st.TextColor(kit.Secondary))
			ui.Text(item.name()).Tooltip(item.Label).Style(st.Grow(1), st.MinWidth(0), st.SingleLine(true), st.Font(kit.MonoFont), kit.Font(13), st.FixedLineHeight(22))
			ui.Text(detail).Tooltip(detail).Style(st.MaxWidth(st.Percent(48)), st.SingleLine(true), st.TextColor(kit.Secondary), kit.Font(12))
		})
	}
	for index, kind := range kinds {
		info := kit.ReferenceInfo(kind)
		p.option(len(items)+index, "仅查找"+info.Label, func() {
			kit.Icon(info.Icon, 16).Style(st.TextColor(kit.Secondary))
			ui.Text("仅查找" + info.Label).Style(st.FixedLineHeight(22))
		})
	}
}

func (p *completion) referenceKeys() {
	ui.Show(func() bool { return p.count() > 0 }, func() {
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Margin(4, 0, 0, 0), st.Padding(6, 9, 1, 9), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderStrong), st.TextColor(kit.Secondary), kit.Font(11)).Children(func() {
			ui.Text(func() string {
				items, _, _, _ := p.referenceOptions()
				if p.selected() < len(items) {
					return "↑ ↓ 选择 · ↵ 插入"
				}
				return "↑ ↓ 选择 · ↵ 限定类型"
			})
		})
	})
}

// detail 是引用行右侧的说明：文件所在目录、日期范围或种类名称。
func (r reference) detail() string {
	switch r.Kind {
	case "file":
		return firstOf(r.Label[:strings.LastIndex(r.Label, "/")+1], "项目根目录")
	case "date":
		var span struct{ StartDate, EndDate, TimeZone string }
		if json.Unmarshal([]byte(r.Content), &span) == nil && span.StartDate != "" && span.EndDate != "" && span.TimeZone != "" {
			return span.StartDate + " → " + span.EndDate + "（结束日不含） · " + span.TimeZone
		}
	}
	return kit.ReferenceInfo(r.Kind).Label
}
