package settings

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/parts"
)

func (p *providers) createDialog() {
	name, address, key, icon, format := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("chat_completions")
	busy, failed := ui.NewSignal(false), ui.NewSignal("")
	close := func() { p.creating.Set(false) }
	ready := func() bool { return !busy.Get() && !blank(name.Get()) && validURL(address.Get()) }
	submit := func() {
		if !ui.Untrack(ready) {
			return
		}
		busy.Set(true)
		failed.Set("")
		p.create(strings.TrimSpace(name.Peek()), strings.TrimSpace(address.Peek()), strings.TrimSpace(key.Peek()), format.Peek(), icon.Peek(), func(err error) {
			busy.Set(false)
			if err != nil {
				failed.Set(cleaned(err.Error()))
				return
			}
			key.Set("")
			close()
		})
	}
	p.c.layer(detail{label: "添加自定义服务商", width: 560, busy: busy.Get, close: close, edited: func() bool { return !blank(name.Get()) || !blank(address.Get()) || !blank(key.Get()) }}, func() {
		detailHeader("添加自定义服务商", "OpenAI 兼容中转站、代理或自部署网关", close)
		detailBody(func() {
			alert(failed.Get)
			ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(12)).Children(func() {
				labeled("名称", nil, func() {
					input("名称", "例如 我的中转站", name).OnSubmit(submit).AutoFocus().Disabled(busy).Style(fieldFont)
				})
				labeled("图标", nil, func() {
					iconPicker(icon.Get, icon.Set, busy.Get)
					ui.Text("为该服务商选择品牌图标。").Style(hint)
				})
				labeled("服务地址", nil, func() {
					input("服务地址", "https://api.example.com/v1", address).OnSubmit(submit).Disabled(busy).Style(fieldFont)
					ui.Show(func() bool { return !blank(address.Get()) && !validURL(address.Get()) }, func() {
						ui.Row().Style(warnHint).Children(func() {
							kit.Icon("info", 12)
							ui.Text("地址需要以 http:// 或 https:// 开头。").Style(kit.Grow)
						})
					})
				})
				labeled("API Key（可选）", nil, func() {
					secretField("API Key（可选）", key, fixed("留空，稍后在面板中填写"), busy.Get, func(field *ui.TextInputElement) { field.OnSubmit(submit) }, nil)
				})
				labeled("API 格式", nil, func() {
					choose("API 格式", func() []option {
						var options []option
						for _, item := range desk.APIFormats() {
							options = append(options, option{item.ID, item.Label})
						}
						return options
					}, format.Get, format.Set, busy.Get).Style(st.Width(st.Fill), kit.Font(kit.SizeSmall))
					ui.Text(func() string { return apiFormat(format.Get()).Description }).Style(hint)
				})
			})
			ui.Text("创建后可获取或手动添加模型。").Style(kit.Font(10.5), st.TextColor(kit.Tertiary))
		})
		detailFooter(func() {
			button("取消", secondary, close).Disabled(busy)
			button("添加", primary, submit).Busy(busy).Disabled(func() bool { return !ready() })
		})
	})
}

// modelProfile 是模型选项表单的全部内容。数值和思考参数留空表示自动。
type modelProfile struct {
	context, output, input, format, vision, headers string
	tools, reasoning                                bool
	thinking                                        [7]string
}

var thinkingLevels = [7]option{{"off", "关闭思考"}, {"minimal", "最少"}, {"low", "较少"}, {"medium", "适中"}, {"high", "较多"}, {"xhigh", "很多"}, {"max", "最多"}}

// profileOf 从已保存的配置还原表单。
func profileOf(model, saved any, format string) modelProfile {
	amount := func(key string) string {
		if value, ok := at(saved, key).(float64); ok {
			return formatNumber(value)
		}
		return ""
	}
	p := modelProfile{context: amount("contextWindow"), output: amount("maxOutputTokens"), input: amount("maxInputTokens"), format: "provider_default", vision: "auto"}
	p.tools, _ = first(at(model, "capabilities", "tools"), at(model, "supportsTools"), true).(bool)
	p.reasoning, _ = first(at(model, "capabilities", "reasoning"), len(list(model, "efforts")) > 0).(bool)
	if at(model, "apiBackend") != nil {
		p.format = format
	}
	if vision, ok := at(saved, "capabilities", "vision").(bool); ok {
		p.vision = map[bool]string{true: "enabled", false: "disabled"}[vision]
	}
	for i, level := range thinkingLevels {
		p.thinking[i] = str(saved, "thinkingLevelMap", level.value)
	}
	if headers := fields(model, "headers"); len(headers) > 0 {
		text, _ := json.MarshalIndent(headers, "", "  ")
		p.headers = string(text)
	}
	return p
}

