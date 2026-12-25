package settings

import (
	"math"
	"strconv"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func (c *Center) chatPage() {
	d := c.draft
	section("新对话默认能力", func() {
		rows(func() {
			for _, item := range []struct{ noun, key string }{{"工具", "defaultToolSelection"}, {"技能", "defaultSkillSelection"}} {
				label := "默认" + item.noun + "选择"
				row(label, "", func() {
					segmented(label, []option{{"auto", "自动"}, {"all", "全部" + item.noun}, {"none", "禁用" + item.noun}}, func() string { return str(d.get("chatParams", item.key)) }, func(value string) { d.set(value, "chatParams", item.key) }, d.locked)
				})
			}
		})
	})
	section("陪伴人格", func() {
		rows(func() {
			switchRow("拟人陪伴", "在对话中使用情绪、疲劳、自拍与人格成长；关闭后只作为普通助手回复。", func() bool { return d.get("chatParams", "companionEnabled") != false }, func(on bool) { d.set(on, "chatParams", "companionEnabled") }, d.locked)
		})
	})
	section("工具审批", func() {
		rows(func() {
			switchRow("自动批准所有工具请求", "适用于所有项目。开启后自动批准工具请求，无需逐次确认；项目明确拒绝的路径仍会拦截。", func() bool { return str(d.get("permission", "mode")) == "full-access" }, func(on bool) {
				mode := "ask"
				if on {
					mode = "full-access"
				}
				d.set(mode, "permission", "mode")
			}, d.locked)
		})
	})
	section("回复显示", func() {
		rows(func() {
			row("执行时展开工具详情", "自动模式只展开命令和文件改动。", func() {
				segmented("执行时展开工具详情", []option{{"auto", "自动"}, {"always", "全部展开"}, {"never", "全部收起"}}, func() string {
					if mode := str(d.get("chatParams", "response", "toolDetailExpansion")); mode != "" {
						return mode
					}
					return "auto"
				}, func(mode string) { d.set(mode, "chatParams", "response", "toolDetailExpansion") }, d.locked)
			})
			response := func(key string) bool {
				value := d.get("chatParams", "response", key)
				return value == true || value == nil && key != "openLinksInBrowser"
			}
			for _, item := range []struct{ key, label, detail string }{
				{"showEditDiffPreview", "显示编辑差异预览", ""}, {"streaming", "启用流式响应", ""}, {"showTokenUsage", "显示令牌使用情况", "在回复菜单中查看。"}, {"markdown", "启用 Markdown 渲染", ""},
				{"singleDollarMath", "渲染单美元符号数学公式", "识别 $…$ 公式，可能将金额误判为公式。"}, {"collapseThinking", "默认折叠思考过程", ""}, {"openLinksInBrowser", "在内置浏览器打开链接", "右键点击链接可选择系统浏览器。"},
			} {
				switchRow(item.label, item.detail, func() bool { return response(item.key) }, func(on bool) { d.set(on, "chatParams", "response", item.key) }, func() bool {
					return d.locked() || item.key == "singleDollarMath" && !response("markdown")
				})
			}
		})
	})
	section("回复长度", func() {
		form(func() {
			optionalNumber(optionalField{
				label: "最大令牌数", unit: "tokens", low: 256, high: 131_072, step: 256, width: 220, disabled: d.locked,
				value: func() any { return d.get("chatParams", "maxOutputTokens") },
				set: func(value any) {
					if value == nil {
						d.clear("chatParams", "maxOutputTokens")
					} else {
						d.set(value, "chatParams", "maxOutputTokens")
					}
				},
			})
			ui.Text(func() string {
				if d.get("chatParams", "maxOutputTokens") == nil {
					return "留空时自动跟随当前模型，实际输出仍受服务商限制。"
				}
				return "包含正文、工具参数，部分模型也计入思考。对所有模型生效，清空可恢复自动。"
			}).Style(caption)
		})
	})
	c.compaction()
	section("编辑工具", func() {
		rows(func() {
			switchRow("Hashline 编辑模式（实验）", "通过行标签定位修改，下一回合生效。", func() bool { return yes(d.get("chatParams", "hashlineEdit")) }, func(on bool) { d.set(on, "chatParams", "hashlineEdit") }, d.locked)
		})
	})
}

func (c *Center) compaction() {
	d := c.draft
	off := func() bool { return d.locked() || !yes(d.get("compaction", "enabled")) }
	percent := func() float64 {
		if value, ok := d.get("compaction", "triggerPercent").(float64); ok {
			return math.Round(value * 100)
		}
		return 80
	}
	section("自动压缩", func() {
		form(func() {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(16)), pad(12, 0)).Children(func() {
				labels("启用自动压缩", "关闭后需手动压缩。")
				toggle("启用自动压缩", func() bool { return yes(d.get("compaction", "enabled")) }, func(on bool) { d.set(on, "compaction", "enabled") }, d.locked)
			})
			ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
				gauge("触发阈值", func() string { return formatNumber(percent()) + "%" })
				slider("压缩阈值", percent, func(value float64) { d.set(value/100, "compaction", "triggerPercent") }, 50, 95, 1, off)
			})
			optionalNumber(optionalField{
				label: "保留最近消息数", unit: "条", low: 1, high: 500, step: 1, width: 180, disabled: d.locked,
				value: func() any { return d.get("compaction", "keepRecentMessages") },
				set: func(value any) {
					if value == nil {
						d.clear("compaction", "keepRecentMessages")
					} else {
						d.set(value, "compaction", "keepRecentMessages")
					}
				},
			})
			ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
				ui.Text("摘要模型").Style(fieldTitle)
				modelPicker{
					label: "压缩模型", placeholder: "跟随当前模型", inherit: "跟随当前模型", disabled: off,
					groups: func() []modelGroup {
						return modelGroups(as[[]desk.Model](d.saved("models", "configured")), c.connections())
					},
					value: func() string { return str(d.get("compaction", "summaryModel")) },
					set: func(alias string) {
						if alias == "" {
							d.clear("compaction", "summaryModel")
						} else {
							d.set(alias, "compaction", "summaryModel")
						}
					},
				}.view()
			})
		})
	})
}

