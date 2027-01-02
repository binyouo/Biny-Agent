package app

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// 这一组界面的结构、尺寸和颜色取自 Alma 的 Lead（统筹）：输入框上方一条概况、右侧一栏事情、侧栏里列在项目下面、会话顶上写明由谁统筹。

const (
	stripDots = 10
	// breathPeriod 是在做的圆点呼吸一次的时长。
	breathPeriod = 1600 * time.Millisecond
)

// workDot 是一件事的状态点：在做的呼吸，没做完的是空心圈，做完的打勾。order 让并排的几个错开。
func workDot(item func() workItem, size float32, order int) {
	dot := ui.Box().AccessHidden(true).Style(st.Size(size+6), st.NoShrink(true))
	dot.Draw(func(p *ui.Painter, r ui.Rect) {
		now := ui.Untrack(item)
		x, y, color := r.X+r.W/2, r.Y+r.H/2, now.color()
		disc := func(radius float32, color st.Color) {
			p.Fill(ui.Rect{X: x - radius, Y: y - radius, W: radius * 2, H: radius * 2}, color, radius)
		}
		switch now.Status {
		case "done":
			s := size * 0.72
			p.StrokePath(new(ui.Path).MoveTo(x-s, y+0.05*s).LineTo(x-0.28*s, y+0.72*s).LineTo(x+s, y-0.62*s), 1.65, color)
			return
		case "failed", "interrupted":
			p.Border(ui.Rect{X: x - size/2, Y: y - size/2, W: size, H: size}, color, 1.45, size/2)
			return
		case "running":
			if !p.ReduceMotion() {
				turn := float64(p.Now().UnixMilli()%breathPeriod.Milliseconds())/float64(breathPeriod.Milliseconds()) + float64(order)*0.17
				breath := float32(0.5 - 0.5*math.Cos(2*math.Pi*turn))
				disc(size/2+3.2*breath, kit.Fade(color, 0.28*(1-breath)))
				p.AnimationFrameRate(30)
			}
		}
		disc(size/2, color)
	})
	ui.Effect(func() {
		item()
		dot.Repaint()
	})
}

// openItems 是还没了结的事，等你的在前，然后是在做的和排队的，和侧栏的顺序一致。
func (w *projectWork) openItems() []workItem {
	var open []workItem
	for _, status := range append(slices.Clone(needOrder), "running", "queued") {
		for _, item := range w.items.Get() {
			if item.Status == status {
				open = append(open, item)
			}
		}
	}
	return open
}

func (w *projectWork) closedItems() []workItem {
	var closed []workItem
	for _, item := range w.items.Get() {
		if !item.active() && !item.needsYou() {
			closed = append(closed, item)
		}
	}
	return closed
}

func workIDs(items []workItem) []string {
	ids := make([]string, len(items))
	for i, item := range items {
		ids[i] = item.WorkID
	}
	return ids
}

func workKey(id string) string { return id }

// stripText 是概况的文字；等你的那部分另外上色。
func (w *projectWork) stripText() (summary, needs string) {
	open := w.openItems()
	if len(open) == 0 {
		return strconv.Itoa(len(w.items.Get())) + " 件事都了结了", ""
	}
	running, queued, waiting := 0, 0, 0
	for _, item := range open {
		switch {
		case item.needsYou():
			waiting++
		case item.Status == "running":
			running++
		default:
			queued++
		}
	}
	parts := []string{strconv.Itoa(len(open)) + " 件事"}
	if running > 0 {
		parts = append(parts, strconv.Itoa(running)+" 件在做")
	}
	if queued > 0 {
		parts = append(parts, strconv.Itoa(queued)+" 件排队")
	}
	if waiting > 0 {
		needs = strconv.Itoa(waiting) + " 件等你"
	}
	return strings.Join(parts, " · "), needs
}

