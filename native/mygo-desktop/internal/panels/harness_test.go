package panels

import (
	"context"
	"encoding/json"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type call struct {
	Method string
	Args   []any
	reply  chan response
}

type response struct {
	value any
	err   error
}

// answer 按参数给出结果。
type answer func(args []any) (any, error)

// fakeBackend 记录桌面接口请求，默认立即返回 results；hold 中的方法由测试手动答复。
type fakeBackend struct {
	mu      sync.Mutex
	calls   []*call
	results map[string]any
	hold    map[string]bool
}

func (b *fakeBackend) Retry() {}

func (b *fakeBackend) holdOp(method string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.hold[method] = true
}

func (b *fakeBackend) Call(ctx context.Context, op string, in, out any) error {
	var request struct {
		Method string `json:"method"`
		Args   []any  `json:"args"`
	}
	body, _ := json.Marshal(in)
	_ = json.Unmarshal(body, &request)
	if op != "desktop" {
		request.Method = op
	}
	c := &call{Method: request.Method, Args: request.Args, reply: make(chan response, 1)}
	b.mu.Lock()
	b.calls = append(b.calls, c)
	value, held := b.results[c.Method], b.hold[c.Method]
	b.mu.Unlock()
	if held {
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
	if compute, ok := value.(answer); ok {
		result, err := compute(c.Args)
		if err != nil {
			return err
		}
		value = result
	}
	if err, ok := value.(error); ok {
		return err
	}
	if out == nil || value == nil {
		return nil
	}
	body, _ = json.Marshal(map[string]any{"value": value})
	return json.Unmarshal(body, out)
}

func (b *fakeBackend) named(method string) []*call {
	b.mu.Lock()
	defer b.mu.Unlock()
	var found []*call
	for _, c := range b.calls {
		if c.Method == method {
			found = append(found, c)
		}
	}
	return found
}

// rig 是一套只有对话区占位、工具条和检查器的界面。
type rig struct {
	*ui.Tester
	t       *testing.T
	panels  *Panels
	project *ui.Signal[desk.Project]
	session *ui.Signal[desk.SessionRef]
	backend *fakeBackend
	client  *desk.Client
	posts   chan func()
	told    []string
	saved   []string
	failed  []string
	opened  []string
	side    float32
}

const railWidth = 260

func newRig(t *testing.T, width, height float32, prepare ...func(*rig)) *rig {
	t.Helper()
	r := &rig{t: t, posts: make(chan func(), 10_000), backend: &fakeBackend{hold: map[string]bool{}, results: map[string]any{}}, side: railWidth}
	r.client = desk.NewClient(r.backend, func(fn func()) { r.posts <- fn })
	r.project = ui.NewSignal(desk.Project{ID: "p1", Name: "demo", Path: "/work/demo", Branch: "main"})
	r.session = ui.NewSignal(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	shell := desk.Shell{
		Client: r.client, Prefs: desk.OpenPrefs(""), Tell: func(text string) { r.told = append(r.told, text) }, Fail: func(err error) { r.failed = append(r.failed, err.Error()) },
		Saved:   func(text, path string) { r.saved = append(r.saved, text+" "+path) },
		OpenURL: func(url string) { r.opened = append(r.opened, url) }, RevealPath: func(path string) { r.opened = append(r.opened, "reveal:"+path) },
	}
	r.panels = New(shell, r.project, r.session)
	r.panels.SidebarWidth = func() float32 { return r.side }
	for _, fn := range prepare {
		fn(r)
	}
	view := func() {
		ui.Row().Style(st.Width(st.Fill), st.Height(st.Fill), st.Background(kit.Surface), st.TextColor(kit.Text)).Children(func() {
			ui.Box().Style(st.Width(railWidth), st.Height(st.Fill), st.NoShrink(true), st.Background(kit.Sidebar))
			ui.Box().Style(kit.Grow, st.Height(st.Fill), st.Overflow(st.Clip)).Hidden(r.panels.Focused).Children(r.panels.Rail)
			r.panels.View()
		})
	}
	r.Tester = ui.NewTester(view, width, height)
	t.Cleanup(func() { r.client.Close(); r.Tester.Close() })
	r.settle()
	return r
}

// settle 执行已返回的请求回调，直到一小段时间内没有新的回调。
func (r *rig) settle() {
	for {
		select {
		case fn := <-r.posts:
			fn()
		case <-time.After(15 * time.Millisecond):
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

// run 推进动画和定时器，同时处理期间返回的请求。
func (r *rig) run(d time.Duration) {
	for ; d > 0; d -= 50 * time.Millisecond {
		r.Advance(50 * time.Millisecond)
		for more := true; more; {
			select {
			case fn := <-r.posts:
				fn()
			default:
				more = false
			}
		}
	}
	r.settle()
}

func (r *rig) click(label string) {
	r.t.Helper()
	if err := r.Click(label); err != nil {
		r.t.Fatalf("点击「%s」：%v\n画面文字：%q", label, err, r.Texts())
	}
	r.settle()
}

// open 展开一个面板并等动画结束。
func (r *rig) open(view View) {
	r.t.Helper()
	r.panels.Show(view)
	r.run(400 * time.Millisecond)
}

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

func (r *rig) wantNo(texts ...string) {
	r.t.Helper()
	for _, text := range texts {
		if r.has(text) {
			r.t.Fatalf("画面不应出现「%s」：%q", text, r.Texts())
		}
	}
}

// count 断言某个接口的调用次数，返回最后一次。
func (r *rig) count(method string, n int) *call {
	r.t.Helper()
	calls := r.backend.named(method)
	if len(calls) != n {
		r.t.Fatalf("%s 应调用 %d 次，实际 %d 次", method, n, len(calls))
	}
	if n == 0 {
		return nil
	}
	return calls[n-1]
}

func (r *rig) node(role ui.AccessRole, name string) ui.AccessInfo {
	r.t.Helper()
	for _, item := range r.AccessAll() {
		if item.Role == role && item.Name == name {
			return item
		}
	}
	r.t.Fatalf("没有找到 %v「%s」", role, name)
	return ui.AccessInfo{}
}

// nodes 是辅助功能树中叫这个名字的元素。
func (r *rig) nodes(name string) (found []ui.AccessInfo) {
	for _, item := range r.AccessAll() {
		if item.Name == name {
			found = append(found, item)
		}
	}
	return found
}

func at(x, y float32) ui.Point { return ui.Point{X: x, Y: y} }

func middle(r ui.Rect) ui.Point { return at(r.X+r.W/2, r.Y+r.H/2) }

func (r *rig) focus(label string) {
	r.t.Helper()
	if err := r.Focus(label); err != nil {
		r.t.Fatal(err)
	}
}

// shot 在设置了 BINY_MYGO_SHOTS 时保存深色和浅色画面，名称为 panel-<页面>-<状态>-<主题>-new。
func (r *rig) shot(name string) {
	dir := os.Getenv("BINY_MYGO_SHOTS")
	if dir == "" {
		return
	}
	for _, dark := range []bool{false, true} {
		r.SetDark(dark)
		r.run(500 * time.Millisecond)
		theme := map[bool]string{true: "dark", false: "light"}[dark]
		file, err := os.Create(filepath.Join(dir, "panel-"+name+"-"+theme+"-new.png"))
		if err != nil {
			r.t.Fatal(err)
		}
		err = png.Encode(file, r.Image())
		file.Close()
		if err != nil {
			r.t.Fatal(err)
		}
	}
}

// clean 检查没有未跟踪的读取，也没有在界面构建期间写入状态。
func (r *rig) clean() {
	r.t.Helper()
	if reads := r.Untracked(); len(reads) > 0 {
		r.t.Errorf("有未跟踪的读取：%v", reads)
	}
	if writes := r.OwnedWrites(); len(writes) > 0 {
		r.t.Errorf("构建界面时写入了状态：%v", writes)
	}
}
