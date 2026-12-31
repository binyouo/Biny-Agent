package searchproject

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

func lines(parts ...string) []byte {
	return []byte(strings.Join(parts, "\n") + "\n")
}

func TestProjectBasicRows(t *testing.T) {
	input := lines(
		"",
		"not json",
		`{"type":"tool_call","tool":"read"}`,
		`{"type":"user_message","content":"  Hello World  ","messageId":"u1","time":"2025-01-01T00:00:00.000Z"}`,
		`{"type":"assistant_message","content":"<think>secret</think>Hello 中文"}`,
		`{"type":"user_message","content":"   \u00a0\ufeff  "}`,
		`{"type":"user_message","content":"receipt","auditOnly":true,"metadata":{"queuedDelivery":"steer"}}`,
	)
	result, err := Project(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Rows) != 2 {
		t.Fatalf("rows = %+v", result.Rows)
	}
	first := result.Rows[0]
	if first.Line != 4 || first.Role != "user" || first.Content != "  Hello World  " {
		t.Fatalf("first = %+v", first)
	}
	if first.MessageID == nil || *first.MessageID != "u1" || first.Time == nil || *first.Time != "2025-01-01T00:00:00.000Z" {
		t.Fatalf("first metadata = %+v", first)
	}
	if first.Tokens != "hello world" {
		t.Fatalf("first tokens = %q", first.Tokens)
	}
	second := result.Rows[1]
	if second.Line != 5 || second.Role != "assistant" || second.Content != "Hello 中文" {
		t.Fatalf("second = %+v", second)
	}
	if second.MessageID != nil || second.Time != nil {
		t.Fatalf("second optional fields = %+v", second)
	}
	if second.Tokens != "hello 中文" {
		t.Fatalf("second tokens = %q", second.Tokens)
	}
}

func TestProjectEmptyResultIsArray(t *testing.T) {
	result, err := Project(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != `{"rows":[]}` {
		t.Fatalf("json = %s", raw)
	}
}

func TestProjectLoneSurrogateLexical(t *testing.T) {
	accept := []string{
		`{"type":"user_message","content":"\\ud800"}`,
		`{"type":"user_message","content":"\ud83d\ude00"}`,
	}
	for _, line := range accept {
		if _, err := Project(context.Background(), lines(line)); err != nil {
			t.Fatalf("line %s: unexpected error %v", line, err)
		}
	}
	reject := []string{
		`{"type":"user_message","content":"\ud800"}`,
		`{"type":"user_message","content":"\udc00"}`,
		`{"type":"user_message","content":"\\\ud800"}`,
	}
	for _, line := range reject {
		_, err := Project(context.Background(), lines(line))
		var perr *protocol.Error
		if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedLoneSurrogate {
			t.Fatalf("line %s: err = %v", line, err)
		}
	}
}

func deepEvent(depth int) string {
	// Top object counts as depth 1; each nested array adds one.
	prefix := `{"type":"tool_call","x":`
	suffix := `}`
	return prefix + strings.Repeat("[", depth-1) + strings.Repeat("]", depth-1) + suffix
}

func TestProjectNestingDepthBoundary(t *testing.T) {
	if _, err := Project(context.Background(), lines(deepEvent(maxLineNestingDepth))); err != nil {
		t.Fatalf("at limit: %v", err)
	}
	_, err := Project(context.Background(), lines(deepEvent(maxLineNestingDepth+1)))
	var perr *protocol.Error
	if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedNestingDepth {
		t.Fatalf("over limit: err = %v", err)
	}
}

func TestProjectInvalidEventShapeSkipped(t *testing.T) {
	input := lines(
		`{"Type":"user_message","content":"case"}`,
		`{"type":"user_message","Content":"case"}`,
		`{"type":"user_message","content":1}`,
		`{"type":"user_message","content":"x","messageId":null}`,
		`{"type":"user_message","content":"x","metadata":[]}`,
		`{"type":"user_message","content":"x","runtime":{"eventId":"a","eventSeq":0}}`,
		`{"type":"user_message","content":"x","runtime":{"eventId":"a","eventSeq":1,"runId":""}}`,
		`{"type":"user_message","content":"x","type":"tool_call"}`,
	)
	result, err := Project(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Rows) != 0 {
		t.Fatalf("rows = %+v", result.Rows)
	}
}

func TestProjectRuntimeValidationAccepted(t *testing.T) {
	input := lines(`{"type":"user_message","content":"ok","runtime":{"eventId":"e1","eventSeq":2,"runId":"r","turnId":"t","extra":1}}`)
	result, err := Project(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Rows) != 1 {
		t.Fatalf("rows = %+v", result.Rows)
	}
}

func TestProjectInvalidUTF8Replacement(t *testing.T) {
	input := append([]byte(`{"type":"user_message","content":"`), 0xff, 0xfe)
	input = append(input, []byte(`"}`+"\n")...)
	result, err := Project(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Rows) != 1 || result.Rows[0].Content != "\ufffd\ufffd" {
		t.Fatalf("rows = %+v", result.Rows)
	}
}

func TestProjectContextCancellation(t *testing.T) {
	input := lines(`{"type":"user_message","content":"x"}`)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Project(ctx, input); !errors.Is(err, context.Canceled) {
		t.Fatalf("pre-cancelled err = %v", err)
	}
	deadlineCtx, deadlineCancel := context.WithTimeout(context.Background(), -1)
	defer deadlineCancel()
	if _, err := Project(deadlineCtx, input); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("deadline err = %v", err)
	}
}

