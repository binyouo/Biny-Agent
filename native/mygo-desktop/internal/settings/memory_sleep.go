package settings

import (
	"fmt"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var sleepStages = map[string]string{"exact": "精确去重", "expired": "清理过期", "similarity": "相似合并", "purge": "清理旧归档"}

func (m *memories) sleep() {
	d := m.draft
	on := func() bool { return yes(d.get("memory", "sleepEnabled")) }
	last := func() doc { return fields(m.status.Get(), "lastRun") }
	ui.Column().Role(ui.RoleGroup).Label("记忆睡眠").Style(st.Width(st.Fill), st.Gap(px(8))).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(16), st.Padding(0, 2)).Children(func() {
			ui.Text("记忆睡眠").Role(ui.RoleHeading).Style(heading)
			ui.Text(func() string {
				status := m.status.Get()
				if status == nil {
					return ""
				}
				text, at := "", str(d.get("memory", "sleepTime"))
				if m.archive.ready.Get() {
					text = fmt.Sprintf("已归档 %d · ", m.archive.get().Total)
				}
				runs := append([]any{}, list(status, "sleepRuns")...)
				if run := fields(status, "lastRun"); run != nil {
					runs = append(runs, run)
				}
				return text + "下次：" + nextSleep(time.Now(), at, runs) + " " + at
			}).Style(faint)
		})
		form(func() {
			ui.Column().Style(st.Width(st.Fill), pad(12, 0)).Children(func() {
				plainSwitch("启用每日记忆整理", "定时合并重复项、归档过期记忆；错过时间会在下次启动时补跑，归档内容可恢复。", on, func(value bool) { d.set(value, "memory", "sleepEnabled") }, d.locked)
			})
			ui.Show(on, func() {
				ui.Column().Style(st.Width(st.Fill), st.Gap(px(24))).Children(func() {
					m.sleepState(last)
					fieldRow("触发时间", "每天按本地时间执行。", func() {
						timeField("触发时间", func() string { return str(d.get("memory", "sleepTime")) }, func(value string) { d.set(value, "memory", "sleepTime") }, func() bool { return m.paused() || d.locked() })
					})
					subheading := st.Of(kit.Font(14), st.LineHeight(1.43), st.FontWeight(st.Medium))
					ui.Column().Style(st.Width(st.Fill), st.Gap(16)).Children(func() {
						ui.Text("保留策略").Role(ui.RoleHeading).Style(subheading)
						m.count("临时记忆 TTL（天）", "超过该天数仍未被访问的临时记忆会被归档。", "temporaryTtl", 1, 3650)
						m.count("归档保留（天）", "到期永久删除，无法恢复。", "archiveRetentionDays", 1, 3650)
					})
					ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
						ui.Text("相似度与 LLM 合并参数").Role(ui.RoleHeading).Style(subheading)
						m.scale("相似度合并阈值", "高于此值直接合并，不调用模型。", "similarityMergeThreshold", 80, 100, 100, "", "")
						merging := func() bool { return yes(d.get("memory", "useLlm")) }
						ui.Column().Style(st.Width(st.Fill), pad(12, 0)).Children(func() {
							plainSwitch("使用 LLM 合并模糊相似的条目", "", merging, func(value bool) { d.set(value, "memory", "useLlm") }, d.locked)
						})
						ui.Show(merging, func() {
							ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
								m.scale("LLM 合并下界", "此值与上方阈值之间，由记忆工具模型判断是否合并。", "llmMergeLow", 70, 95, 100, "", "")
								m.count("LLM 单次批量大小", "每批交给模型的记忆条数上限。", "llmBatchSize", 1, 100)
							})
						})
					})
					button("导出记忆快照", secondary, m.export).Disabled(m.busy).Busy(func() bool { return m.work.doing("export") }).Style(st.AlignSelf(st.Start))
					m.archived()
					m.history()
				})
			})
		})
	})
}

