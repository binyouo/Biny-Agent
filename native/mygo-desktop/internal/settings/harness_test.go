package settings

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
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

//go:embed testdata/settings.json
var fixtureBody []byte

// fixture 返回适配器在示例项目里给出的真实启动数据和设置快照。
func fixture(t *testing.T) (bootstrap, snapshot doc) {
	t.Helper()
	var content doc
	if err := json.Unmarshal(fixtureBody, &content); err != nil {
		t.Fatal(err)
	}
	return fields(content, "bootstrap"), fields(content, "snapshot")
}

type call struct {
	method string
	args   []any
	reply  chan response
}

type response struct {
	value any
	err   error
}

// fakeBackend 记录桌面接口调用。results 可以是固定值、error 或按参数计算的函数，hold 中的调用由测试答复。
type fakeBackend struct {
	mu      sync.Mutex
	calls   []*call
	results map[string]any
	hold    map[string]bool
}

func (b *fakeBackend) Call(ctx context.Context, op string, in, out any) error {
	var params struct {
		Method string
		Args   []any
	}
	body, _ := json.Marshal(in)
	_ = json.Unmarshal(body, &params)
	if op != "desktop" {
		var input doc
		_ = json.Unmarshal(body, &input)
		params.Method, params.Args = op, []any{input}
	}
	c := &call{method: params.Method, args: params.Args, reply: make(chan response, 1)}
	b.mu.Lock()
	b.calls = append(b.calls, c)
	value, held := b.results[c.method], b.hold[c.method]
	b.mu.Unlock()
	if held {
		select {
		case r := <-c.reply:
			value = r.value
			if r.err != nil {
				return r.err
			}
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if compute, ok := value.(func(args []any) any); ok {
		value = compute(c.args)
	}
	if err, ok := value.(error); ok {
		return err
	}
	if value == nil {
		return nil
	}
	if op == "desktop" {
		value = map[string]any{"value": value}
	}
	body, _ = json.Marshal(value)
	return json.Unmarshal(body, out)
}

func (b *fakeBackend) Retry() {}

func (b *fakeBackend) holdOp(method string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.hold[method] = true
}

func (b *fakeBackend) named(method string) []*call {
	b.mu.Lock()
	defer b.mu.Unlock()
	var found []*call
	for _, c := range b.calls {
		if c.method == method {
			found = append(found, c)
		}
	}
	return found
}

func (b *fakeBackend) set(method string, value any) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.results[method] = value
}

type rig struct {
	*ui.Tester
	t        *testing.T
	c        *Center
	backend  *fakeBackend
	posts    chan func()
	failures []string
	// granting 是请求过的授权，grantErr 不为空时引导失败。
	granting  []string
	grantErr  error
	opened    []string
	committed []string
	snapshot  doc
	project   *ui.Signal[bool]
	running   *ui.Signal[bool]
	tasks     *ui.Signal[bool]
	files     []string
	workspace *ui.Signal[desk.Workspace]
	edited    []bool
	// login 是假的系统登录项，loginErr 不为空时写入失败。
	login    bool
	loginErr error
}

// newRig 准备一个打开了示例项目的窗口。save 默认像适配器一样合并改动并返回新快照。
func newRig(t *testing.T, width, height float32) *rig {
	t.Helper()
	kit.FontSize.Set(13)
	bootstrap, snapshot := fixture(t)
	r := &rig{t: t, posts: make(chan func(), 10_000), snapshot: snapshot, project: ui.NewSignal(true), running: ui.NewSignal(false), tasks: ui.NewSignal(false),
		backend: &fakeBackend{hold: map[string]bool{}, results: map[string]any{"settingsSnapshot": snapshot, "activitySettings": doc{"activity": snapshot["activity"], "configRevision": snapshot["configRevision"]}}}}
	r.backend.results["saveSettings"] = func(args []any) any { return r.save(fields(args[1])) }
	r.backend.results["quickChatSettings"] = bootstrap["quickChatSettings"]
	r.backend.results["setQuickChatSettings"] = func(args []any) any { return args[0] }
	r.workspace = ui.NewSignalFunc(as[desk.Workspace](bootstrap["workspace"]), nil)
	projects := as[[]desk.Project](bootstrap["projects"])
	client := desk.NewClient(r.backend, func(fn func()) { r.posts <- fn })
	shell := desk.Shell{
		Client: client, Prefs: desk.OpenPrefs(""), Tell: func(text string) { r.failures = append(r.failures, text) }, Fail: func(err error) { r.failures = append(r.failures, err.Error()) },
		OpenURL: func(url string) { r.opened = append(r.opened, url) }, RevealPath: func(path string) { r.opened = append(r.opened, path) },
		ChooseFiles: func(done func([]string)) { done(r.files) },
		GrantPermission: func(kind string, done func(error)) {
			r.granting = append(r.granting, kind)
			done(r.grantErr)
		},
	}
	r.c = New(shell, Hooks{
		Workspace:         func() (desk.Workspace, bool) { return r.workspace.Get(), r.project.Get() },
		SessionRunning:    r.running.Get,
		TasksRunning:      r.tasks.Get,
		Projects:          func() []desk.Project { return projects },
		PersonalProjectID: fixed("personal"),
		Version:           fixed("0.1.3"),
		QuickChat:         func() json.RawMessage { body, _ := json.Marshal(bootstrap["quickChatSettings"]); return body },
		Committed: func(_ json.RawMessage, scope string, applied []string) {
			r.committed = append(r.committed, scope+":"+strings.Join(applied, ","))
		},
		Edited:          func(edited bool) { r.edited = append(r.edited, edited) },
		OpenProject:     func() { r.opened = append(r.opened, "project") },
		OpenSession:     func(ref desk.SessionRef) { r.opened = append(r.opened, ref.ProjectID+"/"+ref.SessionID) },
		OpenSessionByID: func(id string) { r.opened = append(r.opened, "session "+id) },
		OpenAtLogin:     func() bool { return r.login },
		SetOpenAtLogin: func(on bool) error {
			if r.loginErr != nil {
				return r.loginErr
			}
			r.login = on
			return nil
		},
	})
	r.Tester = ui.NewTester(func() {
		ui.Box().Style(st.Size(st.Fill), st.Background(kit.Surface)).Children(func() { ui.Show(r.c.IsOpen, r.c.View) })
	}, width, height)
	r.SetDark(true)
	t.Cleanup(func() {
		if untracked := r.Untracked(); len(untracked) > 0 {
			t.Errorf("视图里有不会更新的读取：%v", untracked)
		}
		if writes := r.OwnedWrites(); len(writes) > 0 {
			t.Errorf("绘制过程中写入了状态：%v", writes)
		}
		client.Close()
		r.Tester.Close()
	})
	return r
}

// save 模拟保存事务：写入传来的字段，版本号加一。
func (r *rig) save(input doc) doc {
	input = fields(received(input))
	next := r.snapshot
	applied := []any{}
	for key, value := range input {
		if strings.HasPrefix(key, "expected") {
			continue
		}
		applied = append(applied, key)
		next = put(next, merge(fields(next, key), value), key)
		if fields(value) == nil {
			next = put(next, value, key)
		}
	}
	next = put(next, str(next, "configRevision")+"+", "configRevision")
	r.snapshot = next
	return doc{"status": "committed", "journalId": "j", "appliedFields": applied, "snapshot": next}
}

// received 是适配器交给服务的内容：明确的空值还原成 null。
func received(value any) any {
	switch value := value.(type) {
	case doc:
		if value["$null"] == true {
			return nil
		}
		out := doc{}
		for key, item := range value {
			out[key] = received(item)
		}
		return out
	case []any:
		out := make([]any, len(value))
		for i, item := range value {
			out[i] = received(item)
		}
		return out
	}
	return value
}

func (r *rig) open(tab string) {
	r.c.Open(tab)
	r.settle()
}

// autosave 让自动保存的计时走完，再执行返回的回调。
func (r *rig) autosave() {
	r.Advance(autosaveDelay)
	r.settle()
}

// saved 让自动保存立即执行，返回各次提交合在一起的内容：每个字段取最近一次提交的值。
// 改动可能在操作途中就分几次保存，草稿字段每次都整段提交，所以按字段合并即是最终写入的内容。
func (r *rig) saved() doc {
	r.t.Helper()
	r.autosave()
	calls := r.backend.named("saveSettings")
	if len(calls) == 0 {
		r.t.Fatal("没有自动保存")
	}
	merged := doc{}
	for _, c := range calls {
		for key, value := range fields(c.args[1]) {
			merged[key] = value
		}
	}
	return merged
}

// settle 执行已返回的回调，直到一小段时间内没有新的回调。
func (r *rig) settle() {
	r.Advance(time.Millisecond)
	for idle := 0; idle < 2; {
		select {
		case fn := <-r.posts:
			fn()
			idle = 0
		case <-time.After(8 * time.Millisecond):
			r.Advance(time.Millisecond)
			idle++
		}
	}
}

// control 找到名为 label 的控件，必要时把它滚动到可见的位置。文字和控件同名时取控件。
func (r *rig) control(label string, roles ...ui.AccessRole) (ui.AccessInfo, bool) {
	find := func() (ui.AccessInfo, bool) {
		for _, info := range r.AccessAll() {
			if info.Name == label && slices.Contains(roles, info.Role) {
				return info, true
			}
		}
		return ui.AccessInfo{}, false
	}
	info, ok := find()
	// 滚动内容区里的滚动容器，从头开始找。
	content := r.bounds("Biny 设置")
	at := ui.Point{X: content.X + content.W*0.7, Y: content.Y + content.H*0.6}
	for step := 0; ok && info.Bounds.H == 0 && step < 30; step++ {
		dy := float32(150)
		if step == 0 {
			dy = -10_000
		}
		r.Scroll(at, 0, dy)
		r.Advance(50 * time.Millisecond)
		info, ok = find()
	}
	return info, ok && info.Bounds.H > 0
}

var fieldRoles = []ui.AccessRole{ui.RoleTextField, ui.RoleComboBox, ui.RoleSearch}
var clickRoles = []ui.AccessRole{ui.RoleButton, ui.RoleSwitch, ui.RoleCheckBox, ui.RoleRadio, ui.RoleLink, ui.RoleComboBox, ui.RolePopUpButton, ui.RoleToggleButton, ui.RoleDisclosure, ui.RoleMenuItem, ui.RoleMenuButton, ui.RoleTab, ui.RoleMenuItemRadio, ui.RoleSlider}

func (r *rig) click(label string) {
	r.t.Helper()
	// 加载设置快照时，后台回调可能晚于首帧。等到实际控件出现再操作。
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); {
		if _, ok := r.control(label, clickRoles...); ok || r.has(label) {
			break
		}
		r.settle()
	}
	if info, ok := r.control(label, clickRoles...); ok {
		r.ClickAt(ui.Point{X: info.Bounds.X + info.Bounds.W/2, Y: info.Bounds.Y + info.Bounds.H/2})
	} else if err := r.Click(label); err != nil {
		r.t.Fatalf("点击「%s」：%v\n画面文字：%q", label, err, r.Texts())
	}
	r.settle()
}

