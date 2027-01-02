//go:build (linux || darwin) && !race

package server_test

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/server"
)

// sessionMessagesParams writes data as a session file in a fresh storage and
// returns the request for its first page.
func sessionMessagesParams(t *testing.T, data []byte) map[string]any {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	paths := map[string]string{"workspace": filepath.Join(base, "workspace"), "global": filepath.Join(base, "agent")}
	paths["globalSessions"] = filepath.Join(paths["global"], "sessions")
	paths["sessions"] = filepath.Join(paths["globalSessions"], "project")
	directories := map[string]any{}
	for _, name := range []string{"workspace", "global", "globalSessions", "sessions"} {
		if err := os.Mkdir(paths[name], 0o700); err != nil {
			t.Fatal(err)
		}
		info, err := os.Lstat(paths[name])
		if err != nil {
			t.Fatal(err)
		}
		snapshot, err := filebind.SnapshotFromInfo(info)
		if err != nil {
			t.Fatal(err)
		}
		directories[name] = map[string]any{"path": paths[name], "dev": strconv.FormatUint(snapshot.Dev, 10), "ino": strconv.FormatUint(snapshot.Ino, 10)}
	}
	file := filepath.Join(paths["sessions"], "s.jsonl")
	if err := os.WriteFile(file, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return map[string]any{"path": file, "size": len(data), "directories": directories, "offset": 0, "limit": 200, "fromEnd": false}
}

// omitted 是唯一能让结果变大的字段：同一个已丢弃的编号可以在一行里重复约 31 万次，每个序号约占 7 字节。
// 文件上限 128 MiB，光靠它到不了一帧；页内重复的来源行几乎不占文件，两者相加才超过。因此这个测试只能用接近上限的文件，
// 峰值内存约 2.4 GB；竞态检测会再放大几倍，所以不在 race 构建里跑，那里由 TestOversizedResponseReturnsFrameTooLargeAndServerContinues 覆盖同一段代码。
func TestSessionMessagesOversizedResultReturnsFrameTooLarge(t *testing.T) {
	const (
		head     = `{"type":"agent_message","message":{"role":"assistant","content":[`
		part     = `{"type":"toolCall","id":"x","name":"","arguments":{}}`
		tail     = `]}}`
		maxLine  = 16*1024*1024 - 1
		maxFile  = 128 * 1024 * 1024
		repeated = 190
	)
	var small bytes.Buffer
	ids := 0
	call := func() {
		fmt.Fprintf(&small, `{"type":"tool_call","tool":"","toolCallId":"%d"}`+"\n", ids)
		ids++
	}
	for ids < 167 {
		call()
	}
	for i := 0; i < repeated; i++ {
		call()
		small.WriteString(`{"type":"error","message":""}` + "\n")
	}
	var results bytes.Buffer
	for i := 0; i < ids; i++ {
		fmt.Fprintf(&results, `{"type":"tool_result","tool":"","toolCallId":"%d"}`+"\n", i)
	}
	results.WriteString(`{"type":"tool_result","tool":"","toolCallId":"x","executionStatus":"cancelled","result":{"status":"skipped"}}` + "\n")

	data := make([]byte, 0, maxFile)
	for line := 0; line < 8; line++ {
		room := min(maxLine, maxFile-small.Len()-results.Len()-len(data)-1)
		// One kept text part, otherwise the message has no content and is left out.
		text := `,{"type":"text","text":""}`
		count := (room - len(head) - len(tail) - len(text) + 1) / (len(part) + 1)
		data = append(data, head...)
		data = append(data, strings.Repeat(part+",", count-1)+part...)
		data = append(data, text+tail+"\n"...)
	}
	data = append(data, small.Bytes()...)
	data = append(data, results.Bytes()...)

	c := newTestClient(t, server.Options{})
	c.hello("h1")
	params := sessionMessagesParams(t, data)
	c.send(map[string]any{"id": "large", "method": "session.messages", "params": params})
	requireError(t, c.read(5*time.Minute), "large", "frame_too_large")

	// The refusal belongs to this page only: without the repeated calls it fits.
	params["limit"] = 1
	c.send(map[string]any{"id": "one", "method": "session.messages", "params": params})
	page := decodeResult[struct {
		Total    int `json:"total"`
		Messages []struct {
			Omitted []int `json:"omitted"`
		} `json:"messages"`
	}](t, c.read(5*time.Minute))
	t.Logf("file=%d total=%d omitted=%d", len(data), page.Total, len(page.Messages[0].Omitted))
}