// sleepState 是正在进行和上一次的整理，以及立即执行、预览。
func (m *memories) sleepState(last func() doc) {
	running := func() bool { return str(m.status.Get(), "state") == "running" }
	quietText := st.Of(kit.Font(12), st.LineHeight(1.45), st.TextColor(kit.Tertiary))
	run := func() {
		m.preview.Set(nil)
		m.act("sleep", func(next doc) string {
			m.stats.use(next)
			switch run := fields(next, "maintenance", "lastRun"); str(run, "status") {
			case "failed":
				reason := str(run, "error")
				if reason == "" {
					reason = "请查看近期运行"
				}
				return "记忆整理失败：" + reason
			case "cancelled":
				return "记忆整理已取消"
			}
			return "记忆整理已完成"
		}, "runMemorySleep")
	}
	stopped := func() bool { return running() || m.paused() }
	stage := func() string { return sleepStages[str(m.status.Get(), "progressStage")] }
	ui.Show(func() bool { return running() && stage() != "" }, func() {
		ui.Text(func() string {
			r := last()
			return fmt.Sprintf("当前阶段：%s · 已归档 %.0f 条 · 精确重复 %.0f · 过期 %.0f · 相似合并 %.0f · LLM 合并 %.0f", stage(), num(r, "archived"), num(r, "archivedExact"), num(r, "archivedExpired"), num(r, "archivedSimilarity"), num(r, "archivedLlm"))
		}).Role(ui.RoleStatus).Style(quietText)
	})
	alert(func() string {
		if message := m.statusError.Get(); message != "" {
			return "记忆整理状态读取失败：" + message
		}
		return ""
	})
	ui.Show(func() bool { return last() != nil }, func() {
		small := st.Of(kit.Font(11), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
		ui.Column().Style(st.Width(st.Fill), st.Padding(12), st.Gap(4), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Soft)).Children(func() {
			ui.Text(func() string { return "上次：" + str(last(), "status") + "（" + str(last(), "trigger") + "）" }).Style(kit.Font(12), st.FontWeight(st.Bold))
			ui.Text(func() string { return moment(str(last(), "startedAt")) }).Style(small)
			ui.Text(func() string {
				r := last()
				text := fmt.Sprintf("检查 %.0f 条 · 归档 %.0f 条完全重复、%.0f 条过期、%.0f 条近似、%.0f 条 LLM 合并", num(r, "examined"), num(r, "exact"), num(r, "expired"), num(r, "similarity"), num(r, "llm"))
				if failed := num(r, "synthesisFailed"); failed > 0 {
					text += fmt.Sprintf(" · %.0f 条合成失败", failed)
				}
				return text
			}).Style(small)
			ui.Show(func() bool { return num(last(), "inputTokens") > 0 || num(last(), "outputTokens") > 0 }, func() {
				ui.Text(func() string { return tokensText(last()) }).Style(small)
			})
			ui.Show(func() bool { return str(last(), "error") != "" }, func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text(func() string { return "整理失败：" + str(last(), "error") }).Role(ui.RoleAlert).Selectable().Style(kit.Grow, kit.Font(12), st.TextColor(kit.Red))
					ui.Show(func() bool { return str(last(), "status") == "failed" }, func() { button("重试整理", quiet, run).Disabled(stopped) })
				})
			})
		})
	})
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(12)).Children(func() {
		button("立即运行睡眠周期", secondary, run).Disabled(stopped).Busy(running)
		button("预览下一次周期", quiet, func() {
			m.preview.Set(nil)
			m.Client.Invoke(func(next doc, err error) {
				if err != nil {
					m.notify("记忆", err.Error(), true)
					return
				}
				m.preview.Set(next)
			}, "previewMemorySleep", m.draft.project)
		}).Disabled(stopped)
		ui.Show(running, func() {
			button("取消", quiet, func() {
				m.Client.Invoke(func(result doc, err error) {
					switch {
					case err != nil:
						m.notify("记忆", err.Error(), true)
					case yes(result, "cancelled"):
						m.notify("记忆", "已取消记忆整理", false)
					default:
						m.notify("记忆", "当前没有正在进行的整理", false)
					}
				}, "cancelMemorySleep", m.draft.project)
			}).Label("取消整理")
		})
	})
	ui.Show(func() bool { return m.preview.Get() != nil }, func() {
		ui.Text(func() string { return previewText(m.preview.Get()) }).Role(ui.RoleStatus).Style(quietText, st.LineHeight(1.6))
	})
}

func tokensText(value doc) string {
	return fmt.Sprintf("输入 %.0f tokens · 输出 %.0f tokens", num(value, "inputTokens"), num(value, "outputTokens"))
}

func previewText(p doc) string {
	if skipped := str(p, "skipped"); skipped != "" || !yes(p, "available") {
		if skipped == "" {
			skipped = "当前无法预览整理"
		}
		return "本次预览已跳过：" + skipped
	}
	archive := num(p, "temporaryToArchive")
	if has(p, "archiveProposed") {
		archive = float64(len(list(p, "archiveProposed")))
	}
	lines := []string{fmt.Sprintf("拟归档 %.0f 条 · 拟合成 %d 条 · 将删除 %.0f 条旧归档", archive, len(list(p, "synthesisProposed")), num(p, "archivedToDelete"))}
	if num(p, "inputTokens") > 0 || num(p, "outputTokens") > 0 {
		lines = append(lines, tokensText(p))
	}
	for _, entry := range list(p, "synthesisProposed") {
		lines = append(lines, "+ "+str(entry, "content"))
	}
	return strings.Join(lines, "\n")
}

// foldout 是展开次要内容的一行，箭头在展开时向上。
func foldout(icon string, label func() string, open *ui.Signal[bool], content func()) {
	ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
		ui.ButtonBase().Role(ui.RoleDisclosure).Label(label).Expanded(open).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(
			st.Direction(st.Horizontal), st.AlignSelf(st.Start), st.MinHeight(px(32)), pad(0, 8), st.Align(st.Center), st.Gap(6), st.Radius(8), st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), focusOutline, colors(fast),
		).Children(func() {
			ui.Box().Style(st.Size(12), st.When(open, st.Rotate(180)), colors(fast)).Children(func() { kit.Icon("chevron", 12) })
			kit.Icon(icon, 12)
			ui.Text(label).Style(kit.Font(13))
		})
		ui.Show(open.Get, content)
	})
}

