package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 会话摘要复用原版的操作去重和移动路径规则。不能从回复卡片推断删除和正在写入的文件。
func (s *Store) changedFiles() []ChangedFile { return s.state.Get().Changes }

func filterChanges(files []ChangedFile, query string) []ChangedFile {
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		return files
	}
	var result []ChangedFile
	for _, file := range files {
		if strings.Contains(strings.ToLower(file.Path), query) {
			result = append(result, file)
		}
	}
	return result
}

func (s *Store) changedFilesView() {
	query := ui.NewSignal("")
	open := ui.NewSet[string]()
	shown := func() []ChangedFile { return filterChanges(s.changedFiles(), query.Get()) }
	ui.Column().Style(st.Width(st.Fill), st.Grow(1), st.MinHeight(0), st.Padding(8), st.Gap(6)).Children(func() {
		ui.Text(func() string {
			files := s.changedFiles()
			add, del := 0, 0
			for _, f := range files {
				add += f.Add
				del += f.Del
			}
			return fmt.Sprintf("本次对话 · %d 个文件   +%d  −%d", len(files), add, del)
		}).Style(st.FontWeight(st.Medium), st.Padding(4), st.FontSize(13))
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(5)).Children(func() {
			kit.Field(query, "筛选产物", "按路径筛选…").Style(kit.Grow, st.Width(st.Auto), st.FontSize(12))
			kit.FilledIconButton("add", 26, 14, "展开匹配的变更", func() {
				for _, f := range ui.Untrack(shown) {
					open.Add(f.Path)
				}
			})
			kit.FilledIconButton("minus", 26, 14, "折叠全部变更", func() { open.Clear() })
		})
		ui.Show(func() bool { return len(shown()) == 0 }, func() {
			ui.Text(func() string {
				if len(s.changedFiles()) == 0 {
					return "还没有文件更改"
				}
				return "没有匹配的文件"
			}).Style(st.TextColor(kit.Tertiary), st.Padding(12))
		})
		ui.ScrollView().Style(st.Width(st.Fill), st.Grow(1), st.MinHeight(0), st.Gap(4)).Children(func() {
			ui.For(shown, func(f ChangedFile) ChangedFile { return f }, func(file ChangedFile) {
				expanded := func() bool { return open.Has(file.Path) }
				ui.Column().Style(
					st.Width(st.Fill), st.NoShrink(true), st.Radius(10), st.Overflow(st.Clip),
					st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Fade(kit.Raised, 0.7)),
					st.When(expanded, st.BorderColor(kit.Border), st.Background(kit.Raised)),
					kit.Colors(kit.Quick),
				).Children(func() {
					ui.ButtonBase().Label("变更 "+file.Path).Expanded(expanded).FocusRing(false).OnClick(func() { open.Toggle(file.Path) }).Style(listRow, st.Padding(7, 9), st.FontSize(12), kit.FocusRing, kit.Colors(kit.Quick)).Children(func() {
						chevron(expanded)
						name := file.Path
						if file.SourcePath != "" {
							name = file.SourcePath + " → " + name
						}
						ui.Text(name).TruncateMiddle().Tooltip(name).Style(kit.Grow, st.SingleLine(true), st.Font(kit.MonoFont))
						if file.Status == "writing" {
							kit.Ring(12, 1.5, kit.Accent, kit.Border, 750*time.Millisecond)
							ui.Text("写入中").Role(ui.RoleStatus).Style(st.TextColor(kit.Accent), st.NoShrink(true))
						} else {
							ui.Text(map[string]string{"create": "写入", "update": "编辑", "move": "移动", "delete": "删除"}[file.Operation]).Style(st.TextColor(kit.Secondary), st.NoShrink(true))
						}
						if file.Add > 0 {
							ui.Text(fmt.Sprintf("+%d", file.Add)).Style(st.Font(kit.MonoFont), kit.Tabular, st.Padding(1, 5), st.Radius(5), st.Background(kit.GreenBg), st.TextColor(kit.Green))
						}
						if file.Del > 0 {
							ui.Text(fmt.Sprintf("−%d", file.Del)).Style(st.Font(kit.MonoFont), kit.Tabular, st.Padding(1, 5), st.Radius(5), st.Background(kit.RedBg), st.TextColor(kit.Red))
						}
					})
					kit.Reveal(expanded, func() { s.changeDetails(file) })
				})
			})
		})
	})
}

func (s *Store) changeDetails(file ChangedFile) {
	text, errMsg, ready := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal(false)
	full := ui.NewSignal(false)
	active := true
	ui.OnCleanup(func() { active = false })
	var buf strings.Builder
	var read func(int)
	read = func(offset int) {
		var result struct {
			Text string
			Next int
		}
		in := s.target()
		in["path"], in["revision"], in["offset"] = file.Path, file.Revision, offset
		s.call("change.read", in, &result, func(err error) {
			if !active {
				return
			}
			if err != nil {
				errMsg.Set(err.Error())
				return
			}
			buf.WriteString(result.Text)
			if result.Next > offset {
				read(result.Next)
				return
			}
			text.Set(buf.String())
			ready.Set(true)
		})
	}
	read(0)
	ui.Column().Style(st.Width(st.Fill), st.Padding(6), st.Gap(6)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(6), st.FontSize(12)).Children(func() {
			ui.Text(fmt.Sprintf("%d 次操作", file.ChangeCount)).Style(kit.Grow, st.TextColor(kit.Tertiary))
			if file.Operation != "delete" {
				kit.FilledIconButton("arrow-up-right", 24, 14, "预览 "+file.Path, func() { s.openLink(file.Path) })
			}
			kit.FilledIconButton("copy", 24, 14, "复制差异 "+file.Path, func() { ui.Current().WriteClipboard(text.Peek()) }).Disabled(func() bool { return text.Get() == "" })
		})
		ui.Dynamic(func() {
			switch {
			case errMsg.Get() != "":
				kit.ErrorText(errMsg)
				kit.Button("重试读取差异", func() { buf.Reset(); errMsg.Set(""); read(0) })
			case !ready.Get():
				kit.Ring(12, 1.5, kit.Accent, kit.Border, 750*time.Millisecond)
			case text.Get() != "":
				near, marks, trimmed := compactDiff(text.Get())
				if full.Get() || !trimmed {
					s.codeBlock(text.Get(), true, "", 360)
				} else {
					diffBlock(near, marks, "", 360)
				}
				if trimmed {
					label := "显示完整上下文"
					if full.Get() {
						label = "只显示变更附近"
					}
					kit.Button(label, func() { full.Set(!full.Peek()) }).Style(st.AlignSelf(st.Start))
				}
			case file.Status == "writing":
				ui.Text("正在等待写入结果…").Style(st.TextColor(kit.Secondary))
			default:
				ui.Text("操作记录没有文本差异").Style(st.TextColor(kit.Secondary))
			}
		})
	})
}