// saved 是写入模型档案的内容，留空的字段不写。auto 是推荐配置，与它相同时清掉全部自定义内容。
func (p modelProfile) saved(before any, auto modelProfile) doc {
	amount := func(text string) any {
		if value, err := strconv.ParseFloat(strings.TrimSpace(text), 64); err == nil && value > 0 && value == math.Trunc(value) {
			return value
		}
		return nil
	}
	levels := doc{}
	for i, level := range thinkingLevels {
		if text := strings.TrimSpace(p.thinking[i]); text != "" {
			levels[level.value] = text
		} else if has(before, "thinkingLevelMap", level.value) && at(before, "thinkingLevelMap", level.value) == nil && p != auto {
			levels[level.value] = desk.Null // 配置文件里声明模型不支持这一档，表单没有对应的写法。
		}
	}
	traits := maps.Clone(fields(before, "capabilities"))
	if traits == nil {
		traits = doc{}
	}
	for _, key := range []string{"vision", "tools", "reasoning"} {
		delete(traits, key)
	}
	if p.vision != "auto" {
		traits["vision"] = p.vision == "enabled"
	}
	if !p.tools {
		traits["tools"] = false
	}
	if p.reasoning != auto.reasoning {
		traits["reasoning"] = p.reasoning
	}
	next := given(doc{"contextWindow": amount(p.context), "maxInputTokens": amount(p.input), "maxOutputTokens": amount(p.output), "capabilities": traits})
	if len(levels) > 0 {
		next["thinkingLevelMap"] = levels
	}
	return next
}

func parseHeaders(text string) (doc, error) {
	headers := doc{}
	if blank(text) {
		return headers, nil
	}
	if !json.Valid([]byte(text)) {
		return nil, errors.New("自定义请求头格式有误，请检查 JSON 的引号和逗号。")
	}
	var values map[string]any
	reader := json.NewDecoder(strings.NewReader(text))
	reader.UseNumber() // 数字按填写的原文发送。
	if err := reader.Decode(&values); err != nil || values == nil {
		return nil, errors.New(`自定义请求头需要填写 JSON 对象，如 {"X-Custom-Header": "value"}。`)
	}
	for key, value := range values {
		switch value.(type) {
		case string, json.Number, bool:
			headers[key] = fmt.Sprint(value)
		default:
			return nil, fmt.Errorf("请求头「%s」的值需要是文本。", key)
		}
	}
	return headers, nil
}

