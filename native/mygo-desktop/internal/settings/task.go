package settings

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// task 是页面上互斥的一组动作：同一时间只执行一个，执行期间禁用控件，失败留在原处显示。
type task struct {
	client *desk.Client
	name   *ui.Signal[string]
	err    *ui.Signal[string]
}

func (c *Center) task() *task {
	return &task{client: c.Client, name: ui.NewSignal(""), err: ui.NewSignal("")}
}

func (t *task) busy() bool             { return t.name.Get() != "" }
func (t *task) doing(name string) bool { return t.name.Get() == name }

// start 占用任务，已经有动作在执行时返回 false。
func (t *task) start(name string) bool {
	if t.name.Peek() != "" {
		return false
	}
	t.name.Set(name)
	t.err.Set("")
	return true
}

func (t *task) finish(err error) {
	t.name.Set("")
	if err != nil {
		t.fail(err)
	}
}

// fail 显示失败原因。连接断开的提示在后台恢复后收起，其他失败留到下一次操作。
func (t *task) fail(err error) {
	t.err.Set(err.Error())
	if !errors.Is(err, bridge.ErrDisconnected) {
		return
	}
	var cancel func()
	cancel = t.client.On(desk.BackendReady, func(json.RawMessage) {
		cancel()
		if t.err.Peek() == err.Error() {
			t.err.Set("")
		}
	})
}

// run 执行一个桌面接口，成功后回调 done。done 可以为空。
func (t *task) run[T any](name string, done func(T), method string, args ...any) {
	if !t.start(name) {
		return
	}
	t.client.Invoke(func(value T, err error) {
		t.finish(err)
		if err == nil && done != nil {
			done(value)
		}
	}, method, args...)
}

// remote 是从桌面接口读取的一份数据。重新读取期间继续显示上一次的内容，迟到的旧结果不会覆盖新结果。
type remote[T any] struct {
	client  *desk.Client
	method  string
	args    func() []any
	value   *ui.Signal[T]
	ready   *ui.Signal[bool]
	loading *ui.Signal[bool]
	err     *ui.Signal[string]
	seq     int
	// at 是当前数据到达的时间。
	at time.Time
}

func newRemote[T any](c *Center, method string, args func() []any) *remote[T] {
	var zero T
	return &remote[T]{client: c.Client, method: method, args: args, value: ui.NewSignalFunc(zero, nil), ready: ui.NewSignal(false), loading: ui.NewSignal(false), err: ui.NewSignal("")}
}

// fetch 在页面出现时读取一份数据。
func fetch[T any](c *Center, method string, args ...any) *remote[T] {
	r := newRemote[T](c, method, func() []any { return args })
	ui.Current().After(0, r.load)
	return r
}

func (r *remote[T]) load() {
	r.seq++
	seq := r.seq
	r.loading.Set(true)
	var args []any
	if r.args != nil {
		args = r.args()
	}
	r.client.Invoke(func(value T, err error) {
		if seq != r.seq {
			return
		}
		r.loading.Set(false)
		if err != nil {
			r.err.Set(err.Error())
			return
		}
		r.use(value)
	}, r.method, args...)
}

// use 直接换上其他动作返回的新数据，进行中的读取作废。
func (r *remote[T]) use(value T) {
	r.seq++
	r.at = time.Now()
	r.loading.Set(false)
	r.err.Set("")
	r.value.Set(value)
	r.ready.Set(true)
}

// reset 在查询条件变更或关闭预览时丢弃旧数据，旧请求返回后不再写回。
func (r *remote[T]) reset() {
	var zero T
	r.seq++
	r.loading.Set(false)
	r.ready.Set(false)
	r.err.Set("")
	r.value.Set(zero)
}

func (r *remote[T]) get() T { return r.value.Get() }

// autosave 在停止输入一会儿后写入一个文本，同一时间只有一次写入。
type autosave struct {
	client *desk.Client
	text   *ui.Signal[string]
	write  func(value string, done func(ok bool))
	// report 在 dirty 变化后调用。
	report  func()
	dirty   bool
	writing bool
	edit    int
	cancel  func()
	waiting []func(bool)
}

const typingPause = 900 * time.Millisecond

func newAutosave(client *desk.Client, text string, write func(string, func(bool)), report func()) *autosave {
	return &autosave{client: client, text: ui.NewSignal(text), write: write, report: report, cancel: func() {}}
}

func (a *autosave) stop() { a.cancel() }

// typed 在每次输入后调用，dirty 为假表示这次内容不需要写入。
func (a *autosave) typed(dirty bool) {
	a.edit++
	a.dirty = dirty
	a.report()
	a.schedule()
}

func (a *autosave) schedule() {
	a.cancel()
	if a.dirty {
		a.cancel = after(a.client, typingPause, func() { a.commit(nil) })
	}
}

// commit 立即写入，没有改动时直接成功。done 可以为空。
func (a *autosave) commit(done func(bool)) {
	a.cancel()
	if done == nil {
		done = func(bool) {}
	}
	if !a.dirty {
		done(true)
		return
	}
	a.waiting = append(a.waiting, done)
	if a.writing {
		return
	}
	a.writing = true
	edit := a.edit
	a.write(strings.TrimSpace(a.text.Peek()), func(ok bool) {
		a.writing = false
		if ok && edit == a.edit {
			a.dirty = false
		}
		a.report()
		if edit != a.edit {
			a.schedule()
		}
		waiting := a.waiting
		a.waiting = nil
		for _, done := range waiting {
			done(ok)
		}
	})
}