type cancelAfterChecks struct {
	calls    int
	cancelAt int
	err      error
}

func (c *cancelAfterChecks) Deadline() (time.Time, bool) { return time.Time{}, false }
func (c *cancelAfterChecks) Done() <-chan struct{}       { return nil }
func (c *cancelAfterChecks) Err() error {
	c.calls++
	if c.calls >= c.cancelAt {
		if c.err != nil {
			return c.err
		}
		return context.Canceled
	}
	return nil
}
func (c *cancelAfterChecks) Value(any) any { return nil }

func TestProjectCancelsMidBatch(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 10; i++ {
		fmt.Fprintf(&b, "{\"type\":\"user_message\",\"content\":\"line %d\"}\n", i)
	}
	ctx := &cancelAfterChecks{cancelAt: 4}
	_, err := Project(ctx, []byte(b.String()))
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
}

func TestProjectSafeIntegerFields(t *testing.T) {
	linesInput := lines(
		`{"type":"user_message","content":"x","runtime":{"eventId":"e","eventSeq":9007199254740991}}`,
		`{"type":"user_message","content":"x","runtime":{"eventId":"e","eventSeq":9007199254740992}}`,
		`{"type":"user_message","content":"x","runtime":{"eventId":"e","eventSeq":1e400}}`,
		`{"type":"user_message","content":"x","runtime":{"eventId":"e","eventSeq":1e-400}}`,
		`{"type":"user_message","content":"x","importSource":{"format":"claude","record":9007199254740991}}`,
		`{"type":"user_message","content":"x","importSource":{"format":"claude","record":9007199254740992}}`,
		`{"type":"user_message","content":"x","attachments":[{"name":"a","mimeType":"b","path":"c","size":0}]}`,
		`{"type":"user_message","content":"x","attachments":[{"name":"a","mimeType":"b","path":"c","size":1e-400}]}`,
		`{"type":"user_message","content":"x","attachments":[{"name":"a","mimeType":"b","path":"c","size":-1e-400}]}`,
		`{"type":"user_message","content":"x","attachments":[{"name":"a","mimeType":"b","path":"c","size":9007199254740992}]}`,
		`{"type":"user_message","content":"x","attachments":[{"name":"a","mimeType":"b","path":"c","size":1e300}]}`,
	)
	result, err := Project(context.Background(), linesInput)
	if err != nil {
		t.Fatal(err)
	}
	wantLines := []int{1, 5, 7, 8, 9}
	if len(result.Rows) != len(wantLines) {
		t.Fatalf("rows = %+v", result.Rows)
	}
	for i, want := range wantLines {
		if result.Rows[i].Line != want {
			t.Fatalf("row %d line = %d, want %d", i, result.Rows[i].Line, want)
		}
	}
}

