package searchproject

import (
	"context"
	"fmt"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
	"strings"
	"testing"
)

func BenchmarkProject(b *testing.B) {
	var batch strings.Builder
	line := 0
	for batch.Len() < 4*1024*1024 {
		role := "user_message"
		if line%2 == 1 {
			role = "assistant_message"
		}
		fmt.Fprintf(&batch, `{"type":%q,"messageId":"m-%d","time":"2025-01-01T00:00:00.000Z","runtime":{"eventId":"e-%d","eventSeq":%d},"content":"第 %d 条消息：Hello World, session search index projection 中文分词测试 and more ASCII tokens %d."}`+"\n",
			role, line, line, line+1, line, line)
		line++
	}
	input := []byte(batch.String())
	b.SetBytes(int64(len(input)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		result, err := Project(context.Background(), input)
		if err != nil {
			b.Fatal(err)
		}
		if len(result.Rows) != line {
			b.Fatalf("rows = %d, want %d", len(result.Rows), line)
		}
	}
}

func BenchmarkParseStrictTimestamp(b *testing.B) {
	values := []string{
		"2024-02-29T23:59:59.999Z",
		"0000-01-01T00:00:00.000Z",
		"9999-12-31T23:59:59.999Z",
		"2026-10-22T00:00:00.000Z",
	}
	var sink int64
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ms, ok := sessioncore.ParseStrictTimestamp(values[i%len(values)])
		if !ok {
			b.Fatal("rejected valid timestamp")
		}
		sink += ms
	}
	if sink == 0 {
		b.Fatal("unexpected zero")
	}
}

func contextStateBenchBatch(withContextState bool) ([]byte, int) {
	var batch strings.Builder
	line := 0
	const lineCount = 300
	contextState := `,"contextState":{"budget":{"maxTokens":100000,"usedTokens":12000,"omitted":[],"autoCompacted":false,"source":"provider","measuredAt":"2024-02-29T23:59:59.999Z","cacheHitRate":0.5},"compactedMessages":12,"summary":"summary","lastCompactedAt":"2024-02-29T23:59:59.999Z","usageAnchor":{"fixedFingerprint":"` + strings.Repeat("a", 64) + `","messageFingerprints":[],"inputTokens":12000,"measuredAt":"2024-02-29T23:59:59.999Z"},"checkpoint":{"summary":"checkpoint","firstKeptMessageIndex":0,"tokensBefore":12000,"compactedMessages":12,"createdAt":"2024-02-29T23:59:59.999Z"},"promptEpoch":3,"promptEpochReason":"compaction","promptEpochCreatedAt":"2024-02-29T23:59:59.999Z"}`
	for line < lineCount {
		role := "user_message"
		if line%2 == 1 {
			role = "assistant_message"
		}
		state := ""
		if withContextState {
			state = contextState
		}
		fmt.Fprintf(&batch, `{"type":%q,"messageId":"m-%d","time":"2025-01-01T00:00:00.000Z","runtime":{"eventId":"e-%d","eventSeq":%d}%s,"content":"第 %d 条消息：Hello World, session search index projection 中文分词测试 and more ASCII tokens %d."}`+"\n",
			role, line, line, line+1, state, line, line)
		line++
	}
	return []byte(batch.String()), lineCount
}

func benchmarkProjectContextState(b *testing.B, withContextState bool) {
	input, lineCount := contextStateBenchBatch(withContextState)
	b.SetBytes(int64(len(input)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		result, err := Project(context.Background(), input)
		if err != nil {
			b.Fatal(err)
		}
		if len(result.Rows) != lineCount {
			b.Fatalf("rows = %d, want %d", len(result.Rows), lineCount)
		}
	}
}

func BenchmarkProjectWithoutContextState(b *testing.B) {
	benchmarkProjectContextState(b, false)
}

func BenchmarkProjectWithContextState(b *testing.B) {
	benchmarkProjectContextState(b, true)
}
