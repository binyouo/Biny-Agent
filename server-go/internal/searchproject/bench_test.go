package searchproject

import (
	"context"
	"fmt"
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