func TestProjectRejectsProtoKey(t *testing.T) {
	reject := []string{
		`{"type":"user_message","content":"x","__proto__":1}`,
		`{"type":"user_message","content":"x","\u005f_proto__":1}`,
		`{"type":"user_message","content":"x","usage":{"a":[{"b":{"__proto__":null}}]}}`,
		`{"type":"tool_result","tool":"t","result":{"__proto__":1}}`,
		`[{"__proto__":1}]`,
	}
	for _, line := range reject {
		_, err := Project(context.Background(), lines(line))
		var perr *protocol.Error
		if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedProtoKey {
			t.Fatalf("line %s: err = %v", line, err)
		}
	}
	accept := lines(
		`{"type":"user_message","content":"x","__proto":1,"_proto__":2,"__Proto__":3,"prototype":4}`,
		`{"type":"user_message","content":"x","metadata":{"value":"__proto__"}}`,
	)
	if _, err := Project(context.Background(), accept); err != nil {
		t.Fatalf("near misses: %v", err)
	}
}

func TestProjectContextStateAcceptance(t *testing.T) {
	valid := `"contextState":{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0}`
	input := lines(
		`{"type":"user_message","content":"user","contextState":null}`,
		`{"type":"assistant_message","content":"assistant","contextState":{}}`,
		`{"type":"user_message","contextState":null}`,
		`{"type":"assistant_message","content":"","contextState":null}`,
		`{"type":"user_message","content":"x","auditOnly":true,"metadata":{"queuedDelivery":"steer"},"contextState":null}`,
		`{"type":"user_message","content":"x","context\u0053tate":1}`,
		`{"type":"tool_result","type":"user_message","content":"x","contextState":1}`,
		`{"type":"user_message","content":"user",`+valid+`}`,
		`{"type":"assistant_message","content":"assistant",`+valid+`}`,
	)
	result, err := Project(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Rows) != 2 || result.Rows[0].Line != 8 || result.Rows[1].Line != 9 {
		t.Fatalf("rows = %+v", result.Rows)
	}
	accept := lines(
		`{"type":"tool_result","tool":"t","contextState":1}`,
		`{"contextState":1}`,
		`{"type":"user_message","content":"x","ContextState":1,"metadata":{"contextState":{}}}`,
		`{"type":"user_message","content":"x","contextState":1,"type":"tool_result","tool":"t"}`,
	)
	result, err = Project(context.Background(), accept)
	if err != nil {
		t.Fatalf("near misses: %v", err)
	}
	if len(result.Rows) != 1 || result.Rows[0].Line != 3 {
		t.Fatalf("rows = %+v", result.Rows)
	}
}

func TestProjectRejectsUnsupportedContextTimestamp(t *testing.T) {
	prefix := `{"type":"user_message","content":"x","contextState":`
	bad := `"2025-01-01T00:00:00Z"`
	reject := []string{
		prefix + `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"measuredAt":` + bad + `},"compactedMessages":0}}`,
		prefix + `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"lastCompactedAt":` + bad + `}}`,
		prefix + `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"usageAnchor":{"fixedFingerprint":"` + strings.Repeat("a", 64) + `","messageFingerprints":[],"inputTokens":1,"measuredAt":` + bad + `}}}`,
		prefix + `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"promptEpochCreatedAt":` + bad + `}}`,
		prefix + `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":` + bad + `}}}`,
		prefix + `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"2025-01-01T00:00:00.000Z","parentCreatedAt":` + bad + `}}}`,
		// Timestamp refusal applies regardless of the rest of the message.
		`{"type":"user_message","content":1,"contextState":{"lastCompactedAt":` + bad + `}}`,
		`{"type":"user_message","content":"x","auditOnly":true,"metadata":{"queuedDelivery":"steer"},"contextState":{"lastCompactedAt":` + bad + `}}`,
		// Duplicate keys take the last parsed value.
		`{"type":"user_message","content":"x","contextState":{"lastCompactedAt":"2025-01-01T00:00:00.000Z","lastCompactedAt":` + bad + `}}`,
	}
	for _, line := range reject {
		_, err := Project(context.Background(), lines(line))
		var perr *protocol.Error
		if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedTimestampFormat {
			t.Fatalf("line %s: err = %v", line, err)
		}
	}
	// Non-string timestamps are schema-invalid, not a batch refusal.
	nonString := lines(
		prefix+`{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"measuredAt":1},"compactedMessages":0}}`,
		prefix+`{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"lastCompactedAt":null}}`,
		prefix+`{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":null}}}`,
	)
	result, err := Project(context.Background(), nonString)
	if err != nil {
		t.Fatalf("non-string timestamps: %v", err)
	}
	if len(result.Rows) != 0 {
		t.Fatalf("rows = %+v", result.Rows)
	}
	// contextState on another event or with another type is not inspected.
	ignored := lines(
		`{"type":"tool_result","tool":"t","contextState":{"lastCompactedAt":`+bad+`}}`,
		`{"type":"user_message","content":"x","contextState":{"lastCompactedAt":`+bad+`},"type":"tool_result","tool":"t"}`,
		`{"type":"user_message","content":"x","ContextState":{"lastCompactedAt":`+bad+`}}`,
		// A duplicate key whose last value is strict is not a timestamp refusal.
		`{"type":"user_message","content":"x","contextState":{"lastCompactedAt":`+bad+`,"lastCompactedAt":"2025-01-01T00:00:00.000Z"}}`,
	)
	result, err = Project(context.Background(), ignored)
	if err != nil {
		t.Fatalf("ignored contextState: %v", err)
	}
	if len(result.Rows) != 1 || result.Rows[0].Line != 3 {
		t.Fatalf("rows = %+v", result.Rows)
	}
}

