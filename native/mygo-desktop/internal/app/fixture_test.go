package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
	"github.com/egoist/mygo/ui"
)

type chatFixture struct {
	Width, Height, Font, SidebarWidth, FilePanelWidth float32
	Theme, Family, User, Assistant                    string
	Project                                           desk.Project
	Session                                           desk.Session
	Model                                             desk.Model
}

func loadFixture(t *testing.T) chatFixture {
	t.Helper()
	path := os.Getenv("BINY_MYGO_FIXTURE")
	if path == "" {
		path = "../../../../tests/fixtures/mygo-ui/chat.json"
	}
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var f chatFixture
	if err = json.Unmarshal(body, &f); err != nil {
		t.Fatal(err)
	}
	if f.Session.ProjectID != f.Project.ID || f.Session.ID == "" || f.Project.ID == "" || f.Width <= 0 || f.Height <= 0 {
		t.Fatal("invalid chat fixture")
	}
	return f
}

func (f chatFixture) mount(t *testing.T) *rig {
	t.Helper()
	size, family := kit.FontSize.Peek(), kit.FontFamily.Peek()
	t.Cleanup(func() { kit.FontSize.Set(size); kit.FontFamily.Set(family) })
	r := newRig(t, f.Width, f.Height)
	w := desk.Workspace{Project: f.Project, Sessions: []desk.Session{f.Session}, PermissionMode: "ask", PickerModels: []desk.Model{f.Model}, SelectedModel: &desk.ModelSelection{Alias: f.Model.Alias, Provider: f.Model.Provider, Label: f.Model.DisplayName, Thinking: "high"}}
	r.backend.results["bootstrap"] = Bootstrap{Bootstrap: desk.Bootstrap{Appearance: desk.Appearance{Theme: f.Theme, Font: desk.FontPreference{Size: f.Font, Family: f.Family}}, Projects: []desk.Project{f.Project}, SidebarSessions: w.Sessions, ActiveProjectID: f.Project.ID, SelectedSessionID: f.Session.ID, Workspace: &w, SidebarWidth: f.SidebarWidth, FilePanelWidth: f.FilePanelWidth}}
	r.store.OnPhase(bridge.Ready, nil)
	r.settle()
	r.event(params{"type": "timeline", "projectId": f.Project.ID, "sessionId": f.Session.ID, "view": 1, "seq": 1, "reset": true, "rows": []RowData{
		{Key: "m1/user", Kind: "user", Turn: "m1", MessageID: "m1", Text: f.User},
		{Key: "m1/t0", Kind: "assistant", Turn: "m1", MessageID: "m2", Text: f.Assistant, Done: true},
		{Key: "m1/footer", Kind: "actions", Turn: "m1", MessageID: "m2", Time: f.Session.UpdatedAt},
	}})
	r.event(params{"type": "session", "projectId": f.Project.ID, "sessionId": f.Session.ID, "view": 1, "title": f.Session.Title, "permissionMode": "ask"})
	r.settle()
	r.Advance(time.Second)
	if len(r.store.rows.Peek()) != 3 || kit.FontSize.Peek() != f.Font || r.store.theme.Peek() != f.Theme {
		t.Fatal("fixture did not reach the requested view")
	}
	return r
}

func (f chatFixture) bounds(t *testing.T, r *rig, label string) ui.Rect {
	t.Helper()
	a, ok := r.AccessNamed(label)
	b := a.Bounds
	if !ok || a.Offscreen || b.W < 1 || b.H < 1 || b.X < -0.5 || b.Y < -0.5 || b.X+b.W > f.Width+0.5 || b.Y+b.H > f.Height+0.5 {
		t.Fatalf("%s invalid bounds %+v, present=%t, offscreen=%t", label, b, ok, a.Offscreen)
	}
	return b
}

