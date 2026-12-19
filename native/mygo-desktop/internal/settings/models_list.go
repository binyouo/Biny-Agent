package settings

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/parts"
)

var versioned = regexp.MustCompile(`(?i)^v\d+[a-z]*$`)

func validURL(address string) bool {
	parsed, err := url.Parse(strings.TrimSpace(address))
	return err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != ""
}

func traitsOf(model doc) parts.Capabilities {
	traits := parts.Capabilities{Vision: yes(model, "supportsVision"), Tools: model["supportsTools"] != false, Reasoning: yes(model, "supportsThinking"), ContextWindow: int(num(model, "contextWindow"))}
	if yes(model, "contextWindowIsFallback") {
		traits.ContextWindow = 0
	}
	return traits
}

// modelsSection 列出可用模型，逐个启用、调整或手动添加。
func (p *providers) modelsSection() {
	alias := p.peek().alias()
	query := ui.NewSignal("")
	searching := func() bool { return !blank(query.Get()) }
	all := ui.NewMemoFunc(p.models, nil)
	models := func() []doc {
		text := strings.ToLower(strings.TrimSpace(query.Get()))
		return slices.DeleteFunc(slices.Clone(all.Get()), func(model doc) bool {
			return !strings.Contains(strings.ToLower(str(model, "displayName")+" "+str(model, "id")), text)
		})
	}
	choice := func(id string) any {
		if e := p.current(); e.group != nil {
			if i := slices.IndexFunc(e.group.models, func(item any) bool { return str(item, "model") == id }); i >= 0 {
				return e.group.models[i]
			}
		}
		return nil
	}
	enabled := func(id string) bool { model := choice(id); return model != nil && at(model, "showInPicker") != false }
	everything := func() bool {
		shown := models()
		return len(shown) > 0 && !slices.ContainsFunc(shown, func(model doc) bool { return !enabled(str(model, "id")) })
	}
	fetching := func() bool { return p.fetching.Get()[alias] }
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(10)).Children(func() {
		ui.Show(func() bool { return p.failed.Get()[alias] != "" }, func() {
			ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(8), st.Padding(12), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Mix(kit.Red, kit.Border, 0.35)), st.TextColor(kit.Red)).Children(func() {
				kit.Icon("warning", 16).Style(st.MarginTop(2))
				ui.Column().Style(kit.Grow, st.Gap(5)).Children(func() {
					ui.Text("无法获取模型列表").Style(st.FontWeight(st.Semibold))
					ui.Text(func() string { return p.failed.Get()[alias] }).Selectable().Style(st.LineHeight(1.5))
					ui.Text("已保存的模型配置未更改。检查连接设置后可重新获取。").Style(kit.Font(11), st.TextColor(kit.Secondary))
				})
			})
		})
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(10)).Children(func() {
			ui.Row().Style(kit.Grow, st.Align(st.Baseline), st.Gap(8)).Children(func() {
				ui.Text("模型").Role(ui.RoleHeading).Style(kit.Font(kit.SizeBody), st.FontWeight(st.Medium), st.NoShrink(true))
				ui.Text(func() string {
					shown := models()
					if searching() {
						return fmt.Sprintf("%d 个结果", len(shown))
					}
					on := 0
					if e := p.current(); e.group != nil {
						for _, model := range e.group.models {
							if at(model, "showInPicker") != false {
								on++
							}
						}
					}
					return fmt.Sprintf("%d 个 · 已选择 %d 个", len(shown), on)
				}).Style(tiny)
			})
			ui.ButtonBase().Label("获取模型").FocusRing(false).Busy(fetching).Disabled(fetching).OnClick(func() { p.refresh(alias) }).Style(buttonStyle(secondary)).Children(func() {
				ui.Show(fetching, func() { spinner(16) }, func() { kit.Icon("refresh", 16) })
				ui.Text("获取").Style(buttonText)
			})
		})
		ui.Show(func() bool { return len(all.Get()) > 0 }, func() { searchBox("搜索模型", "搜索模型…", query) })
		window := ui.Current().Size()
		ui.ScrollView().Role(ui.RoleList).Label("模型列表").Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return max(256, window.Get().Height-640) }), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border)).Children(func() {
			ui.For(models, func(model doc) string { return str(model, "id") }, func(row doc) {
				id := str(row, "id")
				model := func() doc {
					items := all.Get()
					if i := slices.IndexFunc(items, func(item doc) bool { return str(item, "id") == id }); i >= 0 {
						return items[i]
					}
					return row
				}
				p.modelRow(id, model, func() any { return choice(id) }, func() bool { return enabled(id) }, func() bool { shown := models(); return len(shown) > 0 && str(shown[0], "id") == id })
			})
			ui.Show(func() bool { return len(models()) == 0 }, func() {
				ui.Column().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(3), st.Padding(22, 12)).Children(func() {
					say := func(none, missed string) func() string {
						return func() string {
							if searching() {
								return missed
							}
							return none
						}
					}
					ui.Text(say("尚未选择模型", "没有匹配的模型")).Style(kit.Font(kit.SizeSmall), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
					ui.Text(say("获取模型列表，或填写模型 ID 手动添加。", "试试其他名称或模型 ID。")).Style(tiny)
				})
			})
		})
		p.manualAdd(models, searching, everything, fetching)
	})
}

