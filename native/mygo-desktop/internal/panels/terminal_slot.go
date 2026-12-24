package panels

import (
	"context"
	"fmt"
	"io"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

type terminalSlot struct{ SlotID, TerminalID string }
type terminalHandle struct {
	TerminalID, Replay, Kind string
	Sequence                 int64
}
type terminalEvent struct {
	TerminalID, Type, Data string
	ExitCode               int
	Sequence               int64
}

// 回放已经包含 sequence 及之前的数据。退出后不再接收旧进程的任何内容。
func nextTerminalEvent(id string, sequence int64, exited bool, event terminalEvent) (bool, error) {
	if exited || event.TerminalID != id || event.Sequence <= sequence {
		return false, nil
	}
	if event.Sequence != sequence+1 {
		return false, fmt.Errorf("终端输出不连续，请重新连接")
	}
	if event.Type != "data" && event.Type != "exit" {
		return false, fmt.Errorf("未知终端事件 %q", event.Type)
	}
	return true, nil
}

// Ghostty 在自己的输入队列里逐次调用 Write。等桥接回执再返回，避免按键重排。
// 适配器的输出在界面线程按序 Feed；Read 等待关闭，不另起 PTY。
type terminalConn struct {
	ctx    context.Context
	cancel context.CancelFunc
	client *desk.Client
	id     string
	fail   func(error)
}

func (c *terminalConn) Read([]byte) (int, error) { <-c.ctx.Done(); return 0, io.EOF }
func (c *terminalConn) Close() error             { c.cancel(); return nil }
func (c *terminalConn) invoke(method string, args ...any) error {
	if c.ctx.Err() != nil {
		return io.ErrClosedPipe
	}
	err := c.client.Call(c.ctx, "desktop", map[string]any{"method": method, "args": args}, nil)
	if err != nil && c.ctx.Err() == nil {
		c.client.Post(func() {
			if c.ctx.Err() == nil {
				c.fail(err)
			}
		})
	}
	return err
}
func (c *terminalConn) Write(data []byte) (int, error) {
	const limit = 256 << 10
	for offset := 0; offset < len(data); {
		end := min(len(data), offset+limit)
		for end < len(data) && end > offset && !utf8.RuneStart(data[end]) {
			end--
		}
		if end == offset {
			return offset, fmt.Errorf("终端输入不是有效的 UTF-8")
		}
		if err := c.invoke("writeTerminal", c.id, string(data[offset:end])); err != nil {
			return offset, err
		}
		offset = end
	}
	return len(data), nil
}
func (c *terminalConn) Resize(cols, rows int) error {
	return c.invoke("resizeTerminal", c.id, min(1000, max(2, cols)), min(1000, max(2, rows)))
}
