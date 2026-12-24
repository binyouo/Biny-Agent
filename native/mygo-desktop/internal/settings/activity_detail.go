package settings

import (
	"bytes"
	"cmp"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"slices"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type activityReading struct {
	session, event, snapshot string
	daily                    bool
}

// 只接收展示会用到的字段。截图按 ID 通过后端读取，不解析本地文件路径。
type activitySessionDetail struct {
	ID, StartedAt, EndedAt string
	EventCount             int
	Analysis               struct{ Title, Description, Summary string }
	Events                 []activitySearchResult
	Snapshots              []activitySnapshot
}

type activitySnapshot struct {
	ID, SessionID, CapturedAt string
	Width, Height             int
}

type dailyMemoryNote struct{ DateKey, Content string }

func (e activitySearchResult) title() string {
	return cmp.Or(e.Summary, e.WindowTitle, e.URL, e.OCRText, e.EventType, "活动记录")
}

func (e activitySearchResult) meta() string {
	return strings.Trim(strings.Join([]string{e.Application, formatImportTime(e.OccurredAt)}, " · "), " ·")
}

func (a *activityPage) openSessionButton(target activityReading) {
	if target.session != "" {
		button("查看详情", secondary, func() { a.reading.Set(target) }).Disabled(a.clear.busy)
	}
}

func (a *activityPage) readingDialog(target activityReading) {
	if !target.daily && target.session == "" {
		return
	}
	closeDialog := func() { a.reading.Set(activityReading{}) }
	label := "活动会话详情"
	if target.daily {
		label = "今日记忆"
	}
	a.layer(detail{label: label, width: 760, close: closeDialog}, func() {
		detailHeader(label, "", closeDialog)
		detailBody(func() {
			if target.daily {
				activityRead(a.Center, "dailyMemoryNote", "today", func(n dailyMemoryNote) {
					if n.DateKey != "" {
						note(n.DateKey)
					}
					if strings.TrimSpace(n.Content) == "" {
						note("今天还没有记忆笔记。")
						return
					}
					ui.Text(n.Content).Selectable().PreserveSpaces().Style(kit.TextProse)
				})
				return
			}
			activityRead(a.Center, "activitySessionDetail", target.session, func(d activitySessionDetail) {
				if d.ID != target.session {
					note("活动会话不存在或已被清理。")
					return
				}
				meta := formatImportTime(d.StartedAt)
				if d.EndedAt != "" {
					meta += " · " + formatActivityDuration(d.StartedAt, d.EndedAt)
				}
				ui.Column().Style(st.Width(st.Fill), st.Gap(4)).Children(func() {
					ui.Text(cmp.Or(d.Analysis.Title, "会话记录")).Selectable().Style(heading)
					ui.Text(meta).Style(caption)
				})
				if summary := cmp.Or(d.Analysis.Summary, d.Analysis.Description); summary != "" {
					ui.Text(summary).Selectable().PreserveSpaces().Style(kit.TextProse)
				}
				a.snapshotViewer(d, target.snapshot)
				activityEvents(d, target.event)
			})
		})
	})
}

// 每次打开都创建独立的读取状态。关闭弹窗或切换截图后，迟到的结果不再保留。
func activityRead[T any](c *Center, method, id string, show func(T)) {
	r := newRemote[T](c, method, func() []any { return []any{id} })
	ui.OnCleanup(ui.Current().After(0, r.load))
	ui.OnCleanup(r.reset)
	ui.Dynamic(func() {
		switch {
		case r.loading.Get():
			note("正在读取…")
		case r.err.Get() != "":
			failure(r.err.Get, r.load)
		case r.ready.Get():
			show(r.get())
		}
	})
}

func activityEvents(d activitySessionDetail, selected string) {
	const pageSize = 20
	count := len(d.Events)
	if count == 0 {
		note("此会话没有可显示的活动事件。")
		return
	}
	match := slices.IndexFunc(d.Events, func(e activitySearchResult) bool { return e.ID == selected })
	page := ui.NewSignal(max(0, match) / pageSize)
	title := fmt.Sprintf("活动事件（%d）", count)
	if d.EventCount > count {
		title = fmt.Sprintf("活动事件（已返回 %d / %d）", count, d.EventCount)
	}
	sectionWith(title, func() {
		if count > pageSize {
			pager("活动事件", func() (int, int) { return page.Get(), (count + pageSize - 1) / pageSize }, never, page.Set)
		}
	}, func() {
		ui.DynamicOn(page.Get, func(index int) {
			start := index * pageSize
			rows(func() {
				for _, event := range d.Events[start:min(start+pageSize, count)] {
					if event.SessionID != "" && event.SessionID != d.ID {
						continue
					}
					ui.Column().Style(st.Width(st.Fill), pad(10, 16), st.Gap(4), st.When(selected != "" && event.ID == selected, st.Background(kit.AccentSoft))).Children(func() {
						note(event.meta())
						ui.Text(event.title()).Selectable().Style(kit.TextProse)
						for _, text := range []string{event.WindowTitle, event.URL, event.OCRText} {
							if text != "" && text != event.title() {
								ui.Text(text).Selectable().PreserveSpaces().Style(caption)
							}
						}
					})
				}
			})
		})
	})
}

func (a *activityPage) snapshotViewer(d activitySessionDetail, selected string) {
	var shots []activitySnapshot
	for _, shot := range d.Snapshots {
		if shot.ID != "" && shot.SessionID == d.ID {
			shots = append(shots, shot)
		}
	}
	if len(shots) == 0 {
		return
	}
	index := ui.NewSignal(max(0, slices.IndexFunc(shots, func(s activitySnapshot) bool { return s.ID == selected })))
	sectionWith("会话截图", func() {
		if len(shots) > 1 {
			pager("截图", func() (int, int) { return index.Get(), len(shots) }, never, index.Set)
		}
	}, func() {
		ui.DynamicOn(index.Get, func(i int) {
			shot := shots[i]
			size := ""
			if shot.Width > 0 && shot.Height > 0 {
				size = fmt.Sprintf("%d × %d", shot.Width, shot.Height)
			}
			meta := strings.Join(withoutBlank([]string{formatImportTime(shot.CapturedAt), size}), " · ")
			open := ui.NewSignal(false)
			rows(func() {
				row("截图", meta, func() {
					button(func() string {
						if open.Get() {
							return "隐藏截图"
						}
						return "查看截图"
					}, secondary, func() { open.Set(!open.Peek()) })
				})
			})
			ui.Show(open.Get, func() {
				activityRead(a.Center, "activitySnapshotPreview", shot.ID, func(preview activityPreview) {
					if preview.bitmap == nil {
						note("截图不存在或已被清理。")
						return
					}
					ui.Image(preview.bitmap).Fit(ui.Contain).Label("活动截图预览").Style(st.Width(st.Fill), st.Height(320), st.Radius(8))
				})
			})
		})
	})
}

type activityPreview struct{ bitmap *ui.Bitmap }

// 桥接响应在后台解码。限制压缩大小和解压像素数，界面只保留当前预览的缩略图。
func (p *activityPreview) UnmarshalJSON(raw []byte) error {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return errors.New("截图格式无效")
	}
	if value == "" {
		return nil
	}
	const maxBytes = 20 << 20
	data, ok := strings.CutPrefix(value, "data:image/jpeg;base64,")
	if !ok || len(data) > base64.StdEncoding.EncodedLen(maxBytes) {
		return errors.New("截图格式无效或过大")
	}
	b, err := base64.StdEncoding.DecodeString(data)
	if err != nil || len(b) > maxBytes {
		return errors.New("截图数据无效")
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(b))
	if err != nil || int64(config.Width)*int64(config.Height) > 32<<20 {
		return errors.New("截图尺寸无效或过大")
	}
	p.bitmap, err = ui.DecodeBitmapScaled(b, 1600)
	if err != nil {
		return errors.New("截图解码失败")
	}
	return nil
}