func (p *providers) modelRow(id string, model func() doc, choice func() any, enabled, leading func() bool) {
	name := func() string { return str(model(), "displayName") }
	ui.Row().Role(ui.RoleListItem).Label(name).Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(12), st.Padding(7, 12), st.BorderColor(kit.Border), st.BorderWidth(1, 0, 0, 0), st.When(leading, st.BorderWidth(0)), st.Hover(st.Background(kit.Hover))).Children(func() {
		ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
				ui.Text(name).Style(st.SingleLine(true), st.MinWidth(0), st.Font(kit.MonoFont), kit.Font(kit.SizeSmall), st.LineHeight(1.4), st.TextColor(kit.Secondary), st.When(enabled, st.TextColor(kit.Text)))
				ui.Show(func() bool { return yes(model(), "isManual") }, func() {
					ui.Row().Style(st.NoShrink(true), st.Height(14), st.Align(st.Center), st.Padding(0, 4), st.Radius(4), st.BorderWidth(1), st.BorderColor(kit.Border)).Children(func() {
						ui.Text("手动").Style(kit.Font(kit.SizeMicro), st.LineHeight(1), st.TextColor(kit.Tertiary))
					})
				})
			})
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
				ui.DynamicOn(func() parts.Capabilities { return traitsOf(model()) }, func(traits parts.Capabilities) { parts.CapabilityBadges(traits, 18, 11) })
				ui.Text(id).Tooltip(id).Style(kit.Grow, st.SingleLine(true), st.TextAlign(st.End), st.Font(kit.MonoFont), kit.Font(kit.SizeMicro), st.TextColor(kit.Fade(kit.Tertiary, 0.7)))
			})
		})
		configured := func() bool { return choice() != nil }
		ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(6)).Children(func() {
			options := func() string {
				if configured() {
					return name() + " 模型选项"
				}
				return "启用模型后可调整模型选项"
			}
			kit.FilledIconButton("sliders", 28, 14, "模型选项", func() { p.options.Set(str(choice(), "alias")) }).Label(options).Disabled(func() bool { return !configured() || p.saving.Get() }).Style(st.Radius(999))
			ui.Show(func() bool { return yes(model(), "isManual") && configured() }, func() {
				kit.FilledIconButton("trash", 28, 14, "删除手动模型", func() { p.removeManual(choice()) }).Label(func() string { return "删除手动模型 " + name() }).Disabled(p.saving).Style(st.Radius(999))
			})
			toggle(func() string {
				if enabled() {
					return "停用 " + name()
				}
				return "启用 " + name()
			}, enabled, func(next bool) { p.toggle([]doc{ui.Untrack(model)}, next) }, p.saving.Get)
		})
	})
}

func (p *providers) manualAdd(models func() []doc, searching, everything, fetching func() bool) {
	start := ui.Untrack(p.current)
	open, adding := ui.NewSignal(len(ui.Untrack(models)) == 0 && (start.group == nil || len(start.group.models) == 0)), ui.NewSignal(false)
	id, name := ui.NewSignal(""), ui.NewSignal("")
	busy := func() bool { return adding.Get() || p.saving.Get() }
	var first *ui.TextInputElement
	ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Align(st.Center), st.Gap(16)).Children(func() {
		ui.ButtonBase().Label(func() string {
			if open.Get() {
				return "收起手动添加"
			}
			return "手动添加模型"
		}).Expanded(open).FocusRing(false).Disabled(busy).OnClick(func() {
			open.Set(!open.Peek())
			if open.Peek() {
				ui.Current().After(0, func() {
					if first != nil && first.Valid() {
						first.Focus()
					}
				})
			}
		}).Style(buttonStyle(quiet)).Children(func() {
			kit.IconOf(func() string {
				if open.Get() {
					return "chevron-up"
				}
				return "add"
			}, 16)
			ui.Text("手动添加").Style(buttonText, st.FontWeight(st.Regular))
		})
		ui.Show(func() bool { return len(models()) > 0 }, func() {
			button(func() string {
				label := "全选"
				if everything() {
					label = "取消全选"
				}
				if searching() {
					label += "搜索结果"
				}
				return label
			}, quiet, func() { p.toggle(ui.Untrack(models), !ui.Untrack(everything)) }).Busy(p.saving).Disabled(func() bool { return fetching() || p.saving.Get() })
		})
	})
	submit := func() {
		if blank(id.Peek()) || ui.Untrack(busy) {
			return
		}
		adding.Set(true)
		p.addManual(id.Peek(), name.Peek(), func(added bool) {
			adding.Set(false)
			if added {
				id.Set("")
				name.Set("")
			}
		})
	}
	// 写入结束后才能再次提交，失败时保留填写的内容。
	ui.Watch(p.saving.Get, func(saving, _ bool) {
		if !saving {
			adding.Set(false)
		}
	})
	ui.Show(open.Get, func() {
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Wrap(true), st.Align(st.Center), st.Gap(8), st.Padding(12), st.Radius(12), st.Background(kit.Soft)).Children(func() {
			first = input("手动添加模型 ID", "模型 ID（例如 gpt-4o）", id).OnSubmit(submit)
			first.Disabled(busy).Style(kit.Grow, st.Basis(140), kit.Font(10.5))
			input("手动添加模型显示名称", "显示名称（可选）", name).OnSubmit(submit).Disabled(busy).Style(kit.Grow, st.Basis(140), kit.Font(10.5))
			iconButton("add", "添加", secondary, submit).Label("添加模型").Busy(adding).Disabled(func() bool { return busy() || blank(id.Get()) })
		})
	})
}
