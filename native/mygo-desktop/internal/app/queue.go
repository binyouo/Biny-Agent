package app

import (
	"fmt"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// queueView 显示运行期间排队的消息，可以就地修改、调整顺序或立即插话。
type queueView struct {
	*Composer
	editing *ui.Signal[string]
	text    *ui.Signal[string]
	busy    *ui.Set[string]
	drag    *ui.Signal[string]
	moved   string
	saving  bool
}

// queuedRef 是拖动中的排队消息。
type queuedRef struct{ id string }

func newQueueView(c *Composer) *queueView {
	return &queueView{Composer: c, editing: ui.NewSignal(""), text: ui.NewSignal(""), busy: ui.NewSet[string](), drag: ui.NewSignal("")}
}

func (q *queueView) messages() []QueuedMessage { return q.state().Queued }

func (q *queueView) index(id string) int {
	return slices.IndexFunc(ui.Untrack(q.messages), func(m QueuedMessage) bool { return m.MessageID == id })
}

func (q *queueView) run(key, action string, options params) {
	q.busy.Add(key)
	q.mutateQueue(action, options, func(error) { q.busy.Delete(key) })
}

func (q *queueView) edit(message QueuedMessage) {
	q.text.Set(message.Text)
	q.editing.Set(message.MessageID)
}

// commit 保存就地修改。back 为真时把焦点还给输入框。
func (q *queueView) commit(back bool) {
	id, text := q.editing.Peek(), q.text.Peek()
	if id == "" || q.saving || q.index(id) < 0 {
		return
	}
	q.saving = true
	q.mutateQueue("update", params{"messageId": id, "input": strings.TrimSpace(text)}, func(err error) {
		q.saving = false
		if err != nil {
			return
		}
		if q.editing.Peek() == id && q.text.Peek() == text {
			q.editing.Set("")
		}
		if back {
			q.s.focusComposer()
		}
	})
}

func (q *queueView) cancel() {
	q.editing.Set("")
	q.s.focusComposer()
}

func (q *queueView) view() {
	seen := q.s.editQueued.Peek()
	ui.Watch(q.s.editQueued.Get, func(now, _ int) {
		if queued := ui.Untrack(q.messages); now != seen && len(queued) > 0 {
			q.edit(queued[len(queued)-1])
		}
		seen = now
	})
	line := func(alpha float32) st.Color { return kit.Fade(kit.Border, alpha) }
	ui.Show(func() bool { return len(q.messages()) > 0 || q.editing.Get() != "" }, func() {
		title := func() string { return fmt.Sprintf("%d 条待发送消息", len(q.messages())) }
		ui.Column().Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.MarginBottom(8), st.Overflow(st.Clip), st.BorderWidth(1), st.BorderColor(line(0.5)), st.Radius(8), st.Background(kit.Fade(kit.Soft, 0.3))).Children(func() {
			ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.MinHeight(40), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Padding(8, 12), st.BorderWidth(0, 0, 1, 0), st.BorderColor(line(0.3)), st.TextColor(kit.Secondary), kit.Font(14)).Children(func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					kit.Icon("timer", 16)
					ui.Text(title)
					ui.Show(func() bool { return !q.running() }, func() {
						ui.Text("任务已暂停").Tooltip("发送新消息时会先发出这些消息").Style(st.TextColor(kit.Tertiary), kit.Font(12))
					})
				})
				choose := func(running, idle string) func() string {
					return func() string {
						if q.running() {
							return running
						}
						return idle
					}
				}
				label := choose("停止当前任务并发送队列", "按顺序发送队列")
				ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).Disabled(func() bool { return q.busy.Has("all") }).OnClick(func() { q.run("all", "send-all", nil) }).Style(
					st.Direction(st.Horizontal), st.Height(28), st.Align(st.Center), st.Justify(st.Center), st.Gap(4), st.Padding(0, 8), st.Radius(999), kit.Font(12), st.Hover(st.TextColor(kit.Text), st.Background(kit.Fade(kit.Hover, 0.5))), st.Disabled(st.Opacity(0.45)), kit.FocusRing,
				).Children(func() {
					kit.Icon("arrow-up", 16)
					ui.Text(choose("停止并发送", "发送")).Style(st.NoWrap(true))
				})
			})
			ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(160)).Children(func() {
				ui.Show(func() bool {
					id := q.editing.Get()
					return id != "" && !slices.ContainsFunc(q.messages(), func(m QueuedMessage) bool { return m.MessageID == id })
				}, q.lost)
				ui.For(q.messages, func(m QueuedMessage) string { return m.MessageID }, q.row)
			})
		})
	})
}

// lost 在消息已经发出后保留没有保存的修改，方便用户复制。
func (q *queueView) lost() {
	ui.Column().Role(ui.RoleStatus).Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(6), st.Padding(8, 12), kit.Font(13)).Children(func() {
		ui.Text("原消息已离开队列，修改未发送。")
		area := ui.TextAreaBase(q.text).ReadOnly(true)
		area.Label("未发送的修改").FocusRing(false).Style(queueField)
		ui.ButtonBase().Label("关闭").FocusRing(false).OnClick(q.cancel).Style(st.Padding(2, 6), st.Radius(6), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() { ui.Text("关闭") })
	})
}

var queueField = st.Of(
	kit.Grow, st.MinHeight(32), st.Padding(4, 8), st.BorderWidth(1), st.BorderColor(kit.Fade(kit.Border, 0.5)), st.Radius(8), st.TextColor(kit.Text), st.Background(kit.Surface), kit.Font(14),
	st.Focused(st.Shadow(st.BoxShadow{Spread: 1, Inset: true, Color: kit.FieldFocusRing})),
)