func (p *providers) optionsDialog(alias string) {
	e := p.peek()
	var model any
	if e.group != nil {
		if i := slices.IndexFunc(e.group.models, func(item any) bool { return str(item, "alias") == alias }); i >= 0 {
			model = e.group.models[i]
		}
	}
	close := func() { p.options.Set("") }
	if model == nil {
		ui.Current().After(0, close)
		return
	}
	id := str(model, "model")
	format := recommendedFormat(cmp.Or(str(e.connection(), "providerType"), e.item.Type), e.protocol())
	if backend := cmp.Or(str(model, "apiBackend"), str(e.connection(), "apiBackend")); backend != "" {
		format = formatOf(e.protocol(), backend)
	}
	var auto doc
	for _, item := range ui.Untrack(p.models) {
		if str(item, "id") == id {
			auto = item
		}
	}
	saved := ui.Untrack(func() any { return p.c.draft.saved("models", "modelProfiles", e.group.alias, id) })
	start := profileOf(model, saved, format)
	form := ui.NewSignal(start)
	change := func(edit func(*modelProfile)) { next := form.Peek(); edit(&next); form.Set(next) }
	initial := modelProfile{format: "provider_default", vision: "auto", tools: true, reasoning: yes(auto, "supportsThinking")}
	busy, failed := ui.NewSignal(false), ui.NewSignal("")
	submit := func() {
		if busy.Peek() {
			return
		}
		next := form.Peek()
		for _, field := range []struct{ label, raw string }{
			{"上下文窗口", next.context}, {"最大输入令牌数", next.input}, {"最大输出令牌数", next.output},
		} {
			trimmed := strings.TrimSpace(field.raw)
			if trimmed == "" {
				continue
			}
			v, err := strconv.Atoi(trimmed)
			if err != nil || v <= 0 {
				failed.Set(field.label + "需要填写正整数")
				return
			}
		}
		headers, err := parseHeaders(next.headers)
		if err != nil {
			failed.Set(err.Error())
			return
		}
		busy.Set(true)
		failed.Set("")
		p.saveOptions(e, model, next, headers, initial, func(err error) {
			busy.Set(false)
			if err != nil {
				failed.Set(cleaned(err.Error()))
				return
			}
			close()
		})
	}
	p.c.layer(detail{label: "模型设置", width: 560, busy: busy.Get, close: close, edited: func() bool { return form.Get() != start }}, func() {
		detailHeader("模型设置", str(model, "displayName"), close)
		detailBody(func() {
			group := func(title func() string, about string, content func()) {
				ui.Column().Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(8)).Children(func() {
					ui.Column().Style(st.Width(st.Fill), st.Gap(2)).Children(func() {
						ui.Text(title).Role(ui.RoleHeading).Style(kit.Font(kit.SizeSmall), st.FontWeight(st.Medium))
						ui.Text(about).Style(tiny)
					})
					content()
				})
			}
			group(fixed("模型能力"), "按模型实际支持的功能设置，开启不会增加模型本身的能力。", func() {
				ui.Column().Style(st.Width(st.Fill), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Overflow(st.Clip)).Children(func() {
					trait := func(icon, label, about string, divided bool, control func()) {
						row := ui.Row().Style(st.Width(st.Fill), st.MinHeight(52), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(16), st.Padding(9, 12))
						if divided {
							row.Style(st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle))
						}
						row.Children(func() {
							ui.Row().Style(kit.Grow, st.Align(st.Center), st.Gap(10)).Children(func() {
								kit.Icon(icon, 14).Style(st.TextColor(kit.Tertiary))
								ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
									ui.Text(label).Style(kit.Font(kit.SizeSmall), st.FontWeight(st.Medium))
									ui.Text(about).Style(tiny, st.SingleLine(true))
								})
							})
							control()
						})
					}
					trait("eye", "图片输入", "自动时按模型目录判断", false, func() {
						choose("图片输入", fixed([]option{{"auto", "自动"}, {"enabled", "启用"}, {"disabled", "禁用"}}), func() string { return form.Get().vision }, func(value string) { change(func(f *modelProfile) { f.vision = value }) }, busy.Get).Style(st.Width(120))
					})
					trait("wrench", "工具调用", "允许模型调用工具与 MCP", true, func() {
						toggle("工具调用", func() bool { return form.Get().tools }, func(on bool) { change(func(f *modelProfile) { f.tools = on }) }, busy.Get)
					})
					trait("brain-spark", "深度思考", "开启后可在输入框选择推理强度", true, func() {
						toggle("深度思考", func() bool { return form.Get().reasoning }, func(on bool) { change(func(f *modelProfile) { f.reasoning = on }) }, busy.Get)
					})
				})
			})
			entry := func(label, placeholder string, value func(*modelProfile) *string) *ui.TextInputElement {
				field := textField(label, placeholder, func() string { f := form.Get(); return *value(&f) }, func(text string) { change(func(f *modelProfile) { *value(f) = text }) })
				field.OnSubmit(submit).Disabled(busy)
				return field
			}
			group(fixed("文本容量"), "单位：tokens。留空自动设置。", func() {
				amount := func(label, key string, value func(*modelProfile) *string) {
					placeholder := "自动"
					if current := int(num(model, key)); current > 0 && !(key == "contextWindow" && yes(model, "contextWindowIsFallback")) {
						placeholder = "自动：" + parts.Grouped(current)
					}
					ui.Column().Style(st.MinWidth(0), st.Gap(5)).Children(func() {
						ui.Text(label).Style(kit.Font(kit.SizeCaption), st.TextColor(kit.Secondary))
						entry(label, placeholder, value)
					})
				}
				ui.Box().Style(st.Width(st.Fill), st.Columns(st.RepeatAutoFit(st.Fr(1).Min(126))), st.GapY(10), st.GapX(12)).Children(func() {
					amount("上下文容量", "contextWindow", func(f *modelProfile) *string { return &f.context })
					amount("单次回复上限", "maxOutputTokens", func(f *modelProfile) *string { return &f.output })
					amount("单次输入上限", "", func(f *modelProfile) *string { return &f.input })
				})
			})
			group(fixed("请求格式"), "连接当前使用 "+apiFormat(format).Label+"，通常保持跟随即可。", func() {
				choose("当前模型的请求格式", func() []option { return append([]option{{"provider_default", "跟随连接设置"}}, e.formats()...) }, func() string { return form.Get().format }, func(value string) { change(func(f *modelProfile) { f.format = value }) }, busy.Get).Style(st.Width(st.Fill))
			})
			ui.DynamicOn(func() bool { return form.Get().reasoning }, func(reasoning bool) {
				about := "深度思考已关闭，这些参数在开启后才会生效。"
				if reasoning {
					about = "留空自动适配；需要覆盖时，按服务商文档填写各档参数值。"
				}
				group(fixed("思考强度参数"), about, func() {
					ui.Box().Style(st.Width(st.Fill), st.Columns(st.RepeatAutoFit(st.Fr(1).Min(182))), st.GapY(8), st.GapX(16)).Children(func() {
						for i, level := range thinkingLevels {
							ui.Row().Style(st.MinWidth(0), st.Align(st.Center), st.Gap(10)).Children(func() {
								ui.Text(level.label).Style(st.Width(56), st.NoShrink(true), kit.Font(10.5), st.TextColor(kit.Secondary))
								entry(level.label, thinkingHint(model, level.value), func(f *modelProfile) *string { return &f.thinking[i] }).Style(kit.Grow)
							})
						}
					})
				})
			})
			group(func() string {
				if blank(form.Get().headers) {
					return "自定义请求头"
				}
				return "自定义请求头 · 已自定义"
			}, "按服务商要求填写 JSON，仅用于当前模型。", func() {
				text := bind(func() string { return form.Get().headers })
				textArea("自定义请求头（JSON）", "{\n  \"X-Custom-Header\": \"value\"\n}", text).OnChange(func() { failed.Set(""); change(func(f *modelProfile) { f.headers = text.Peek() }) }).Disabled(busy).Style(st.MinHeight(px(104)))
			})
			alert(failed.Get)
		})
		detailFooter(func() {
			ui.Show(func() bool { return form.Get() != initial }, func() {
				button("恢复推荐配置", quiet, func() { form.Set(initial); failed.Set("") }).Disabled(busy)
			})
			ui.Box().Style(kit.Grow)
			button("取消", secondary, close).Disabled(busy)
			button("保存", primary, submit).Busy(busy).Disabled(busy)
		})
	})
}