func TestChatFixture(t *testing.T) {
	f := loadFixture(t)
	r := f.mount(t)
	bubble, ok := r.Find(f.User)
	if !ok {
		t.Fatal("missing user bubble")
	}
	boxes := map[string]ui.Rect{"user": bubble}
	for _, label := range []string{"主导航", "任务输入", "发送消息", "设置", "添加附件"} {
		boxes[label] = f.bounds(t, r, label)
	}
	if dir := os.Getenv("BINY_MYGO_SHOTS"); dir != "" {
		r.shot("mygo")
		data, err := json.Marshal(boxes)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, "mygo.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestChatGeometry(t *testing.T) {
	for _, width := range []float32{800, 1180} {
		for _, theme := range []string{"light", "dark"} {
			for _, font := range []float32{10, 13, 32} {
				t.Run(fmt.Sprintf("%.0f/%s/%.0f", width, theme, font), func(t *testing.T) {
					f := loadFixture(t)
					f.Width, f.Height, f.Theme, f.Font = width, 600, theme, font
					r := f.mount(t)
					check := func(right float32) {
						side := f.bounds(t, r, "主导航")
						input, send, add := f.bounds(t, r, "任务输入"), f.bounds(t, r, "发送消息"), f.bounds(t, r, "添加附件")
						if input.X < side.X+side.W-0.5 || input.X+input.W > right+0.5 || send.X+send.W > right+0.5 || add.X+add.W > send.X || input.Y+input.H > send.Y+1 {
							t.Fatalf("overlap: sidebar=%v input=%v send=%v add=%v right=%v", side, input, send, add, right)
						}
						for _, label := range []string{"收起侧栏", "设置", "调整侧栏宽度"} {
							f.bounds(t, r, label)
						}
					}
					check(width)
					for _, view := range []panels.View{panels.Files, panels.Changes, panels.Commit, panels.Tools, panels.References, panels.Browser, panels.Terminal} {
						r.store.panels.Show(view)
						r.settle()
						r.Advance(time.Second)
						panel, ok := r.AccessByRole(ui.RoleComplementary, "工作区工具")
						if !ok || panel.Bounds.X+panel.Bounds.W > width+0.5 {
							t.Fatalf("%s: %v", view, panel.Bounds)
						}
						check(panel.Bounds.X)
						tabs := f.bounds(t, r, "工具切换")
						close := f.bounds(t, r, "收起工作区工具")
						if tabs.X < panel.Bounds.X || tabs.X+tabs.W > close.X {
							t.Fatal(tabs, close)
						}
						var seen []ui.Rect
						for _, a := range r.AccessAll() {
							if a.Role != ui.RoleTab || a.Bounds.Y > tabs.Y+tabs.H {
								continue
							}
							b := a.Bounds
							if b.W < 18 || b.H < 18 || b.X < tabs.X-0.5 || b.X+b.W > tabs.X+tabs.W+0.5 || b.Y < tabs.Y-0.5 || b.Y+b.H > tabs.Y+tabs.H+0.5 {
								t.Fatalf("%s tab %s clipped %v in %v", view, a.Name, b, tabs)
							}
							for _, p := range seen {
								if min(p.X+p.W, b.X+b.W) > max(p.X, b.X)+0.5 {
									t.Fatalf("overlapping tabs %v %v", b, p)
								}
							}
							seen = append(seen, b)
						}
						if len(seen) < 7 {
							t.Fatalf("%s missing tabs %v", view, seen)
						}
					}
				})
			}
		}
	}
}

func TestQueueIMEAndFailedUpdate(t *testing.T) {
	r := chatting(t, func(s *SessionState) {
		s.Busy, s.RunID = true, "run"
		s.Queued = []QueuedMessage{{MessageID: "q", Text: "queued"}}
	})
	r.backend.results["mutateQueuedMessage"] = errors.New("offline")
	r.click("queued")
	r.Compose("ni", 2)
	r.Key(0, ui.KeyEnter)
	r.settle()
	if len(r.backend.named("mutateQueuedMessage")) != 0 {
		t.Fatal("IME submitted the edit")
	}
	r.Type("你好")
	r.Key(0, ui.KeyEnter)
	r.settle()
	a, ok := r.AccessNamed("编辑待发送消息")
	if !ok || len(r.backend.named("mutateQueuedMessage")) != 1 || a.Value == "" {
		t.Fatalf("lost failed edit %+v", a)
	}
}