func (q *queueView) row(message QueuedMessage) {
	id := message.MessageID
	pending := func() bool { return q.busy.Has(id) }
	editing := func() bool { return q.editing.Get() == id }
	dragging := func() bool { return q.drag.Get() == id }
	row := ui.Row().Group()
	row.Style(
		st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Gap(8), st.Padding(8, 12), st.When(ui.Untrack(func() bool { return q.index(id) > 0 }), st.BorderWidth(1, 0, 0, 0)), st.BorderColor(kit.Fade(kit.Border, 0.2)), kit.Colors(120*time.Millisecond),
		st.When(dragging, st.Radius(8), st.Background(kit.Fade(kit.Accent, 0.05)), st.Opacity(0.5)),
	)
	row.Drag(queuedRef{id}).OnDragging(func(on bool) {
		q.moved = ""
		if on {
			q.drag.Set(id)
		} else {
			q.drag.Set("")
		}
	}).OnDrop(func(from queuedRef, at ui.Point) {
		if from.id == id {
			return
		}
		box := row.Bounds()
		after := at.Y > box.Y+box.H/2
		q.mutateQueue("move", params{"messageId": from.id, "targetMessageId": id, "placeAfter": after}, nil)
	}).OnDragMove(func(from queuedRef, at ui.Point) {
		if from.id == id {
			return
		}
		box := row.Bounds()
		after := at.Y > box.Y+box.H/2
		q.moved = fmt.Sprint(from.id, id, after)
	})
	row.DrawOver(func(p *ui.Painter, r ui.Rect) {
		if q.drag.Peek() == id {
			p.StrokeDashed(r, kit.Fade(kit.Accent, 0.4), 8, 1)
		}
	}).Children(func() {
		ui.Box().Tooltip("拖动或按 Alt+↑/↓ 重新排序").Style(st.NoShrink(true), st.MarginTop(2), st.Padding(2), st.Radius(4), st.TextColor(kit.Secondary), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), kit.Colors(120*time.Millisecond)).Children(func() { kit.Icon("grip-vertical", 14) })
		ui.Show(editing, func() { q.editor() }, func() { q.content(message, pending) })
		ui.Show(func() bool { return q.running() && !editing() }, func() {
			ui.ButtonBase().Label("插话").Tooltip("立即把这条消息注入正在生成的回答").FocusRing(false).Disabled(pending).OnClick(func() { q.run(id, "steer", params{"messageId": id}) }).Style(
				st.Direction(st.Horizontal), st.NoShrink(true), st.Align(st.Center), st.Gap(4), st.Padding(5, 8), st.Radius(4), st.TextColor(kit.Secondary), kit.Font(12), st.Hover(st.TextColor(kit.Text), st.Background(kit.Fade(kit.Hover, 0.6))), st.Disabled(st.Opacity(0.45)), kit.FocusRing, kit.Colors(120*time.Millisecond),
			).Children(func() {
				kit.Icon("corner-down-right", 14)
				ui.Text("插话").Style(st.NoWrap(true))
			})
		})
		ui.ButtonBase().Label("删除").Tooltip("删除").KeepFocus().FocusRing(false).Disabled(pending).OnClick(func() { q.run(id, "remove", params{"messageId": id}) }).Style(
			st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Padding(7), st.Radius(999), st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Red), st.Background(kit.Fade(kit.Red, 0.1))), st.Disabled(st.Opacity(0.45)), kit.FocusRing, kit.Colors(120*time.Millisecond),
		).Children(func() { kit.Icon("trash", 14) })
	})
}

func (q *queueView) content(message QueuedMessage, pending func() bool) {
	text := message.Text
	if text == "" {
		text = fmt.Sprintf("[%d 个文件]", message.Attachments)
	}
	ui.ButtonBase().Label(text).Tooltip("点击编辑；Alt+↑/↓ 调整顺序").FocusRing(false).Disabled(pending).OnClick(func() { q.edit(message) }).OnKey(func(e ui.KeyEvent) bool {
		if e.Mods != ui.Alt || e.Key != ui.KeyUp && e.Key != ui.KeyDown {
			return false
		}
		queued, target := ui.Untrack(q.messages), q.index(message.MessageID)+1
		if e.Key == ui.KeyUp {
			target -= 2
		}
		if target >= 0 && target < len(queued) {
			q.run(message.MessageID, "move", params{"messageId": message.MessageID, "targetMessageId": queued[target].MessageID, "placeAfter": e.Key == ui.KeyDown})
		}
		return true
	}).Style(kit.Grow, st.Align(st.Start), st.Justify(st.Start), st.Cursor(st.CursorText), st.Disabled(st.Opacity(0.45)), kit.FocusRing).Children(func() {
		ui.Text(text).Style(st.Width(st.Fill), kit.Font(14), st.MaxLines(2), st.TextColor(kit.Text))
	})
}

func (q *queueView) editor() {
	area := ui.TextAreaBase(q.text).Lines(1, 6)
	area.OnTextKey(func(k ui.TextKey) bool {
		switch {
		case k.Key == ui.KeyEscape:
			q.cancel()
		case k.Key == ui.KeyEnter && k.Mods&ui.Shift == 0:
			q.commit(true)
		default:
			return false
		}
		return true
	})
	area.Label("编辑待发送消息").FocusRing(false).AutoFocus().OnFocus(func(in bool) {
		if !in && !area.Composing() {
			q.commit(false)
		}
	}).Style(queueField)
}
