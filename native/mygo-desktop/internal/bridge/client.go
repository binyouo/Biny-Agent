package bridge

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

// ErrDisconnected 表示调用期间连接断开，请求是否执行未知。
var ErrDisconnected = errors.New("与后台的连接已断开")

// Error 是适配器返回的失败，Code 供界面区分处理。
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Message }

// OutcomeUnknown 报告请求可能已经执行：需要按事实核对，不能直接重发。
func OutcomeUnknown(err error) bool {
	var failure *Error
	return errors.Is(err, ErrDisconnected) || errors.As(err, &failure) && failure.Code == "outcome_unknown"
}

type reply struct {
	result json.RawMessage
	err    error
}

type request struct {
	ID     uint64 `json:"id"`
	Op     string `json:"op"`
	Params any    `json:"params,omitempty"`
}

// Conn 是一条到适配器的连接。断开后等待中的调用全部得到 ErrDisconnected。
type Conn struct {
	frames chan []byte
	w      io.WriteCloser

	mu      sync.Mutex
	next    uint64
	pending map[uint64]chan reply
	closed  bool
	err     error
	done    chan struct{}
}

// NewConn 开始读取 r，推送事件按到达顺序交给 onEvent；它阻塞时读取随之停下，压力传回适配器。
func NewConn(r io.Reader, w io.WriteCloser, onEvent func(json.RawMessage)) *Conn {
	c := &Conn{w: w, frames: make(chan []byte), pending: map[uint64]chan reply{}, done: make(chan struct{})}
	go c.write()
	go c.read(bufio.NewReaderSize(r, 64<<10), onEvent)
	return c
}

// Done 在连接断开后关闭。
func (c *Conn) Done() <-chan struct{} { return c.done }

// Err 返回导致连接关闭的首个错误，正常主动关闭时为 nil。
func (c *Conn) Err() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

func (c *Conn) read(r io.Reader, onEvent func(json.RawMessage)) {
	var readErr error
	defer func() { c.fail(readErr) }()
	for {
		body, err := ReadFrame(r)
		if err != nil {
			readErr = fmt.Errorf("read frame: %w", err)
			return
		}
		var kind struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(body, &kind); err != nil {
			readErr = fmt.Errorf("decode frame: %w", err)
			return
		}
		// 推送的其他字段由接收方解析：反向窗口请求的 id 是字符串，与回复的数字编号不同。
		if kind.Type != "response" {
			onEvent(body)
			continue
		}
		var head struct {
			ID     uint64          `json:"id"`
			Result json.RawMessage `json:"result"`
			Error  *Error          `json:"error"`
		}
		if err := json.Unmarshal(body, &head); err != nil {
			readErr = fmt.Errorf("decode response: %w", err)
			return
		}
		c.mu.Lock()
		ch := c.pending[head.ID]
		delete(c.pending, head.ID)
		c.mu.Unlock()
		if ch == nil {
			continue
		}
		if head.Error != nil {
			ch <- reply{err: head.Error}
		} else {
			ch <- reply{result: head.Result}
		}
	}
}

func (c *Conn) fail(cause error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	c.err = cause
	pending := c.pending
	c.pending = nil
	c.mu.Unlock()
	close(c.done)
	for _, ch := range pending {
		ch <- reply{err: ErrDisconnected}
	}
	_ = c.w.Close()
}

// Close 直接关闭管道，唤醒正在写入的协程和等待回执的调用方。
func (c *Conn) Close() { c.fail(nil) }

// 单个写入方保证帧不会交错。管道写满时，调用方仍能取消等待。
func (c *Conn) write() {
	for {
		select {
		case <-c.done:
			return
		case frame := <-c.frames:
			if _, err := c.w.Write(frame); err != nil {
				c.fail(fmt.Errorf("write frame: %w", err))
				return
			}
		}
	}
}

// Call 发送请求并等待结果。ctx 取消只放弃等待，不撤回已发出的请求。
func (c *Conn) Call(ctx context.Context, op string, params, out any) error {
	ch := make(chan reply, 1)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return ErrDisconnected
	}
	c.next++
	id := c.next
	c.pending[id] = ch
	c.mu.Unlock()

	defer func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}()
	if err := ctx.Err(); err != nil {
		return err
	}
	frame, err := encodeFrame(request{ID: id, Op: op, Params: params})
	if err != nil {
		return err
	}
	select {
	case c.frames <- frame:
	case <-ctx.Done():
		return ctx.Err()
	case <-c.done:
		return ErrDisconnected
	}
	select {
	case r := <-ch:
		if r.err != nil || out == nil {
			return r.err
		}
		return json.Unmarshal(r.result, out)
	case <-ctx.Done():
		return ctx.Err()
	}
}