func TestProjectIgnoresIncompleteLastLine(t *testing.T) {
	input := []byte(`{"type":"user_message","content":"complete"}` + "\n" + `{"type":"user_message","content":"\ud800"}`)
	result, err := Project(context.Background(), input)
	if err != nil {
		t.Fatalf("incomplete last line must not be checked: %v", err)
	}
	if len(result.Rows) != 1 || result.Rows[0].Content != "complete" {
		t.Fatalf("rows = %+v", result.Rows)
	}
}

func TestProjectRefusalsScanOverwrittenDuplicateKeys(t *testing.T) {
	refused := []struct {
		name string
		line string
		code string
	}{
		{
			name: "lone surrogate overwritten value",
			line: `{"type":"user_message","content":"user","k":"\ud800","k":1}`,
			code: protocol.CodeUnsupportedLoneSurrogate,
		},
		{
			name: "depth overwritten value",
			line: `{"type":"user_message","content":"user","k":` + strings.Repeat("[", 9996) + strings.Repeat("]", 9996) + `,"k":1}`,
			code: protocol.CodeUnsupportedNestingDepth,
		},
		{
			name: "proto key overwritten value",
			line: `{"type":"user_message","content":"user","x":{"a":[{"__proto__":null}]},"x":1}`,
			code: protocol.CodeUnsupportedProtoKey,
		},
		{
			name: "proto key overwritten metadata",
			line: `{"type":"user_message","content":"user","metadata":{"__proto__":1},"metadata":{}}`,
			code: protocol.CodeUnsupportedProtoKey,
		},
		{
			name: "proto key overwritten value of other event",
			line: `{"type":"tool_result","tool":"t","result":{"__proto__":1},"result":null}`,
			code: protocol.CodeUnsupportedProtoKey,
		},
	}
	for _, test := range refused {
		t.Run(test.name, func(t *testing.T) {
			_, err := Project(context.Background(), lines(test.line))
			var perr *protocol.Error
			if !errors.As(err, &perr) || perr.Code != test.code {
				t.Fatalf("err = %v, want %s", err, test.code)
			}
		})
	}

	accepted := lines(
		`{"type":"user_message","content":"user","k":"__proto__","k":1}`,
		`{"type":"user_message","content":"user","__proto__x":1,"__proto__x":2}`,
		`{"type":"user_message","content":"user","contextState":1,"type":"tool_result","tool":"t"}`,
	)
	result, err := Project(context.Background(), accepted)
	if err != nil {
		t.Fatalf("accepted near misses: %v", err)
	}
	if len(result.Rows) != 2 || result.Rows[0].Line != 1 || result.Rows[1].Line != 2 {
		t.Fatalf("accepted near misses rows = %+v", result.Rows)
	}
}

func TestProjectCancelsWithinSingleLine(t *testing.T) {
	content := strings.Repeat("\u4e2d", 400000)
	input := []byte(`{"type":"user_message","content":"` + content + `"}` + "\n")

	ctx := &cancelAfterChecks{cancelAt: 50}
	if _, err := Project(ctx, input); !errors.Is(err, context.Canceled) {
		t.Fatalf("single-line cancel err = %v", err)
	}
	deadlineCtx := &cancelAfterChecks{cancelAt: 50, err: context.DeadlineExceeded}
	if _, err := Project(deadlineCtx, input); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("single-line deadline err = %v", err)
	}
}