// clickIn 点击名为 region 的弹窗里的控件，用于页面上有同名按钮的情况。
func (r *rig) clickIn(region, label string) {
	r.t.Helper()
	r.control(region, ui.RoleGroup, ui.RoleRadioGroup)
	// 行标题和控件可能同名，逐个范围找。
	for _, outer := range r.AccessAll() {
		if outer.Name != region {
			continue
		}
		for _, info := range r.AccessAll() {
			if middle := (ui.Point{X: info.Bounds.X + info.Bounds.W/2, Y: info.Bounds.Y + info.Bounds.H/2}); info.Name == label && slices.Contains(clickRoles, info.Role) && outer.Bounds.Contains(middle) {
				r.ClickAt(middle)
				r.settle()
				return
			}
		}
	}
	r.t.Fatalf("「%s」里没有「%s」：%q", region, label, r.Texts())
}

// slide 把滑杆移到最小值，再向右移动 steps 步。
func (r *rig) slide(label string, steps int) {
	r.t.Helper()
	r.click(label)
	r.press(ui.KeyHome)
	for range steps {
		r.press(ui.KeyRight)
	}
}

func (r *rig) press(key ui.Key) {
	r.Key(0, key)
	r.settle()
}

// enter 把输入框的内容换成 text。
func (r *rig) enter(label, text string) {
	r.t.Helper()
	if info, ok := r.control(label, fieldRoles...); ok {
		r.ClickAt(ui.Point{X: info.Bounds.X + info.Bounds.W/2, Y: info.Bounds.Y + info.Bounds.H/2})
	} else if err := r.Focus(label); err != nil {
		r.t.Fatalf("聚焦「%s」：%v\n画面文字：%q", label, err, r.Texts())
	}
	r.Command("selectAll")
	if text == "" {
		r.Key(0, ui.KeyBackspace)
	} else {
		r.Type(text)
	}
	r.settle()
}

