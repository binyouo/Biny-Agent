package app

import (
	"context"
	"encoding/json"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// call 是界面发给适配器的一次请求，测试决定何时、以什么结果返回。
type call struct {
	Op     string
	Params map[string]any
	Args   []any
	reply  chan response
}

type response struct {
	value any
	err   error
}

// fakeBackend 记录请求。默认立即成功；hold 中的操作由测试手动答复。
type fakeBackend struct {
	mu      sync.Mutex
	calls   []*call
	results map[string]any
	hold    map[string]bool
	retries int
	waiting map[*call]bool
}

func (b *fakeBackend) Call(ctx context.Context, op string, in, out any) error {
	body, _ := json.Marshal(in)
	c := &call{Op: op, reply: make(chan response, 1)}
	_ = json.Unmarshal(body, &c.Params)
	// 桌面接口按方法名记录，参数在 args 里。
	desktop := op == "desktop"
	if desktop {
		op, _ = c.Params["method"].(string)
		c.Op = op
		c.Args, _ = c.Params["args"].([]any)
	}
	b.mu.Lock()
	b.calls = append(b.calls, c)
	value, held := b.results[op], b.hold[op]
	b.mu.Unlock()
	if held {
		b.mu.Lock()
		if b.waiting == nil {
			b.waiting = map[*call]bool{}
		}
		b.waiting[c] = true
		b.mu.Unlock()
		defer func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			delete(b.waiting, c)
		}()
		select {
		case r := <-c.reply:
			if r.err != nil {
				return r.err
			}
			value = r.value
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if err, ok := value.(error); ok {
		return err
	}
	if out != nil && value != nil {
		if desktop {
			value = map[string]any{"value": value}
		}
		body, _ := json.Marshal(value)
		return json.Unmarshal(body, out)
	}
	return nil
}

// held 是仍在等测试答复的请求数。
func (b *fakeBackend) held() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	count := 0
	for c := range b.waiting {
		if len(c.reply) == 0 {
			count++
		}
	}
	return count
}

// set、holdOp 用互斥锁更新测试配置，避免与后台请求读取映射并发。
func (b *fakeBackend) set(op string, value any) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.results[op] = value
}

func (b *fakeBackend) holdOp(op string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.hold[op] = true
}

func (b *fakeBackend) Retry() { b.retries++ }

func (b *fakeBackend) named(op string) []*call {
	b.mu.Lock()
	defer b.mu.Unlock()
	var found []*call
	for _, c := range b.calls {
		if c.Op == op {
			found = append(found, c)
		}
	}
	return found
}

// rig 是一套可操作的界面：没有窗口，帧与时钟由测试推进。
type rig struct {
	*ui.Tester
	t       *testing.T
	store   *Store
	backend *fakeBackend
	posts   chan func()
	opened  []string
	quits   int
	live    bool // 接着真实后台，未返回的请求可能一直等着，settle 不等它们
}

func testModel(alias, name string, efforts ...string) desk.Model {
	return desk.Model{Alias: alias, DisplayName: name, Provider: "mock", Model: name, Efforts: efforts, DefaultThinking: "off", Available: true, Source: "configured"}
}

func testWorkspace(sessions ...desk.Session) desk.Workspace {
	return desk.Workspace{
		Project:  desk.Project{ID: "p1", Name: "示例项目", Path: "/work/示例项目", Branch: "main"},
		Sessions: sessions, SessionPage: &desk.SessionPage{ProjectID: "p1", Revision: "1", Sessions: sessions}, PermissionMode: "ask",
		PickerModels:  []desk.Model{testModel("mock/a", "演示模型 A", "off", "high"), testModel("mock/b", "演示模型 B")},
		SelectedModel: &desk.ModelSelection{Alias: "mock/a", Provider: "mock", Label: "演示模型 A", Thinking: "high"},
	}
}

var (
	sessionOne = desk.Session{ID: "s1", Title: "会话一", Status: "completed"}
	sessionTwo = desk.Session{ID: "s2", Title: "会话二", Status: "completed"}
)

func newRig(t *testing.T, width, height float32) *rig {
	t.Helper()
	r := &rig{t: t, posts: make(chan func(), 10_000), backend: &fakeBackend{hold: map[string]bool{}, results: map[string]any{}}}
	platform := Platform{
		ChooseFiles: func(done func([]string)) { done([]string{"/tmp/a.txt"}) },
		OpenURL:     func(url string) { r.opened = append(r.opened, url) }, RevealPath: func(string) {},
		Window: func(_ string, _ json.RawMessage, done func(any, error)) { done(nil, nil) },
		Quit:   func() { r.quits++ },
	}
	r.store = NewStore(r.backend, desk.OpenPrefs(""), platform, func(fn func()) { r.posts <- fn })
	r.Tester = ui.NewTester(r.store.View, width, height)
	t.Cleanup(func() { r.store.Close(); r.Tester.Close() })
	return r
}

// settingsWindow 把画面换成设置窗口的内容。
func (r *rig) settingsWindow() {
	r.Tester.Close()
	r.Tester = ui.NewTester(func() { ui.Show(r.store.settings.IsOpen, r.store.SettingsView) }, 980, 740)
}