func TestProjectRejectsOversizedBatch(t *testing.T) {
	exact := append(bytes.Repeat([]byte("x"), MaxBatchBytes-1), '\n')
	if _, err := Project(context.Background(), exact); err != nil {
		t.Fatalf("exact limit rejected: %v", err)
	}
	over := make([]byte, MaxBatchBytes+1)
	for i := range over {
		over[i] = '\n'
	}
	_, err := Project(context.Background(), over)
	var perr *protocol.Error
	if !errors.As(err, &perr) || perr.Code != protocol.CodeInvalidRequest {
		t.Fatalf("over limit err = %v, want invalid_request", err)
	}
}

func TestProjectRejectsUnsupportedNumberNotation(t *testing.T) {
	zeroes := func(n int) string {
		return strings.Repeat("0", n)
	}
	refused := []struct {
		name string
		line string
	}{
		{"exponent 1000", `{"type":"user_message","content":"x","k":1e1000}`},
		{"negative exponent 1000", `{"type":"user_message","content":"x","k":1E-1000}`},
		{"leading zero exponent 1000", `{"type":"user_message","content":"x","k":0e+0001000}`},
		{"mantissa 101 integer digits", `{"type":"user_message","content":"x","k":1` + zeroes(100) + `}`},
		{"mantissa 101 fraction digits", `{"type":"user_message","content":"x","k":1.` + zeroes(100) + `}`},
		{"mantissa 101 with leading zero", `{"type":"user_message","content":"x","k":0.` + zeroes(100) + `}`},
		{"root number", `1e1000`},
		{"array element", `[1e1000]`},
		{"other event", `{"type":"tool_result","tool":"t","result":1` + zeroes(100) + `}`},
		{"overwritten duplicate", `{"type":"user_message","content":"x","k":1e1000,"k":1}`},
	}
	for _, test := range refused {
		t.Run(test.name, func(t *testing.T) {
			_, err := Project(context.Background(), lines(test.line))
			var perr *protocol.Error
			if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedNumberNotation {
				t.Fatalf("err = %v, want %s", err, protocol.CodeUnsupportedNumberNotation)
			}
		})
	}

	accepted := lines(
		`{"type":"user_message","content":"x","k":1e999}`,
		`{"type":"user_message","content":"x","k":1E-999}`,
		`{"type":"user_message","content":"x","k":1e+0000999}`,
		`{"type":"user_message","content":"x","k":1e0000001}`,
		`{"type":"user_message","content":"x","k":1`+zeroes(99)+`}`,
		`{"type":"user_message","content":"x","k":1.`+zeroes(99)+`}`,
		`{"type":"user_message","content":"x","k":0.`+zeroes(99)+`}`,
		`{"type":"user_message","content":"x","k":"1e1000","k2":"1`+zeroes(100)+`"}`,
		`{"type":"user_message","content":"x","k":1e1000`+"\n", // damaged line is skipped, not refused
	)
	result, err := Project(context.Background(), accepted)
	if err != nil {
		t.Fatalf("accepted near limits: %v", err)
	}
	if len(result.Rows) != 8 {
		t.Fatalf("rows = %d, want 8", len(result.Rows))
	}

	// Ordering: proto before number notation, number notation before timestamps.
	for _, test := range []struct {
		line string
		code string
	}{
		{`{"type":"user_message","content":"x","__proto__":1,"k":1e1000}`, protocol.CodeUnsupportedProtoKey},
		{`{"type":"user_message","content":"x","contextState":null,"k":1e1000}`, protocol.CodeUnsupportedNumberNotation},
		{`{"type":"user_message","content":"x","contextState":{"lastCompactedAt":"2025-01-01T00:00:00Z"},"k":1e1000}`, protocol.CodeUnsupportedNumberNotation},
	} {
		_, err := Project(context.Background(), lines(test.line))
		var perr *protocol.Error
		if !errors.As(err, &perr) || perr.Code != test.code {
			t.Fatalf("line %s: err = %v, want %s", test.line, err, test.code)
		}
	}
}
