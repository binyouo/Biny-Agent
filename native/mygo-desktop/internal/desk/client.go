// Package desk 是界面访问适配器的唯一入口：按名称调用桌面接口、订阅推送，并定义各页面共用的数据结构。
package desk

import (
	"context"
	"encoding/json"
	"sync/atomic"
)

// Backend 是适配器进程的最小能力，测试用内存实现代替。
type Backend interface {
	Call(ctx context.Context, op string, params, out any) error
	Retry()
}

// Client 把请求放到后台执行，结果和推送都回到界面线程。
type Client struct {
	Backend
	ctx       context.Context
	cancel    context.CancelFunc
	post      func(func())
	listeners map[string][]*listener
	pending   atomic.Int64
}

type listener struct{ fn func(json.RawMessage) }

func NewClient(backend Backend, post func(func())) *Client {
	ctx, cancel := context.WithCancel(context.Background())
	return &Client{Backend: backend, ctx: ctx, cancel: cancel, post: post, listeners: map[string][]*listener{}}
}

// Close 放弃等待中的调用，之后到达的结果不再回调。
func (c *Client) Close()       { c.cancel() }
func (c *Client) Closed() bool { return c.ctx.Err() != nil }

// Post 把函数送回界面线程执行。
func (c *Client) Post(fn func()) {
	c.post(func() {
		if !c.Closed() {
			fn()
		}
	})
}

// Op 调用适配器自己的操作。
func (c *Client) Op(op string, in, out any, done func(error)) {
	c.pending.Add(1)
	go func() {
		defer c.pending.Add(-1)
		err := c.Call(c.ctx, op, in, out)
		if c.Closed() {
			return
		}
		c.Post(func() {
			if done != nil {
				done(err)
			}
		})
	}()
}

// Pending 是已发起、结果还没有送回界面线程的调用数。
func (c *Client) Pending() int { return int(c.pending.Load()) }

// Null 表示参数确实是 null；Go 的 nil 在桌面接口里等于省略。
var Null any = map[string]bool{"$null": true}

// KeepNull 把读到的 null 换成 Null，原样写回一份含有空值的设置时使用。
func KeepNull(value any) any {
	switch value := value.(type) {
	case nil:
		return Null
	case map[string]any:
		out := make(map[string]any, len(value))
		for key, item := range value {
			out[key] = KeepNull(item)
		}
		return out
	}
	return value
}

// Bytes 是二进制参数。
func Bytes(data []byte) any { return map[string][]byte{"$bytes": data} }

type envelope[T any] struct {
	Value T `json:"value"`
}

// Invoke 调用一个桌面接口，参数顺序与 DesktopApi 相同。done 可以为空。
func (c *Client) Invoke[T any](done func(T, error), method string, args ...any) {
	if args == nil {
		args = []any{}
	}
	out := new(envelope[T])
	c.Op("desktop", map[string]any{"method": method, "args": args}, out, func(err error) {
		if done != nil {
			done(out.Value, err)
		}
	})
}

// Run 调用不需要返回值的桌面接口，只在失败时回调。
func (c *Client) Run(failed func(error), method string, args ...any) {
	c.Invoke(func(_ json.RawMessage, err error) {
		if err != nil && failed != nil {
			failed(err)
		}
	}, method, args...)
}

// On 订阅桌面推送，返回取消函数。
func (c *Client) On[T any](method string, fn func(T)) (cancel func()) {
	entry := &listener{fn: func(body json.RawMessage) {
		var value T
		if len(body) == 0 || json.Unmarshal(body, &value) == nil {
			fn(value)
		}
	}}
	c.listeners[method] = append(c.listeners[method], entry)
	return func() {
		kept := make([]*listener, 0, len(c.listeners[method]))
		for _, existing := range c.listeners[method] {
			if existing != entry {
				kept = append(kept, existing)
			}
		}
		c.listeners[method] = kept
	}
}

// Emit 把一条桌面推送交给订阅者。
func (c *Client) Emit(method string, payload json.RawMessage) {
	for _, entry := range c.listeners[method] {
		entry.fn(payload)
	}
}