// ready 启动到示例项目的首页，侧栏里有给定的会话。
func (r *rig) ready(sessions ...desk.Session) {
	for i := range sessions {
		sessions[i].ProjectID = "p1"
		if sessions[i].UpdatedAt == "" {
			sessions[i].UpdatedAt = time.Now().Add(-time.Duration(i) * time.Minute).UTC().Format(time.RFC3339)
		}
	}
	workspace := testWorkspace(sessions...)
	r.backend.mu.Lock()
	r.backend.results["bootstrap"] = Bootstrap{Bootstrap: desk.Bootstrap{
		Appearance: desk.Appearance{Theme: "system", Font: desk.FontPreference{Size: 13}}, Projects: []desk.Project{workspace.Project}, SidebarSessions: sessions,
		ActiveProjectID: "p1", Workspace: &workspace, SidebarWidth: 260, FilePanelWidth: 460,
	}}
	r.backend.results["listSessionPage"] = workspace.SessionPage
	r.backend.results["selectProject"] = workspace
	r.backend.mu.Unlock()
	r.store.OnPhase(bridge.Ready, nil)
	r.settle()
}

// settle 执行已返回的请求回调，直到请求都有了结果，并且一小段时间内没有新的回调。
// 由测试答复的请求不等。机器忙时请求可能很久才轮到执行，只看时间会提前结束。
func (r *rig) settle() {
	deadline := time.Now().Add(10 * time.Second)
	for {
		select {
		case fn := <-r.posts:
			fn()
		case <-time.After(15 * time.Millisecond):
			if !r.live && r.store.client.Pending() > r.backend.held() && time.Now().Before(deadline) {
				continue
			}
			r.Frame()
			select {
			case fn := <-r.posts:
				fn()
			default:
				return
			}
		}
	}
}

// request 等到第 index 次请求发出再返回它。机器忙时回调送达可能晚于 settle 等待的时间。
func (r *rig) request(op string, index int) *call {
	r.t.Helper()
	r.until(fmt.Sprintf("第 %d 次 %s 请求", index+1, op), func() bool { return index < len(r.backend.named(op)) })
	return r.backend.named(op)[index]
}

func (r *rig) event(value any) {
	r.t.Helper()
	body, err := json.Marshal(value)
	if err != nil {
		r.t.Fatal(err)
	}
	r.store.OnEvent(DecodeEvent(body))
	r.Frame()
}

// newTask 进入新任务页。项目里的入口都通向项目对话，这一页留给快速对话和还没有项目对话的时候。
func (r *rig) newTask() {
	r.store.NewTask("p1", true, false)
	r.settle()
}

// open 打开会话并送入首个时间线快照。
func (r *rig) open(session string, view int, rows ...RowData) {
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: session})
	r.settle()
	r.timeline(session, view, 1, map[string]any{"reset": true, "rows": rows})
}

func (r *rig) timeline(session string, view, seq int, extra map[string]any) {
	frame := map[string]any{"type": "timeline", "projectId": "p1", "sessionId": session, "view": view, "seq": seq}
	for key, value := range extra {
		frame[key] = value
	}
	r.event(frame)
}

func (r *rig) state(session string, change func(*SessionState)) {
	state := SessionState{ProjectID: "p1", SessionID: session, View: 1, Title: "演示会话", PermissionMode: "ask"}
	change(&state)
	body, _ := json.Marshal(state)
	var value map[string]any
	_ = json.Unmarshal(body, &value)
	value["type"] = "session"
	r.event(value)
}

func (r *rig) click(label string) {
	r.t.Helper()
	err := r.Click(label)
	if err != nil {
		// 展开的内容要撑开之后才能点到，等过渡走完再点一次。
		r.Advance(500 * time.Millisecond)
		err = r.Click(label)
	}
	if err != nil {
		r.t.Fatalf("点击「%s」：%v\n画面文字：%q", label, err, r.Texts())
	}
	r.settle()
}

// has 同时查找画面文字和无障碍树，代码块的内容只出现在后者。
func (r *rig) has(text string) bool {
	return r.HasText(text) || slices.ContainsFunc(r.AccessAll(), func(a ui.AccessInfo) bool { return strings.Contains(a.Name, text) })
}

func (r *rig) want(texts ...string) {
	r.t.Helper()
	for _, text := range texts {
		if !r.has(text) {
			r.t.Fatalf("画面缺少「%s」：%q", text, r.Texts())
		}
	}
}

func (r *rig) wantNo(text string) {
	r.t.Helper()
	if r.has(text) {
		r.t.Fatalf("画面不应出现「%s」：%q", text, r.Texts())
	}
}

// shot 在设置了 BINY_MYGO_SHOTS 时保存当前画面，供人工检查布局。
func (r *rig) shot(name string) {
	r.t.Helper()
	dir := os.Getenv("BINY_MYGO_SHOTS")
	if dir == "" {
		return
	}
	r.Advance(500 * time.Millisecond)
	if err := os.MkdirAll(dir, 0700); err != nil {
		r.t.Fatal(err)
	}
	file, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		r.t.Fatal(err)
	}
	defer file.Close()
	if err := png.Encode(file, r.Image()); err != nil {
		r.t.Fatal(err)
	}
}