func thinkingHint(model any, level string) string {
	native, known := at(model, "thinkingLevelMap", level), has(model, "thinkingLevelMap", level)
	switch {
	case known && native == nil:
		return "自动：不支持"
	case known:
		return fmt.Sprint("自动：", native)
	case level == "off":
		return "自动：不可关闭"
	}
	return "留空使用自动推导"
}

// saveOptions 写入一个模型的选项。测试结果对应旧的选项，写入后清除。
func (p *providers) saveOptions(e providerEntry, model any, next modelProfile, headers doc, auto modelProfile, done func(error)) {
	input := e.choiceInput(model)
	delete(input, "apiBackend")
	input["supportsTools"], input["supportsThinking"], input["headers"] = next.tools, next.reasoning, headers
	if next.format != "provider_default" {
		input["apiBackend"] = apiFormat(next.format).APIBackend
	}
	alias, id := e.group.alias, str(model, "model")
	p.c.draft.saveModels(func(snapshot doc) doc {
		before := at(snapshot, "models", "modelProfiles", alias, id)
		profile := next.saved(before, auto)
		if shown := at(before, "showInPicker"); shown != nil {
			profile["showInPicker"] = shown
		}
		input["modelProfile"] = profile
		return doc{"upserts": []any{input}, "removeAliases": []any{}}
	}, func(result doc, err error) {
		if err == nil && str(result, "status") != "committed" {
			err = errors.New(cmp.Or(str(result, "message"), "模型选项保存失败，请重试。"))
		}
		if tested := p.tests.Peek(); err == nil && tested.alias == alias && tested.model == str(model, "alias") {
			p.resetTest()
		}
		done(err)
	})
}