// pick 在下拉框里选择一项。
func (r *rig) pick(label, option string) {
	r.t.Helper()
	r.click(label)
	r.Advance(300 * time.Millisecond)
	r.click(option)
	r.Advance(300 * time.Millisecond)
}

func (r *rig) has(text string) bool {
	return r.HasText(text) || slices.ContainsFunc(r.AccessAll(), func(a ui.AccessInfo) bool {
		return strings.Contains(a.Name, text) || strings.Contains(a.Placeholder, text) || strings.Contains(a.Value, text)
	})
}

func (r *rig) want(texts ...string) {
	r.t.Helper()
	for _, text := range texts {
		for deadline := time.Now().Add(2 * time.Second); !r.has(text) && time.Now().Before(deadline); {
			r.settle()
		}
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

// last 是某个接口最近一次调用的参数。
func (r *rig) last(method string) []any {
	r.t.Helper()
	calls := r.backend.named(method)
	if len(calls) == 0 {
		r.t.Fatalf("没有调用 %s", method)
	}
	return calls[len(calls)-1].args
}

func (r *rig) reply(method string, value any, err error) {
	r.t.Helper()
	calls := r.backend.named(method)
	if len(calls) == 0 {
		r.t.Fatalf("没有调用 %s", method)
	}
	calls[len(calls)-1].reply <- response{value, err}
	r.settle()
}

func (r *rig) bounds(label string) ui.Rect {
	r.t.Helper()
	box, ok := r.Find(label)
	if !ok {
		r.t.Fatalf("找不到「%s」：%q", label, r.Texts())
	}
	return box
}

// shot 在设置了 BINY_MYGO_SHOTS 时保存深色和浅色画面，供人工检查布局。
func (r *rig) shot(name string) {
	dir := os.Getenv("BINY_MYGO_SHOTS")
	if dir == "" {
		return
	}
	r.MoveTo(ui.Point{X: 2, Y: 2})
	for _, dark := range []bool{true, false} {
		r.SetDark(dark)
		r.Advance(700 * time.Millisecond)
		theme := "light"
		if dark {
			theme = "dark"
		}
		file, err := os.Create(filepath.Join(dir, "settings-"+name+"-"+theme+"-new.png"))
		if err != nil {
			r.t.Fatal(err)
		}
		if err := errors.Join(png.Encode(file, r.Image()), file.Close()); err != nil {
			r.t.Fatal(err)
		}
	}
	r.SetDark(true)
}
