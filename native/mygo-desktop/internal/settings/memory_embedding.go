package settings

import (
	"cmp"
	"fmt"
	"math"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// embeddingKey 是嵌入模型的唯一标识。
func embeddingKey(ref doc) string {
	switch str(ref, "kind") {
	case "auto":
		return "auto"
	case "local":
		return "local:" + str(ref, "model")
	}
	return "provider:" + str(ref, "provider") + ":" + str(ref, "model")
}

func (m *memories) embeddingRef() doc {
	if ref := fields(m.draft.get("memory", "embeddingModel")); ref != nil {
		return ref
	}
	return doc{"kind": "local", "model": "multilingual-e5-small"}
}

func (m *memories) embeddingModels() []any {
	if status := m.embedding.get(); status != nil {
		return list(status, "models")
	}
	return list(m.draft.saved("models", "embeddingModels"))
}

// automatic 是选择「自动」时实际使用的模型。
func (m *memories) automatic() doc {
	if active := fields(m.embedding.get(), "activeModel"); active != nil && str(m.draft.saved("memory", "embeddingModel", "kind")) == "auto" {
		return active
	}
	for _, model := range m.embeddingModels() {
		if str(model, "ref", "kind") == "provider" && yes(model, "available") {
			return fields(model, "ref")
		}
	}
	return nil
}

func (m *memories) embeddingGroups() []modelGroup {
	current := m.embeddingRef()
	automatic := ""
	if ref := m.automatic(); ref != nil && str(current, "kind") == "auto" {
		automatic = embeddingKey(ref)
	}
	names := map[string]string{}
	for _, connection := range m.connections() {
		names[str(connection, "providerAlias")] = str(connection, "displayName")
	}
	var local, hosted []modelGroup
	index := map[string]*modelGroup{}
	known := map[string]bool{}
	for _, model := range m.embeddingModels() {
		ref := fields(model, "ref")
		if str(ref, "kind") == "auto" {
			continue
		}
		onDevice := str(model, "source") == "local"
		alias, endpoint, providerType := str(ref, "provider"), str(model, "endpoint"), str(model, "providerType")
		if providerType == "" {
			providerType = alias
		}
		groupKey := providerType + ":" + alias + ":" + endpoint
		if index[groupKey] == nil {
			group := modelGroup{key: groupKey, label: "本地模型", tone: "local"}
			if !onDevice {
				info := desk.ProviderOf(alias, providerType, endpoint)
				group.label, group.tone, group.icon = names[alias], info.Tone, info.IconID
				if group.label == "" {
					group.label = info.Label
				}
			}
			index[groupKey] = &group
		}
		key := embeddingKey(ref)
		item := modelOption{value: key, label: str(model, "displayName"), search: alias + " " + str(ref, "model"), disabled: !onDevice && at(model, "available") == false}
		switch {
		case key == automatic:
			item.value, item.trailing = "auto", "自动"
		case onDevice:
			var notes []string
			if size := num(model, "modelSizeBytes"); size > 0 {
				notes = append(notes, fmt.Sprintf("~%.0f MB", math.Round(size/(1<<20))))
			}
			if at(model, "installed") == false {
				notes = append(notes, "未下载")
			}
			item.trailing = strings.Join(notes, " · ")
		case item.disabled:
			item.trailing = "未配置"
		}
		known[item.value] = true
		index[groupKey].options = append(index[groupKey].options, item)
		if len(index[groupKey].options) == 1 {
			if onDevice {
				local = append(local, modelGroup{key: groupKey})
			} else {
				hosted = append(hosted, modelGroup{key: groupKey})
			}
		}
	}
	var groups []modelGroup
	for _, group := range append(local, hosted...) {
		groups = append(groups, *index[group.key])
	}
	if !known["auto"] {
		item := modelOption{value: "auto", label: "自动选择可用服务商"}
		if m.automatic() == nil {
			item.trailing = "暂无可用模型"
		}
		groups = append(groups, modelGroup{key: "auto", label: "服务商", tone: "local", options: []modelOption{item}})
	}
	if key := embeddingKey(current); key != "auto" && !known[key] {
		tone := "local"
		if provider := str(current, "provider"); provider != "" {
			tone = provider
		}
		groups = append([]modelGroup{{key: "current", label: "当前配置", tone: tone, options: []modelOption{{value: key, label: str(current, "model"), trailing: "当前配置"}}}}, groups...)
	}
	return groups
}

func (m *memories) embeddingModel() {
	d, project := m.draft, m.draft.project
	failed, catalogError, reading := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal(false)
	asked := map[string]bool{}
	current := func() doc { return m.embeddingRef() }
	local := func() bool { return str(current(), "kind") == "local" }
	described := func() any {
		ref := current()
		if str(ref, "kind") == "auto" {
			ref = m.automatic()
		}
		for _, model := range m.embeddingModels() {
			if ref != nil && embeddingKey(fields(model, "ref")) == embeddingKey(ref) {
				return model
			}
		}
		return nil
	}
	installed := func() bool {
		if !local() {
			return yes(described(), "available")
		}
		for _, status := range list(m.embedding.get(), "localModels") {
			if str(status, "descriptor", "ref", "model") == str(current(), "model") {
				return yes(status, "installed")
			}
		}
		return yes(described(), "installed")
	}
	operation := func(kind string) bool {
		running := fields(m.embedding.get(), "operation")
		return str(running, "kind") == kind && str(running, "state") == "running"
	}
	downloading := func() bool {
		return m.index.doing("download") || operation("download") && str(m.embedding.get(), "operation", "model") == str(current(), "model")
	}
	rebuilding := func() bool { return m.index.doing("rebuild") || operation("rebuild") }
	changed := func() bool {
		saved := fields(d.saved("memory", "embeddingModel"))
		return saved != nil && embeddingKey(saved) != embeddingKey(current())
	}
	canRebuild := func() bool {
		return !changed() && d.dirtyCount() == 0 && installed() && !m.index.busy() && !d.hooks.running()
	}
	// run 执行下载或重建，进行中可以取消。gen 防止取消后的旧回执再弹出错误提示。
	gen := 0
	run := func(name, done, problem, method string, args ...any) {
		if !m.index.start(name) {
			return
		}
		gen++
		mine := gen
		m.Client.Invoke(func(status doc, err error) {
			if mine != gen {
				return
			}
			m.index.finish(nil)
			if err != nil {
				detail := cleaned(err.Error())
				if detail != "" {
					failed.Set(problem + "：" + detail)
				} else {
					failed.Set(problem)
				}
				return
			}
			failed.Set("")
			m.embedding.use(status)
			m.notify("记忆", done, false)
		}, method, append([]any{project}, args...)...)
	}
	stop := func(idle, problem, method string, args ...any) {
		gen++
		m.Client.Invoke(func(result doc, err error) {
			m.index.finish(nil)
			if err != nil {
				detail := cleaned(err.Error())
				if detail != "" {
					failed.Set(problem + "：" + detail)
				} else {
					failed.Set(problem)
				}
				return
			}
			failed.Set("")
			m.embedding.use(fields(result, "status"))
			if yes(result, "cancelled") {
				idle = "已取消"
			}
			m.notify("记忆", idle, false)
		}, method, append([]any{project}, args...)...)
	}
	rebuild := func() {
		run("rebuild", "嵌入向量重建完成！", "嵌入向量重建失败，请重试。", "rebuildMemoryEmbeddingIndex")
	}
	// readCatalogs 在打开下拉框时读取各服务商的模型，同一份配置只读取一次，失败后可以再试。
	readCatalogs := func() {
		var waiting []any
		for _, connection := range m.connections() {
			if at(connection, "enabled") != false && yes(connection, "supportsEmbedding") && (!yes(connection, "requiresApiKey") || yes(connection, "hasCredential")) {
				waiting = append(waiting, connection)
			}
		}
		if len(waiting) == 0 || reading.Peek() {
			return
		}
		reading.Set(true)
		catalogError.Set("")
		left, problems := len(waiting), []string{}
		finish := func() {
			if left--; left > 0 {
				return
			}
			m.Client.Invoke(func(status doc, err error) {
				reading.Set(false)
				if err != nil {
					problems = append(problems, err.Error())
				} else {
					m.embedding.use(status)
				}
				catalogError.Set(strings.Join(problems, "；"))
			}, "memoryEmbeddingStatus", project)
		}
		for _, connection := range waiting {
			alias := str(connection, "providerAlias")
			key := fmt.Sprint(str(d.saved("configRevision")), alias, str(connection, "baseUrl"))
			if asked[key] {
				finish()
				continue
			}
			m.Client.Invoke(func(_ any, err error) {
				if asked[key] = err == nil; err != nil {
					name := str(connection, "displayName")
					if name == "" {
						name = alias
					}
					problems = append(problems, name+"："+err.Error())
				}
				finish()
			}, "fetchModelCatalog", project, alias)
		}
	}
	choose := func(key string) {
		if key == "" || key == embeddingKey(ui.Untrack(current)) {
			return
		}
		next := doc{"kind": "auto"}
		for _, model := range ui.Untrack(m.embeddingModels) {
			if key != "auto" && embeddingKey(fields(model, "ref")) == key {
				next = fields(model, "ref")
			}
		}
		set := func() { d.set(next, "memory", "embeddingModel") }
		if num(m.stats.value.Peek(), "memoryStats", "total") == 0 {
			set()
			return
		}
		m.ask(question{title: "切换嵌入模型？", text: "现有记忆会保留，但旧向量不能用于新模型的自动召回。保存设置后需要重建嵌入向量；重建完成前自动召回会暂停。", action: "确认切换", plain: true, yes: set})
	}
	small := st.Of(kit.Font(12), st.LineHeight(1.45), st.TextColor(kit.Tertiary))
	warning := func(text func() string, action string, disabled func() bool, act func()) {
		ui.Show(func() bool { return text() != "" }, func() {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
				ui.Text(text).Role(ui.RoleAlert).Style(kit.Grow, small, st.TextColor(kit.Red))
				button(action, quiet, act).Disabled(disabled)
			})
		})
	}
	cannot := func() bool { return !canRebuild() }
	section("嵌入模型", func() {
		form(func() {
			ui.Text(func() string {
				if local() {
					return "本地模型下载后可离线检索。"
				}
				return "查询及记忆正文会发送到所选服务商。"
			}).Style(caption)
			modelPicker{
				label: "选择嵌入模型", placeholder: "选择嵌入模型", disabled: d.locked, groups: m.embeddingGroups, opened: readCatalogs, set: choose,
				value: func() string { return embeddingKey(current()) },
				hint: func() string {
					switch {
					case str(current(), "kind") != "auto":
						return ""
					case described() != nil:
						return "自动"
					}
					return "暂无可用模型"
				},
			}.view()
			ui.Show(reading.Get, func() { ui.Text("正在读取服务商模型…").Role(ui.RoleStatus).Style(small) })
			alert(catalogError.Get)
			warning(func() string {
				status := m.embedding.get()
				if !yes(status, "needsRebuild") {
					return ""
				}
				if text := str(status, "degradedReason"); text != "" {
					return text
				}
				return "嵌入索引与当前模型不匹配，自动记忆召回已暂停。"
			}, "立即重建", cannot, rebuild)
			warning(func() string {
				status := m.embedding.get()
				if waiting := num(status, "pendingEntries"); waiting > 0 && !yes(status, "needsRebuild") {
					text := formatNumber(waiting) + " 条记忆尚未索引，未索引条目暂不能被语义搜索或自动召回命中。"
					if num(status, "indexedEntries") > 0 {
						text += "已索引条目仍可检索。"
					}
					return text
				}
				return ""
			}, "立即重建", cannot, rebuild)
			ui.Show(func() bool {
				return has(m.embedding.get(), "operation", "progress", "progress") && operation("download")
			}, func() {
				ui.Text(func() string {
					return fmt.Sprintf("正在下载模型… %.0f%%", num(m.embedding.get(), "operation", "progress", "progress")*100)
				}).Role(ui.RoleStatus).Style(small)
			})
			warning(func() string {
				if text := failed.Get(); text != "" {
					return text
				}
				if m.embedding.err.Get() != "" {
					return "暂时无法读取状态，请重试。"
				}
				return ""
			}, "重试", m.index.busy, func() { failed.Set(""); m.embedding.load() })
			ui.Show(func() bool { return local() && !installed() }, func() {
				ui.Show(downloading, func() {
					button("取消", quiet, func() {
						stop("当前没有正在进行的下载", "取消模型下载失败，请重试。", "cancelMemoryEmbeddingDownload", str(ui.Untrack(current), "model"))
					}).Label("取消下载").Style(st.AlignSelf(st.Start))
				}, func() {
					button("下载模型", quiet, func() {
						run("download", "本地模型已就绪", "嵌入模型下载失败，请重试。", "downloadMemoryEmbeddingModel", str(ui.Untrack(current), "model"))
					}).Disabled(func() bool { return m.index.busy() || d.hooks.running() }).Style(st.AlignSelf(st.Start))
				})
			})
			m.unusedLocalModels()
			ui.Show(rebuilding, func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text("正在重建嵌入向量...").Role(ui.RoleStatus).Style(small)
					button("取消", quiet, func() {
						stop("当前没有正在进行的更新", "取消嵌入向量重建失败，请重试。", "cancelMemoryEmbeddingRebuild")
					}).Label("取消重建")
				})
			})
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
				ui.Text("如有需要，手动重新生成所有记忆的嵌入向量。").Style(small, kit.Grow)
				button("重建嵌入向量", secondary, rebuild).Disabled(cannot)
			})
			ui.Show(func() bool { return d.dirtyCount() > 0 && changed() }, func() { ui.Text("模型选择还在草稿中，请先保存设置。").Style(small) })
		})
	})
}

