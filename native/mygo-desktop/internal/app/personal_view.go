package app

import (
	"fmt"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var personalMuted = st.Of(kit.Font(12), st.TextColor(kit.Tertiary))
var personalTitle = st.Of(kit.Font(13), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
var personalClick = st.Of(st.Radius(10), st.Hover(st.Background(kit.Hover)), st.Pressed(st.Scale(0.99)), kit.FocusRing, kit.Interactive(kit.Quick))
var personalLine = st.Of(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.NoShrink(true))
var personalBox = st.Of(st.Width(st.Fill), st.NoShrink(true), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Radius(14), st.Background(kit.Raised), st.Overflow(st.Clip))
var personalDivider = st.Of(st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle))

func personalDot(label string) {
	ui.Box().Role(ui.RoleStatus).Label(label).Style(st.Size(6), st.NoShrink(true), st.Radius(3), st.Background(kit.Amber))
}

func personalHead(title, aside string, color st.Color) {
	ui.Row().Style(personalLine).Children(func() {
		kit.Ellipsis(title).Style(kit.Grow, personalTitle)
		if aside != "" {
			ui.Text(aside).Style(kit.Font(12), st.TextColor(color), st.NoShrink(true), kit.Tabular)
		}
	})
}

func (r personalRun) statusLabel() (string, st.Color) {
	switch r.Status {
	case "running":
		return "运行中", kit.Amber
	case "waiting":
		return "等你确认", kit.Amber
	case "failed":
		return "失败", kit.Red
	case "completed":
		return "完成", kit.Green
	case "cancelled":
		return "已停止", kit.Tertiary
	}
	return r.Status, kit.Tertiary
}

func (p *personalUI) runRow(r personalRun, now time.Time, popup *ui.Signal[bool]) {
	ui.Row().Style(personalLine, personalDivider, st.Padding(10, 14), st.When(r.Quiet, st.Opacity(.7))).Children(func() {
		ui.ButtonBase().Label(r.Title).Disabled(r.ProjectID == "" || r.SessionID == "").OnClick(func() {
			popup.Set(false)
			p.open(r.ProjectID, r.SessionID)
		}).Style(personalClick, kit.Grow, st.Direction(st.Vertical), st.Gap(2), st.Align(st.Start)).Children(func() {
			status, tone := r.statusLabel()
			personalHead(r.Title, status, tone)
			kind := "例行任务"
			if r.Kind == "dispatch" {
				kind = "后台运行"
			}
			meta := personalJoin(kind, r.ago(now))
			if r.Summary != "" {
				meta += " — " + r.Summary
			}
			kit.Ellipsis(meta).Style(personalMuted, st.MaxWidth(st.Fill))
		})
		if r.Kind == "dispatch" && r.active() {
			kit.Button("停止", func() { p.act(params{"kind": "stop-run", "runId": r.ID}) }).Disabled(p.busy)
		}
	})
}

func (p *personalUI) runningButton() {
	open := ui.NewSignal(false)
	count := func() int {
		n := 0
		if o := p.data.Get(); o != nil {
			for _, r := range o.Runs {
				if r.active() {
					n++
				}
			}
		}
		return n
	}
	failed := func() int {
		if o := p.data.Get(); o != nil {
			return o.failed(time.Now())
		}
		return 0
	}
	ui.Show(func() bool { return count()+failed() > 0 || open.Get() }, func() {
		label := func() string {
			if n := failed(); n > 0 && count() == 0 {
				return fmt.Sprintf("%d 个没做成", n)
			}
			return fmt.Sprintf("%d 个在运行", count())
		}
		anchor := ui.ButtonBase().Label(label).Expanded(open).OnClick(func() { open.Set(!open.Peek()) }).Style(personalClick, st.NoShrink(true), st.Direction(st.Horizontal), st.Height(kit.Scaled(26)), st.Padding(0, 9), st.Align(st.Center), st.Gap(6), kit.Font(12), st.TextColor(kit.Secondary), st.Radius(999), st.When(open, st.Background(kit.Hover))).Children(func() { personalDot("后台运行"); ui.Text(label) })
		kit.Popover(anchor, open, "后台的事", 400, ui.Placement{Side: ui.SideTop}, func(panel ui.Element) {
			ui.Row().Style(personalLine, st.Height(40), st.Padding(0, 8)).Children(func() {
				ui.Text("后台的事").Style(personalTitle, kit.Grow)
				kit.FilledIconButton("close", 26, 14, "关闭", func() { open.Set(false) })
			})
			size := ui.Current().Size()
			ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return size.Get().Height * 0.52 })).Children(func() {
				ui.Dynamic(func() {
					o := p.data.Get()
					if o == nil {
						return
					}
					now := time.Now()
					for _, run := range o.Runs {
						if run.active() {
							p.runRow(run, now, open)
						}
					}
					n := 0
					for _, run := range o.Runs {
						if !run.active() {
							if n == 0 {
								ui.Text("最近").Role(ui.RoleHeading).Style(personalMuted, st.FontWeight(st.Medium), st.Margin(12, 14, 4, 14))
							}
							p.runRow(run, now, open)
							n++
							if n == 3 {
								break
							}
						}
					}
				})
			})
			kit.GhostButton("全部后台运行", func() { open.Set(false); p.s.OpenSettings("个人助手") }).Style(st.Width(st.Fill), st.Justify(st.Start), personalMuted)
		})
	})
}
