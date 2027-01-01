package sessionsummary

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

type testStorage struct {
	root           string
	workspace      DirIdentity
	global         DirIdentity
	globalSessions DirIdentity
	sessions       DirIdentity
}

func dirIdentity(t *testing.T, path string) DirIdentity {
	t.Helper()
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := filebind.SnapshotFromInfo(info)
	if err != nil {
		t.Fatal(err)
	}
	return DirIdentity{Path: path, Dev: snapshot.Dev, Ino: snapshot.Ino}
}

func newTestStorage(t *testing.T) testStorage {
	t.Helper()
	base, err := os.MkdirTemp("", "sessionsummary-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	root, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	workspace := filepath.Join(root, "ws")
	global := filepath.Join(root, "global")
	globalSessions := filepath.Join(global, "sessions")
	sessions := filepath.Join(root, "sessions")
	for _, dir := range []string{workspace, global, globalSessions, sessions} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	return testStorage{
		root:           root,
		workspace:      dirIdentity(t, workspace),
		global:         dirIdentity(t, global),
		globalSessions: dirIdentity(t, globalSessions),
		sessions:       dirIdentity(t, sessions),
	}
}

func (s testStorage) writeFile(t *testing.T, name string, data []byte) Request {
	t.Helper()
	path := filepath.Join(s.sessions.Path, name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return Request{
		Path: path, Size: int64(len(data)),
		Workspace: s.workspace, Global: s.global,
		GlobalSessions: s.globalSessions, Sessions: s.sessions,
	}
}

func errorCode(err error) string {
	var perr *protocol.Error
	if errors.As(err, &perr) {
		return perr.Code
	}
	return ""
}

func TestEventFixtures(t *testing.T) {
	file, err := os.Open("testdata/events.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	count, validCount := 0, 0
	for scanner.Scan() {
		var entry []any
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			t.Fatal(err)
		}
		line, ok := entry[0].(string)
		if !ok || len(entry) < 2 {
			t.Fatal("bad event fixture")
		}
		expectValid, _ := entry[1].(bool)
		count++
		summary, err := summarizeBytes(context.Background(), []byte(line+"\n"))
		if expectValid {
			validCount++
			if err != nil {
				t.Fatalf("valid fixture rejected (%s): %v", errorCode(err), line[:min(len(line), 160)])
			}
			if summary.eventCount != 1 {
				t.Fatalf("valid fixture eventCount = %d, line=%s", summary.eventCount, line[:min(len(line), 160)])
			}
		} else if err == nil {
			t.Fatalf("invalid fixture accepted: %s", line[:min(len(line), 160)])
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if count < 200 || validCount < 100 {
		t.Fatalf("fixtures count=%d valid=%d", count, validCount)
	}
}

func TestSummaryFieldsAndLineRanges(t *testing.T) {
	storage := newTestStorage(t)
	lines := "" +
		"\n" +
		"{\"type\":\"user_message\",\"content\":\" hi \",\"time\":\"t1\"}\r\n" +
		"\n" +
		"{\"type\":\"assistant_message\",\"content\":\"<think>x</think>ans\"}\n" +
		"{\"type\":\"assistant_message\",\"content\":\"\"}\n" +
		"{\"type\":\"turn_status\",\"status\":\"completed\",\"stopReason\":\"stop\",\"steps\":1,\"time\":\"t2\"}\r\n"
	request := storage.writeFile(t, "s.jsonl", []byte(lines))
	summary, err := ReadSummary(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if !summary.HasUserMessage || summary.FirstUserMessage != " hi " {
		t.Fatalf("user = %v %q", summary.HasUserMessage, summary.FirstUserMessage)
	}
	if summary.LastAssistantMessage != "ans" {
		t.Fatalf("last assistant = %q", summary.LastAssistantMessage)
	}
	if summary.EventCount != 4 {
		t.Fatalf("eventCount = %d", summary.EventCount)
	}
	if summary.FirstTime == nil || *summary.FirstTime != "t1" || summary.LastTime == nil || *summary.LastTime != "t2" {
		t.Fatalf("times = %v %v", summary.FirstTime, summary.LastTime)
	}
	if summary.LastTurnStatus == nil {
		t.Fatal("missing lastTurnStatus")
	}
	expectedOffset := int64(len("\n") + len("{\"type\":\"user_message\",\"content\":\" hi \",\"time\":\"t1\"}\r\n") +
		len("\n") + len("{\"type\":\"assistant_message\",\"content\":\"<think>x</think>ans\"}\n") +
		len("{\"type\":\"assistant_message\",\"content\":\"\"}\n"))
	expectedLength := int64(len("{\"type\":\"turn_status\",\"status\":\"completed\",\"stopReason\":\"stop\",\"steps\":1,\"time\":\"t2\"}\r"))
	if summary.LastTurnStatus.Line != 6 || summary.LastTurnStatus.Offset != expectedOffset || summary.LastTurnStatus.Length != expectedLength {
		t.Fatalf("lastTurnStatus = %+v, want line 6 offset %d length %d", summary.LastTurnStatus, expectedOffset, expectedLength)
	}
	if summary.Size != strconvItoa(len(lines)) {
		t.Fatalf("size = %q", summary.Size)
	}
}

func TestEmptyFileAndNoTimes(t *testing.T) {
	storage := newTestStorage(t)
	request := storage.writeFile(t, "empty.jsonl", nil)
	summary, err := ReadSummary(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if summary.HasUserMessage || summary.FirstUserMessage != "" || summary.LastAssistantMessage != "" ||
		summary.EventCount != 0 || summary.FirstTime != nil || summary.LastTime != nil || summary.LastTurnStatus != nil || summary.Size != "0" {
		t.Fatalf("empty summary = %+v", summary)
	}

	request = storage.writeFile(t, "notime.jsonl", []byte("{\"type\":\"user_message\",\"content\":\"x\"}\n"))
	summary, err = ReadSummary(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if summary.FirstTime != nil || summary.LastTime != nil {
		t.Fatalf("times = %v %v", summary.FirstTime, summary.LastTime)
	}
	// Empty string time is still present and preserved.
	request = storage.writeFile(t, "emptytime.jsonl", []byte("{\"type\":\"user_message\",\"content\":\"x\",\"time\":\"\"}\n"))
	summary, err = ReadSummary(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if summary.FirstTime == nil || *summary.FirstTime != "" || summary.LastTime == nil || *summary.LastTime != "" {
		t.Fatalf("empty time = %v %v", summary.FirstTime, summary.LastTime)
	}
}

func TestQueuedReceiptsAndAssistantSelection(t *testing.T) {
	storage := newTestStorage(t)
	data := "" +
		"{\"type\":\"user_message\",\"content\":\"receipt1\",\"auditOnly\":true,\"metadata\":{\"queuedDelivery\":\"steer\"}}\n" +
		"{\"type\":\"user_message\",\"content\":\"receipt2\",\"auditOnly\":true,\"metadata\":{\"queuedDelivery\":\"queue\"}}\n" +
		"{\"type\":\"assistant_message\",\"content\":\"<think>hidden</think>\"}\n" +
		"{\"type\":\"user_message\",\"content\":\"real\",\"auditOnly\":false,\"metadata\":{\"queuedDelivery\":\"queue\"}}\n" +
		"{\"type\":\"assistant_message\",\"content\":\"first\"}\n" +
		"{\"type\":\"assistant_message\",\"content\":\"\"}\n"
	request := storage.writeFile(t, "s.jsonl", []byte(data))
	summary, err := ReadSummary(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if !summary.HasUserMessage || summary.FirstUserMessage != "real" {
		t.Fatalf("first user = %q", summary.FirstUserMessage)
	}
	if summary.LastAssistantMessage != "first" {
		t.Fatalf("last assistant = %q", summary.LastAssistantMessage)
	}
	if summary.EventCount != 6 {
		t.Fatalf("eventCount = %d", summary.EventCount)
	}

	// auditOnly with a non-queued metadata value still qualifies.
	data = "{\"type\":\"user_message\",\"content\":\"kept\",\"auditOnly\":true,\"metadata\":{\"queuedDelivery\":\"other\"}}\n"
	request = storage.writeFile(t, "s2.jsonl", []byte(data))
	summary, err = ReadSummary(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if !summary.HasUserMessage || summary.FirstUserMessage != "kept" {
		t.Fatalf("auditOnly other = %+v", summary)
	}
}

func TestRejectionOrderWithinLine(t *testing.T) {
	storage := newTestStorage(t)
	deep := strings.Repeat("[", 10000) + strings.Repeat("]", 10000)
	badTime := `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"lastCompactedAt":"2024-01-01"}`
	cases := []struct {
		name string
		line string
		code string
	}{
		{"surrogate first", `{"type":"user_message","content":"\ud800","__proto__":1,"n":1e1000,"contextState":` + badTime + `,"deep":` + deep + `}`, CodeUnsupportedLoneSurrogate},
		{"depth next", `{"type":"user_message","content":"x","__proto__":1,"n":1e1000,"contextState":` + badTime + `,"deep":` + deep + `}`, CodeUnsupportedNestingDepth},
		{"proto next", `{"type":"user_message","content":"x","__proto__":1,"n":1e1000,"contextState":` + badTime + `}`, CodeUnsupportedProtoKey},
		{"number next", `{"type":"user_message","content":"x","n":1e1000,"contextState":` + badTime + `}`, CodeUnsupportedNumberNotation},
		{"timestamp next", `{"type":"user_message","content":"x","contextState":` + badTime + `}`, CodeUnsupportedTimestampFormat},
		{"invalid event last", `{"type":"user_message","content":1}`, CodeUnsupportedInvalidEvent},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			request := storage.writeFile(t, "order.jsonl", []byte(tc.line+"\n"))
			_, err := ReadSummary(context.Background(), request)
			if got := errorCode(err); got != tc.code {
				t.Fatalf("code = %q, want %q (err=%v)", got, tc.code, err)
			}
		})
	}
}

func TestInvalidInputsAndCodes(t *testing.T) {
	storage := newTestStorage(t)
	check := func(name string, data []byte, want string) {
		t.Helper()
		request := storage.writeFile(t, name+".jsonl", data)
		_, err := ReadSummary(context.Background(), request)
		if got := errorCode(err); got != want {
			t.Fatalf("%s: code = %q, want %q (err=%v)", name, got, want, err)
		}
	}
	check("tail", []byte(`{"type":"user_message","content":"x"}`), CodeUnsupportedFileTail)
	check("bom", []byte("\ufeff{\"type\":\"user_message\",\"content\":\"x\"}\n"), CodeUnsupportedInvalidEvent)
	check("spaces", []byte("   \n"), CodeUnsupportedInvalidEvent)
	check("cr-only", []byte("\r\n"), CodeUnsupportedInvalidEvent)
	check("bad-json", []byte("{\n"), CodeUnsupportedInvalidEvent)
	check("invalid-utf8", []byte("{\"type\":\"user_message\",\"content\":\"\xff\"}\n"), CodeUnsupportedInvalidEvent)
	check("steps-unsafe", []byte(`{"type":"turn_status","status":"completed","stopReason":"stop","steps":9007199254740992}`+"\n"), CodeUnsupportedInvalidEvent)
	check("checkpoint-time", []byte(`{"type":"context_checkpoint","reason":"manual","summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"2024-01-01"}`+"\n"), CodeUnsupportedTimestampFormat)
	check("runtime", []byte(`{"type":"tool_call","tool":"x","runtime":{"eventId":"","eventSeq":1}}`+"\n"), CodeUnsupportedInvalidEvent)
	check("import", []byte(`{"type":"tool_call","tool":"x","importSource":{"format":"claude","record":0}}`+"\n"), CodeUnsupportedInvalidEvent)

	// Line length is checked before JSON analysis.
	long := strings.Repeat("a", MaxEventLineBytes+1)
	check("long-line", []byte(long+"\n"), CodeUnsupportedLineLength)

	// Request-level size refusal before tail/line parsing.
	request := storage.writeFile(t, "size.jsonl", []byte("\n"))
	request.Size = MaxFileBytes + 1
	if _, err := ReadSummary(context.Background(), request); errorCode(err) != CodeUnsupportedFileSize {
		t.Fatalf("size code = %q", errorCode(err))
	}
	// Actual file size over the limit.
	bigPath := filepath.Join(storage.sessions.Path, "big.jsonl")
	file, err := os.Create(bigPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(MaxFileBytes + 1); err != nil {
		t.Fatal(err)
	}
	_ = file.Close()
	request = Request{Path: bigPath, Size: 0, Workspace: storage.workspace, Global: storage.global, GlobalSessions: storage.globalSessions, Sessions: storage.sessions}
	if _, err := ReadSummary(context.Background(), request); errorCode(err) != CodeUnsupportedFileSize {
		t.Fatalf("actual size code = %q", errorCode(err))
	}
}

func TestFileBindingAndChange(t *testing.T) {
	storage := newTestStorage(t)
	content := []byte("{\"type\":\"user_message\",\"content\":\"x\"}\n")
	request := storage.writeFile(t, "bound.jsonl", content)

	// Symlink is refused at open (O_NOFOLLOW).
	target := filepath.Join(storage.sessions.Path, "target.jsonl")
	if err := os.WriteFile(target, content, 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(storage.sessions.Path, "link.jsonl")
	if err := os.Symlink("target.jsonl", link); err != nil {
		t.Fatal(err)
	}
	linkRequest := request
	linkRequest.Path = link
	if _, err := ReadSummary(context.Background(), linkRequest); errorCode(err) != CodeUnsupportedFileAccess {
		t.Fatalf("symlink code = %q", errorCode(err))
	}

	// Hard link has nlink 2 and is refused at binding.
	hard := filepath.Join(storage.sessions.Path, "hard.jsonl")
	if err := os.Link(request.Path, hard); err != nil {
		t.Fatal(err)
	}
	hardRequest := request
	hardRequest.Path = hard
	if _, err := ReadSummary(context.Background(), hardRequest); errorCode(err) != CodeUnsupportedFileBinding {
		t.Fatalf("hard link code = %q", errorCode(err))
	}

	if err := os.Remove(hard); err != nil {
		t.Fatal(err)
	}
	// Directory identity mismatch.
	bad := request
	bad.Sessions.Ino++
	if _, err := ReadSummary(context.Background(), bad); errorCode(err) != CodeUnsupportedFileBinding {
		t.Fatalf("dir identity code = %q", errorCode(err))
	}
	// Non-canonical path.
	bad = request
	bad.Path = storage.sessions.Path + "/./bound.jsonl"
	if _, err := ReadSummary(context.Background(), bad); errorCode(err) != CodeUnsupportedPath {
		t.Fatalf("path code = %q", errorCode(err))
	}
	// Request size larger or smaller than the stable file is a change refusal.
	bad = request
	bad.Size = int64(len(content)) + 1
	if _, err := ReadSummary(context.Background(), bad); errorCode(err) != CodeUnsupportedFileChange {
		t.Fatalf("large request size code = %q", errorCode(err))
	}
	twoLines := []byte("{\"type\":\"user_message\",\"content\":\"x\"}\n{\"type\":\"error\",\"message\":\"m\"}\n")
	request = storage.writeFile(t, "two.jsonl", twoLines)
	bad = request
	bad.Size = int64(len(twoLines) - len("{\"type\":\"error\",\"message\":\"m\"}\n"))
	if _, err := ReadSummary(context.Background(), bad); errorCode(err) != CodeUnsupportedFileChange {
		t.Fatalf("small request size code = %q", errorCode(err))
	}
}

func TestParseParamsAndCancellation(t *testing.T) {
	storage := newTestStorage(t)
	dirJSON := func(id DirIdentity) string {
		return `{"path":` + quoteJSON(id.Path) + `,"dev":"` + strconvUint(id.Dev) + `","ino":"` + strconvUint(id.Ino) + `"}`
	}
	baseParams := `{"path":` + quoteJSON(filepath.Join(storage.sessions.Path, "a.jsonl")) +
		`,"size":0,"workspace":` + dirJSON(storage.workspace) +
		`,"global":` + dirJSON(storage.global) +
		`,"globalSessions":` + dirJSON(storage.globalSessions) +
		`,"sessions":` + dirJSON(storage.sessions) + `}`
	if _, err := ParseParams(json.RawMessage(baseParams)); err != nil {
		t.Fatalf("base params: %v", err)
	}
	// Numeric dev/ino and unknown fields are accepted.
	alt := strings.ReplaceAll(baseParams, `"dev":`, `"device":`)
	alt = strings.ReplaceAll(alt, `"ino":`, `"inode":`)
	if _, err := ParseParams(json.RawMessage(alt)); err != nil {
		t.Fatalf("alt params: %v", err)
	}
	for name, raw := range map[string]string{
		"not-object":     `[]`,
		"missing-path":   `{"size":0}`,
		"missing-size":   `{"path":"/a","workspace":` + dirJSON(storage.workspace) + `,"global":` + dirJSON(storage.global) + `,"globalSessions":` + dirJSON(storage.globalSessions) + `,"sessions":` + dirJSON(storage.sessions) + `}`,
		"float-size":     strings.Replace(baseParams, `"size":0`, `"size":1.5`, 1),
		"string-size":    strings.Replace(baseParams, `"size":0`, `"size":"0"`, 1),
		"relative-path":  strings.Replace(baseParams, quoteJSON(filepath.Join(storage.sessions.Path, "a.jsonl")), `"a.jsonl"`, 1),
		"missing-dir":    strings.Replace(baseParams, `,"sessions":`+dirJSON(storage.sessions), ``, 1),
		"lone-surrogate": strings.Replace(baseParams, quoteJSON(filepath.Join(storage.sessions.Path, "a.jsonl")), `"/tmp/\ud800.jsonl"`, 1),
	} {
		_, err := ParseParams(json.RawMessage(raw))
		if err == nil {
			t.Fatalf("%s: expected error", name)
		}
		if name == "lone-surrogate" {
			if code := errorCode(err); code != CodeUnsupportedLoneSurrogate {
				t.Fatalf("%s: code=%q", name, code)
			}
		} else if code := errorCode(err); code != protocol.CodeInvalidRequest && code != CodeUnsupportedPath {
			t.Fatalf("%s: code=%q err=%v", name, code, err)
		}
	}
	request := storage.writeFile(t, "cancel.jsonl", nil)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := ReadSummary(ctx, request); errorCode(err) != protocol.CodeCancelled {
		t.Fatalf("cancelled code = %q", errorCode(err))
	}
	ctx, cancel = context.WithTimeout(context.Background(), -1)
	defer cancel()
	if _, err := ReadSummary(ctx, request); errorCode(err) != protocol.CodeDeadlineExceeded {
		t.Fatalf("deadline code = %q", errorCode(err))
	}
}

func quoteJSON(value string) string {
	raw, _ := json.Marshal(value)
	return string(raw)
}

func strconvItoa(value int) string    { return strconv.FormatInt(int64(value), 10) }
func strconvUint(value uint64) string { return strconv.FormatUint(value, 10) }