// 只为已下载、未使用的本地模型提供清理入口。后端仍会在执行时复核活跃模型和索引任务。
func (m *memories) unusedLocalModels() {
	ui.Dynamic(func() {
		status := m.embedding.get()
		active := embeddingKey(fields(status, "activeModel"))
		chosen := embeddingKey(m.embeddingRef())
		saved := embeddingKey(fields(m.draft.saved("memory", "embeddingModel")))
		for _, item := range list(status, "localModels") {
			ref := fields(item, "descriptor", "ref")
			id, key := str(ref, "model"), embeddingKey(ref)
			if !yes(item, "installed") || str(ref, "kind") != "local" || id == "" || key == active || key == chosen || key == saved {
				continue
			}
			name := cmp.Or(str(item, "descriptor", "displayName"), id)
			iconButton("trash", "移除本地模型 "+name, quiet, func() {
				m.ask(question{
					title: "移除本地嵌入模型？", action: "确认移除",
					text: "将删除此档案下载的 " + name + " 模型文件。记忆内容会保留，再次使用需要重新下载。",
					yes: func() {
						m.index.run("delete", func(result doc) {
							m.embedding.use(fields(result, "status"))
							m.notify("记忆", "已移除 "+name+"，释放 "+formatBytes(int64(num(result, "bytesFreed"))), false)
						}, "deleteMemoryEmbeddingModel", m.draft.project, id)
					},
				})
			}).Style(st.AlignSelf(st.Start)).Disabled(func() bool {
				return m.index.busy() || m.draft.hooks.running() || str(m.embedding.get(), "operation", "state") == "running" || m.embedding.loading.Get()
			})
		}
	})
	alert(m.index.err.Get)
}
