package sessionsummary

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

type hookContext struct {
	ctx     context.Context
	calls   int
	trigger int
	err     error
}

func (h *hookContext) Deadline() (time.Time, bool) { return h.ctx.Deadline() }
func (h *hookContext) Done() <-chan struct{}       { return h.ctx.Done() }
func (h *hookContext) Value(key any) any           { return h.ctx.Value(key) }
func (h *hookContext) Err() error {
	h.calls++
	if h.calls >= h.trigger {
		return h.err
	}
	return nil
}

func TestSummaryCancellationAndTimeout(t *testing.T) {
	storage := newTestStorage(t)
	validLine := "{\"type\":\"user_message\",\"content\":\"hi\"}\n"
	request := storage.writeFile(t, "cancel.jsonl", []byte(validLine))

	t.Run("canceled before directories", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		_, err := ReadSummary(ctx, request)
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	t.Run("canceled during directory checks", func(t *testing.T) {
		ctx := &hookContext{ctx: context.Background(), trigger: 2, err: context.Canceled}
		_, err := ReadSummary(ctx, request)
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
		if ctx.calls < 2 {
			t.Fatalf("context polled %d times", ctx.calls)
		}
	})

	t.Run("canceled in read loop", func(t *testing.T) {
		longLine := "{\"type\":\"user_message\",\"content\":\"" + strings.Repeat("a", 80*1024) + "\"}\n"
		bigRequest := storage.writeFile(t, "big.jsonl", []byte(longLine))
		ctx := &hookContext{ctx: context.Background(), trigger: 11, err: context.Canceled}
		_, err := ReadSummary(ctx, bigRequest)
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
		if ctx.calls < 11 {
			t.Fatalf("context polled %d times", ctx.calls)
		}
	})

	t.Run("deadline in read loop", func(t *testing.T) {
		longLine := "{\"type\":\"user_message\",\"content\":\"" + strings.Repeat("a", 80*1024) + "\"}\n"
		bigRequest := storage.writeFile(t, "big-deadline.jsonl", []byte(longLine))
		ctx := &hookContext{ctx: context.Background(), trigger: 11, err: context.DeadlineExceeded}
		_, err := ReadSummary(ctx, bigRequest)
		if code := errorCode(err); code != protocol.CodeDeadlineExceeded {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	t.Run("canceled between lines", func(t *testing.T) {
		threeLines := []byte(validLine + validLine + validLine)
		lineRequest := storage.writeFile(t, "lines.jsonl", threeLines)
		ctx, cancel := context.WithCancel(context.Background())
		_, err := readSummaryWithHook(ctx, lineRequest, func(lineNumber int64) error {
			if lineNumber == 1 {
				cancel()
			}
			return nil
		})
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	t.Run("canceled before final checks", func(t *testing.T) {
		lineRequest := storage.writeFile(t, "final.jsonl", []byte(validLine))
		ctx, cancel := context.WithCancel(context.Background())
		_, err := readSummaryWithHook(ctx, lineRequest, func(lineNumber int64) error {
			cancel()
			return nil
		})
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	t.Run("canceled during long line decoding", func(t *testing.T) {
		line := "{\"type\":\"user_message\",\"content\":\"" + strings.Repeat("a", 200*1024) + "\"}\n"
		ctx := &hookContext{ctx: context.Background(), trigger: 3, err: context.Canceled}
		_, err := summarizeBytesWithHook(ctx, []byte(line), nil)
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	t.Run("canceled during long line JSON scan", func(t *testing.T) {
		line := "{\"type\":\"user_message\",\"content\":\"" + strings.Repeat("a", 200*1024) + "\"}\n"
		ctx := &hookContext{ctx: context.Background(), trigger: 10, err: context.Canceled}
		_, err := summarizeBytesWithHook(ctx, []byte(line), nil)
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
		if ctx.calls < 10 {
			t.Fatalf("context polled %d times", ctx.calls)
		}
	})

	t.Run("deadline during long line JSON scan", func(t *testing.T) {
		line := "{\"type\":\"user_message\",\"content\":\"" + strings.Repeat("a", 200*1024) + "\"}\n"
		ctx := &hookContext{ctx: context.Background(), trigger: 10, err: context.DeadlineExceeded}
		_, err := summarizeBytesWithHook(ctx, []byte(line), nil)
		if code := errorCode(err); code != protocol.CodeDeadlineExceeded {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	t.Run("canceled in long whitespace line", func(t *testing.T) {
		line := strings.Repeat(" ", 200*1024) + "\n"
		ctx := &hookContext{ctx: context.Background(), trigger: 7, err: context.Canceled}
		_, err := summarizeBytesWithHook(ctx, []byte(line), nil)
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	t.Run("canceled in long number", func(t *testing.T) {
		line := "{\"type\":\"error\",\"message\":\"m\",\"detail\":" + strings.Repeat("1", 200*1024) + "}\n"
		ctx := &hookContext{ctx: context.Background(), trigger: 12, err: context.Canceled}
		_, err := summarizeBytesWithHook(ctx, []byte(line), nil)
		if code := errorCode(err); code != protocol.CodeCancelled {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})
}
