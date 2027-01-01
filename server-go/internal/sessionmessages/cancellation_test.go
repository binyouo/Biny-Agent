package sessionmessages

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

// siteContext records which checkContext call sites of this package polled the
// context, and can report a context error from one chosen site.
type siteContext struct {
	hits    map[string]int
	failAt  string
	failHit int
	err     error
}

func (*siteContext) Deadline() (time.Time, bool) { return time.Time{}, false }
func (*siteContext) Done() <-chan struct{}       { return nil }
func (*siteContext) Value(any) any               { return nil }
func (c *siteContext) Err() error {
	var pcs [8]uintptr
	frames := runtime.CallersFrames(pcs[:runtime.Callers(2, pcs[:])])
	inCheck := false
	for {
		frame, more := frames.Next()
		if inCheck {
			name := frame.Function[strings.LastIndex(frame.Function, "/")+1:]
			name = strings.TrimPrefix(name, "sessionmessages.")
			site := fmt.Sprintf("%s:%d", name, frame.Line)
			c.hits[site]++
			if site == c.failAt && c.hits[site] == c.failHit {
				return c.err
			}
			return nil
		}
		if strings.HasSuffix(frame.Function, "sessionmessages.checkContext") {
			inCheck = true
		}
		if !more {
			return nil
		}
	}
}

const cancellationNodes = 120

// cancellationLines reaches every loop of the computation: runtime events, tool
// pairing, a recovered result, a long parent chain and compatible selections.
// 调用放在最前面：结果归位时从后往前找它，找到就停，这样整个循环才会走完。
func cancellationLines() []string {
	var lines []string
	add := func(format string, args ...any) {
		sequence := len(lines) + 1
		lines = append(lines, fmt.Sprintf(format, args...)+fmt.Sprintf(`,"runtime":{"eventId":"e%d","eventSeq":%d}}`, sequence, sequence))
	}
	add(`{"type":"tool_call","tool":"t","toolCallId":"c"`)
	add(`{"type":"user_message","content":"x","messageId":"m0"`)
	for i := 1; i < cancellationNodes; i++ {
		add(`{"type":"user_message","content":"x","messageId":"m%d","parentMessageId":"m%d"`, i, i-1)
	}
	for i := 0; i < cancellationNodes; i++ {
		add(`{"type":"message_version_selected","messageId":"m%d","slotId":"m%d"`, i, i)
	}
	add(`{"type":"tool_result","tool":"t","toolCallId":"c","result":"ok","recovered":true`)
	return lines
}

// Every loop over events or nodes must poll the context. The number of polled
// sites per function is fixed here: a loop that loses its check, or a new loop
// without one, has to be noticed in this table.
func TestEveryLoopPollsTheContext(t *testing.T) {
	storage := newTestStorage(t)
	request := storage.baseRequest(t, "cancel-sites.jsonl", linesData(cancellationLines()...), 0, 200, false)

	polled := &siteContext{hits: map[string]int{}}
	result, err := ReadMessages(polled, request)
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != cancellationNodes+2 {
		t.Fatalf("total = %d", result.Total)
	}
	got := map[string]int{}
	for site, hits := range polled.hits {
		if hits < cancellationNodes {
			t.Errorf("%s polled %d times, want at least %d", site, hits, cancellationNodes)
		}
		got[site[:strings.LastIndex(site, ":")]]++
	}
	want := map[string]int{
		"validateHistory":          2, // runtime numbering, explicit tool call ids
		"validateToolPairing":      2, // calls without runtime, events with runtime
		"validateToolOutcomes":     1,
		"orderRecoveredResults":    2, // split, backward walk
		"buildActiveBranch":        6, // nodes, selections, children, walk, counts and their ancestor walk
		"buildActiveBranch.func1":  1, // pathFor
		"retainEvents":             1,
		"findTailBatch":            1,
		"completeCanonicalResults": 2,
		"projectCompleted":         1,
		"readMessagesWithHook":     1, // page sources
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("polled sites per function:\n got %v\nwant %v\nsites %v", got, want, polled.hits)
	}

	for site := range polled.hits {
		for _, failure := range []struct {
			err  error
			code string
		}{{context.Canceled, protocol.CodeCancelled}, {context.DeadlineExceeded, protocol.CodeDeadlineExceeded}} {
			ctx := &siteContext{hits: map[string]int{}, failAt: site, failHit: cancellationNodes / 2, err: failure.err}
			_, err := ReadMessages(ctx, request)
			if code := codeOf(err); code != failure.code {
				t.Errorf("%s: code = %q, want %q", site, code, failure.code)
			}
			if ctx.hits[site] != cancellationNodes/2 {
				t.Errorf("%s kept running after the context ended: %d polls", site, ctx.hits[site])
			}
		}
	}
}

// Without nodes every event is kept by a separate loop.
func TestRetainWithoutNodesPollsTheContext(t *testing.T) {
	ctx := &siteContext{hits: map[string]int{}}
	ordered := make([]eventLine, cancellationNodes)
	for i := range ordered {
		ordered[i].event = map[string]any{"type": "error"}
	}
	if _, kept, err := retainEvents(ctx, ordered, nil, nil); err != nil || len(kept) != len(ordered) {
		t.Fatalf("kept=%d err=%v", len(kept), err)
	}
	if len(ctx.hits) != 1 {
		t.Fatalf("sites = %v", ctx.hits)
	}
	for site, hits := range ctx.hits {
		if hits != len(ordered) {
			t.Fatalf("%s polled %d times", site, hits)
		}
	}
}

func TestCancellationBetweenLinesAndBeforeStart(t *testing.T) {
	storage := newTestStorage(t)
	line := `{"type":"user_message","content":"x"}`
	request := storage.baseRequest(t, "cancel.jsonl", linesData(line, line, line), 0, 200, false)

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := ReadMessages(ctx, request)
	expectCode(t, err, protocol.CodeCancelled)

	expired, stop := context.WithTimeout(context.Background(), -1)
	defer stop()
	_, err = ReadMessages(expired, request)
	expectCode(t, err, protocol.CodeDeadlineExceeded)

	ctx, cancel = context.WithCancel(context.Background())
	defer cancel()
	last := int64(0)
	_, err = readMessagesWithHook(ctx, request, func(number int64) error {
		last = number
		if number == 2 {
			cancel()
		}
		return nil
	})
	expectCode(t, err, protocol.CodeCancelled)
	if last != 2 {
		t.Fatalf("line loop went on to line %d", last)
	}
	if !errors.Is(ctx.Err(), context.Canceled) {
		t.Fatal("context was not cancelled")
	}
}