// strip 是输入框上方的一条概况：每件事一个点，点开在右边列出来。
func (w *projectWork) strip() {
	s := w.s
	summary := func() string { text, _ := w.stripText(); return text }
	needs := func() string { _, text := w.stripText(); return text }
	opened := func() bool { return w.pane() != paneNone }
	ui.Show(func() bool { return s.viewingProjectMain() && len(w.items.Get()) > 0 }, func() {
		ui.ButtonBase().Label(func() string {
			if needs() == "" {
				return "项目里的事：" + summary()
			}
			return "项目里的事：" + summary() + " · " + needs()
		}).Expanded(opened).FocusRing(false).OnClick(func() {
			if ui.Untrack(opened) {
				w.closePanel()
				return
			}
			w.panel.Set(true)
			s.panels.Close()
		}).Style(
			st.Direction(st.Horizontal), st.Width(st.Fill), st.MinWidth(0), st.MinHeight(34), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Padding(5, 10), st.Radius(12),
			st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Raised), st.Shadow(st.BoxShadow{Y: 1, Blur: 3, Color: kit.ShadowSoft}),
			st.Hover(st.Background(kit.Hover)), st.When(opened, st.Background(kit.Soft)), st.Pressed(st.Scale(0.985)), kit.FocusRing, kit.Interactive(kit.Quick),
		).Children(func() {
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center)).Children(func() {
				ui.Show(func() bool { return len(w.openItems()) > 0 }, func() {
					ui.For(func() []string { ids := workIDs(w.openItems()); return ids[:min(len(ids), stripDots)] }, workKey, func(id string) {
						workDot(w.live(id), 6.5, len(id)+int(id[len(id)-1]))
					})
					ui.Show(func() bool { return len(w.openItems()) > stripDots }, func() {
						ui.Text(func() string { return "+" + strconv.Itoa(len(w.openItems())-stripDots) }).Style(kit.Font(11), kit.Tabular, st.MarginRight(2), st.TextColor(kit.Tertiary))
					})
				}, func() { workDot(func() workItem { return workItem{Status: "done"} }, 6.5, 0) })
			})
			ui.Text(summary).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(12.5), st.TextColor(kit.Secondary))
			ui.Show(func() bool { return needs() != "" }, func() {
				ui.Text("·").AccessHidden(true).Style(st.NoShrink(true), kit.Font(12.5), st.TextColor(kit.Tertiary))
				ui.Text(needs).Style(st.NoShrink(true), st.NoWrap(true), kit.Font(12.5), st.FontWeight(st.Medium), st.TextColor(kit.WorkNeeds))
			})
			ui.Spacer()
			ui.Box().AccessHidden(true).Style(st.NoShrink(true), st.Rotate(-90), st.TextColor(kit.Tertiary)).Children(func() { kit.Icon("chevron", 12) })
		})
	})
}

// closePanel 收起右侧一栏，选中的那件事也放下。
func (w *projectWork) closePanel() {
	w.panel.Set(false)
	w.selected.Set("")
}

// reveal 从侧栏点一件事：到它的项目对话，在右边展开它。
func (w *projectWork) reveal(project, workID string) {
	w.failure.Set("")
	w.s.panels.Close()
	if w.scope == project {
		w.selected.Set(workID)
	} else {
		w.wanted = desk.SessionRef{ProjectID: project, SessionID: workID}
	}
	if !ui.Untrack(func() bool { return w.s.isProjectMain(w.s.active()) && w.s.active().ProjectID == project }) {
		w.s.OpenProjectMain(project, false)
	}
}

// banner 在做事的会话和旧会话顶上写明它属于哪个项目对话，点它回去。
func (w *projectWork) banner() {
	s := w.s
	text := func() string {
		at := desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()}
		project, listed := s.catalog.project(at.ProjectID)
		switch {
		case at.SessionID == "" || !listed || project.Name == "" || s.isPersonalProject(at.ProjectID) || s.isProjectMain(at):
			return ""
		case w.ofSession(at.SessionID) != nil:
			return "由「" + project.Name + "」统筹"
		}
		return "以前的会话，回到「" + project.Name + "」的对话"
	}
	ui.Show(func() bool { return text() != "" }, func() {
		ui.ButtonBase().Label(text).FocusRing(false).OnClick(func() { s.OpenProjectMain(s.project.Peek(), false) }).Style(
			st.Direction(st.Horizontal), st.NoShrink(true), st.MinWidth(0), st.MaxWidth(560), st.Height(24), st.Margin(5, 0, 0, 0), st.Align(st.Center), st.Gap(6), st.Padding(0, 8), st.Radius(8), kit.Font(kit.SizeSmall), st.TextColor(kit.Secondary),
			st.Hover(st.Background(kit.HoverTint), st.TextColor(kit.Text)), kit.FocusRing, kit.Interactive(kit.Quick),
		).Children(func() {
			kit.Icon("network", 12)
			s.markTitle(ui.Text(text).Style(st.SingleLine(true), st.MinWidth(0)))
		})
	})
}