var fieldTitle = st.Of(kit.Font(12), st.LineHeight(1.4), st.FontWeight(st.Medium))

// gauge 是滑杆上方的名称和当前值。
func gauge(label string, value func() string) {
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween)).Children(func() {
		ui.Text(label).Style(kit.Font(13), st.FontWeight(st.Medium))
		ui.Text(value).Style(st.Padding(2, 7), st.Radius(8), st.Background(actionBg), kit.Font(12), st.LineHeight(1.3), st.FontWeight(st.Medium), st.MinWidth(px(41)), st.TextAlign(st.Center))
	})
}

// optionalField 描述一个可以留空的整数，留空表示自动。
type optionalField struct {
	label, unit            string
	low, high, step, width float32
	disabled               func() bool
	value                  func() any
	set                    func(any)
}

// optionalNumber 在失去焦点或按回车时写出，超出范围的值收进范围内，不是数字时恢复原值。
func optionalNumber(f optionalField) ui.Element {
	shown := func() string {
		if value, ok := f.value().(float64); ok {
			return formatNumber(value)
		}
		return ""
	}
	text := bind(shown)
	commit := func() {
		typed, saved := strings.TrimSpace(text.Peek()), ui.Untrack(shown)
		if typed == "" {
			if saved != "" {
				f.set(nil)
			}
			return
		}
		value, err := strconv.ParseFloat(typed, 64)
		if err != nil || math.IsNaN(value) || math.IsInf(value, 0) {
			text.Set(saved)
			return
		}
		next := min(max(math.Trunc(value), float64(f.low)), float64(f.high))
		text.Set(formatNumber(next))
		if formatNumber(next) != saved {
			f.set(next)
		}
	}
	live := func() {
		typed, saved := strings.TrimSpace(text.Peek()), ui.Untrack(shown)
		if typed == "" {
			if saved != "" {
				f.set(nil)
			}
			return
		}
		value, err := strconv.ParseFloat(typed, 64)
		if err != nil || math.IsNaN(value) || math.IsInf(value, 0) {
			return
		}
		if whole(value) && value >= float64(f.low) && value <= float64(f.high) && formatNumber(value) != saved {
			f.set(value)
		}
	}
	return spot(f.label, ui.Column()).Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
		ui.Text(f.label).Style(fieldTitle)
		box := unitInput(f.label, "自动", f.unit, text, f.disabled, live, commit, &stepper{label: f.label, text: text, low: float64(f.low), high: float64(f.high), step: float64(f.step), apply: func(float64) { live() }})
		if f.width > 0 {
			box.Style(st.Width(px(f.width)))
		}
	})
}

// unitInput 是右侧带单位的输入框，change 在输入合法值时即时同步，commit 在回车或失去焦点时规整。by 不为空时可以步进。
func unitInput(label, placeholder, unit string, text *ui.Signal[string], disabled func() bool, change, commit func(), by *stepper) ui.Element {
	if disabled == nil {
		disabled = never
	}
	unitPad := float32(9)
	if by != nil {
		unitPad = 3
	}
	box := ui.Row().Group()
	return box.Style(fieldBase, st.Padding(0), st.Width(st.Fill), st.MinHeight(atLeast(27)), st.Align(st.Center), st.FocusWithin(fieldRing), st.When(disabled, st.Opacity(0.5))).Children(func() {
		field := ui.TextInputBase(text).Placeholder(placeholder).OnSubmit(commit)
		if change != nil {
			field.OnChange(change)
		}
		field.OnFocus(func(in bool) {
			if !in {
				commit()
			}
		})
		field.Label(label).Disabled(disabled).FocusRing(false).Style(kit.Grow, st.MinWidth(0), st.Padding(0, 10), kit.Font(12.5), st.TextColor(kit.Text), st.PlaceholderColor(hintColor))
		if unit != "" {
			ui.Text(unit).Style(st.NoShrink(true), st.PaddingRight(unitPad), kit.Font(10), st.TextColor(kit.Tertiary))
		}
		if by != nil {
			by.keys(box, field.Element)
			by.arrows(field.Element)
		}
	})
}