// retryLine 是一行错误和紧跟其后的重试。
func retryLine(message func() string, retry func()) {
	ui.Show(func() bool { return message() != "" }, func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			ui.Text(message).Role(ui.RoleAlert).Selectable().Style(st.Shrink(1), st.MinWidth(0), kit.Font(12), st.TextColor(kit.Red))
			textButton("重试", retry)
		})
	})
}

func (m *memories) archived() {
	ui.Watch(m.archiveOpen.Get, func(open, _ bool) {
		if open {
			m.archive.load()
		}
	})
	ui.Show(func() bool { return m.restored.Get() != "" }, func() { ui.Text(m.restored.Get).Role(ui.RoleStatus).Style(caption) })
	foldout("archive", func() string {
		if m.archive.ready.Get() {
			return fmt.Sprintf("归档记忆（%d）", m.archive.get().Total)
		}
		return "归档记忆"
	}, m.archiveOpen, func() {
		ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
			retryLine(m.archive.err.Get, m.archive.load)
			ui.Show(m.archive.loading.Get, func() { ui.Text("正在读取归档…").Role(ui.RoleStatus).Style(faint) })
			ui.Show(func() bool { return m.archive.ready.Get() && len(m.archive.get().Entries) == 0 }, func() { ui.Text("暂无归档记忆。").Style(faint) })
			ui.For(func() []memoryEntry { return m.archive.get().Entries }, func(e memoryEntry) string { return e.ID }, func(e memoryEntry) {
				ui.Row().Role(ui.RoleGroup).Label(e.Content).Style(entryBox).Children(func() {
					ui.Column().Style(kit.Grow, st.Gap(7)).Children(func() {
						ui.Text(e.Content).Selectable().Style(st.LineHeight(1.5))
						ui.Text(func() string { return m.archiveNote(e) }).Style(kit.Font(10), st.TextColor(kit.Tertiary))
					})
					button("恢复", secondary, func() { m.restore(e) }).Disabled(m.busy)
				})
			})
			ui.Show(func() bool { return m.archive.get().Total > archivePageSize }, func() {
				pager("归档记忆", func() (int, int) {
					page := m.archive.get()
					return page.Offset / archivePageSize, (page.Total + archivePageSize - 1) / archivePageSize
				}, m.archive.loading.Get, func(next int) { m.archiveWanted = next; m.archive.load() })
			})
		})
	})
}

// archiveNote 说明归档原因和时间。合并进其他记忆的条目指向最终保留的那一条。
func (m *memories) archiveNote(e memoryEntry) string {
	reason := e.ArchivedReason
	switch reason {
	case "updated":
		reason = "更新前版本"
	case "":
		reason = "手动"
	}
	note := reason + " · "
	if e.ArchivedAt != "" {
		note += moment(e.ArchivedAt)
	}
	if e.MergedInto == "" {
		return note
	}
	final, depth := e.MergedInto, 0
	if chain, ok := m.archive.get().Chains[e.ID]; ok {
		final, depth = chain.FinalID, chain.Depth
	}
	note += " · → #" + final[max(0, len(final)-6):]
	if depth > 1 {
		note += fmt.Sprintf("（链深度 %d）", depth)
	}
	return note
}

func (m *memories) restore(e memoryEntry) {
	m.act("archive", func(next doc) string {
		notice := ""
		if target := str(next, "mergedTarget", "content"); target != "" {
			if notice = "此条记忆曾合并到仍在使用的记忆「" + target + "」。如不再需要，可手动删除该合并项。"; e.ArchivedReason == "updated" {
				notice = "当前版本「" + target + "」仍在使用，请核对是否需要保留。"
			}
		}
		m.restored.Set(notice)
		return "记忆已恢复"
	}, "archiveMemoryEntry", e.ID, false)
}

func (m *memories) history() {
	ui.Watch(m.runsOpen.Get, func(open, _ bool) {
		if open {
			m.runs.load()
		}
	})
	foldout("clock", func() string {
		if m.runsOpen.Get() && m.runs.ready.Get() {
			return fmt.Sprintf("近期运行（%d）", len(m.runs.get()))
		}
		return "近期运行"
	}, m.runsOpen, func() {
		ui.Column().Style(st.Width(st.Fill), st.Gap(7)).Children(func() {
			retryLine(m.runs.err.Get, m.runs.load)
			ui.Show(func() bool { return m.runs.loading.Get() && !m.runs.ready.Get() }, func() { ui.Text("正在读取运行历史…").Role(ui.RoleStatus).Style(faint) })
			ui.For(m.runs.get, func(run doc) string { return str(run, "id") }, func(run doc) {
				text := fmt.Sprintf("%s · %s · %s · 归档 %.0f 条", moment(str(run, "startedAt")), str(run, "status"), str(run, "trigger"), num(run, "archived"))
				if failed := num(run, "synthesisFailed"); failed > 0 {
					text += fmt.Sprintf(" · %.0f 条合成失败", failed)
				}
				ui.Text(text).Style(kit.Font(11), st.TextColor(kit.Tertiary))
			})
		})
	})
}
