package sessionmessages

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessionfile"
)

type testStorage struct {
	root           string
	workspace      sessionfile.DirIdentity
	global         sessionfile.DirIdentity
	globalSessions sessionfile.DirIdentity
	sessions       sessionfile.DirIdentity
}

func dirIdentity(t *testing.T, path string) sessionfile.DirIdentity {
	t.Helper()
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := filebind.SnapshotFromInfo(info)
	if err != nil {
		t.Fatal(err)
	}
	return sessionfile.DirIdentity{Path: path, Dev: snapshot.Dev, Ino: snapshot.Ino}
}

func newTestStorage(t *testing.T) testStorage {
	t.Helper()
	base, err := os.MkdirTemp("", "sessionmessages-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	root, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	workspace := filepath.Join(root, "workspace")
	global := filepath.Join(root, "agent")
	globalSessions := filepath.Join(global, "sessions")
	sessions := filepath.Join(globalSessions, "project")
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

func (s testStorage) baseRequest(t *testing.T, name string, data []byte, offset, limit int64, fromEnd bool) Request {
	t.Helper()
	path := filepath.Join(s.sessions.Path, name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return Request{
		Request: sessionfile.Request{
			Path: path, Size: int64(len(data)),
			Workspace: s.workspace, Global: s.global,
			GlobalSessions: s.globalSessions, Sessions: s.sessions,
		},
		Offset: offset, Limit: limit, FromEnd: fromEnd,
	}
}

func (s testStorage) paramsRaw(t *testing.T, request Request, offset, limit int64, fromEnd bool) json.RawMessage {
	t.Helper()
	dir := func(id sessionfile.DirIdentity) map[string]any {
		return map[string]any{"path": id.Path, "dev": strconv.FormatUint(id.Dev, 10), "ino": strconv.FormatUint(id.Ino, 10)}
	}
	raw, err := json.Marshal(map[string]any{
		"path": request.Path, "size": request.Size,
		"directories": map[string]any{
			"workspace": dir(request.Workspace), "global": dir(request.Global),
			"globalSessions": dir(request.GlobalSessions), "sessions": dir(request.Sessions),
		},
		"offset": offset, "limit": limit, "fromEnd": fromEnd,
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func codeOf(err error) string {
	var perr *protocol.Error
	if errors.As(err, &perr) {
		return perr.Code
	}
	return ""
}

func linesData(lines ...string) []byte {
	if len(lines) == 0 {
		return nil
	}
	return []byte(strings.Join(lines, "\n") + "\n")
}

func readLines(t *testing.T, storage testStorage, lines []string, offset, limit int64, fromEnd bool) (Result, error) {
	t.Helper()
	request := storage.baseRequest(t, "s.jsonl", linesData(lines...), offset, limit, fromEnd)
	return ReadMessages(context.Background(), request)
}

func mustRead(t *testing.T, storage testStorage, lines []string, offset, limit int64, fromEnd bool) Result {
	t.Helper()
	result, err := readLines(t, storage, lines, offset, limit, fromEnd)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	return result
}

func expectCode(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("accepted, want %s", want)
	}
	if got := codeOf(err); got != want {
		t.Fatalf("code = %q, want %q (err=%v)", got, want, err)
	}
}

func messageSummary(result Result) string {
	var builder strings.Builder
	for _, message := range result.Messages {
		builder.WriteString(message.Kind)
		builder.WriteByte('[')
		for i, source := range message.Sources {
			if i > 0 {
				builder.WriteByte(',')
			}
			builder.WriteString(strconv.FormatInt(source.Line, 10))
		}
		builder.WriteByte(']')
		if len(message.Omitted) > 0 {
			builder.WriteString(" omit=")
			for i, index := range message.Omitted {
				if i > 0 {
					builder.WriteByte(',')
				}
				builder.WriteString(strconv.Itoa(index))
			}
		}
		builder.WriteByte(';')
	}
	return builder.String()
}

func TestParseParamsValidation(t *testing.T) {
	storage := newTestStorage(t)
	request := storage.baseRequest(t, "s.jsonl", linesData(`{"type":"user_message","content":"x"}`), 0, 200, false)
	valid := storage.paramsRaw(t, request, 0, 200, false)
	if _, err := ParseParams(valid); err != nil {
		t.Fatalf("valid params: %v", err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(valid, &fields); err != nil {
		t.Fatal(err)
	}
	mutate := func(key string, value any) json.RawMessage {
		copyFields := map[string]json.RawMessage{}
		for k, v := range fields {
			copyFields[k] = v
		}
		if value == nil {
			delete(copyFields, key)
		} else {
			raw, err := json.Marshal(value)
			if err != nil {
				t.Fatal(err)
			}
			copyFields[key] = raw
		}
		raw, err := json.Marshal(copyFields)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	cases := []struct {
		name string
		raw  json.RawMessage
		code string
	}{
		{"not object", json.RawMessage(`[]`), protocol.CodeInvalidRequest},
		{"missing offset", mutate("offset", nil), protocol.CodeInvalidRequest},
		{"negative offset", mutate("offset", -1), protocol.CodeInvalidRequest},
		{"float offset", mutate("offset", 1.5), protocol.CodeInvalidRequest},
		{"string offset", mutate("offset", "0"), protocol.CodeInvalidRequest},
		{"offset too large", mutate("offset", 9007199254740992), protocol.CodeInvalidRequest},
		{"missing limit", mutate("limit", nil), protocol.CodeInvalidRequest},
		{"limit zero", mutate("limit", 0), protocol.CodeInvalidRequest},
		{"limit 201", mutate("limit", 201), protocol.CodeInvalidRequest},
		{"limit float", mutate("limit", 1.5), protocol.CodeInvalidRequest},
		{"missing fromEnd", mutate("fromEnd", nil), protocol.CodeInvalidRequest},
		{"fromEnd null", mutate("fromEnd", nil), protocol.CodeInvalidRequest},
		{"fromEnd string", mutate("fromEnd", "true"), protocol.CodeInvalidRequest},
		{"fromEnd number", mutate("fromEnd", 1), protocol.CodeInvalidRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseParams(tc.raw)
			expectCode(t, err, tc.code)
		})
	}
	// Unknown fields are ignored.
	if _, err := ParseParams(mutate("unknown", []int{1})); err != nil {
		t.Fatalf("unknown field: %v", err)
	}
	// Param errors are decided before lone surrogate and path checks.
	raw := mutate("offset", -1)
	var fields2 map[string]json.RawMessage
	_ = json.Unmarshal(raw, &fields2)
	fields2["path"] = json.RawMessage(`"relative/\ud800.jsonl"`)
	raw, _ = json.Marshal(fields2)
	_, err := ParseParams(raw)
	expectCode(t, err, protocol.CodeInvalidRequest)
	// Lone surrogate and path relation.
	raw = mutate("offset", 0)
	_ = json.Unmarshal(raw, &fields2)
	fields2["path"] = json.RawMessage(`"` + storage.sessions.Path + `/\ud800.jsonl"`)
	raw, _ = json.Marshal(fields2)
	_, err = ParseParams(raw)
	expectCode(t, err, protocol.CodeUnsupportedLoneSurrogate)
	raw = mutate("offset", 0)
	_ = json.Unmarshal(raw, &fields2)
	fields2["path"] = json.RawMessage(`"relative.jsonl"`)
	raw, _ = json.Marshal(fields2)
	_, err = ParseParams(raw)
	expectCode(t, err, sessionfile.CodeUnsupportedPath)
}

func TestBasicKindsAndFileIdentity(t *testing.T) {
	storage := newTestStorage(t)
	lines := []string{
		`{"type":"user_message","content":"hi"}`,
		`{"type":"assistant_message","content":"a"}`,
		`{"type":"turn_interrupted","reason":"interrupted","content":"x"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"t"}]}}`,
		`{"type":"user_message","content":"again"}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c2"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c2","result":"ok"}`,
		`{"type":"agent_message","message":{"role":"toolResult","toolCallId":"c1","toolName":"t","content":[]}}`,
	}
	result := mustRead(t, storage, lines, 0, 200, false)
	if result.Total != 8 {
		t.Fatalf("total = %d, summary=%s", result.Total, messageSummary(result))
	}
	want := "user[1];assistant[2];interrupted[3];agent[4];user[5];toolCalls[6];toolResult[7];agent[8];"
	if got := messageSummary(result); got != want {
		t.Fatalf("summary = %s, want %s", got, want)
	}
	info, err := os.Lstat(filepath.Join(storage.sessions.Path, "s.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := filebind.SnapshotFromInfo(info)
	if err != nil {
		t.Fatal(err)
	}
	if result.File.Dev != strconv.FormatUint(snapshot.Dev, 10) || result.File.Ino != strconv.FormatUint(snapshot.Ino, 10) ||
		result.File.Size != strconv.FormatInt(snapshot.Size, 10) {
		t.Fatalf("file identity = %+v snapshot=%+v", result.File, snapshot)
	}
	// Source location includes CR before LF.
	crlf := []byte("{\"type\":\"user_message\",\"content\":\"x\"}\r\n")
	request := storage.baseRequest(t, "crlf.jsonl", crlf, 0, 200, false)
	crlfResult, err := ReadMessages(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if len(crlfResult.Messages) != 1 || crlfResult.Messages[0].Sources[0].Length != int64(len(crlf)-1) {
		t.Fatalf("crlf source = %+v", crlfResult.Messages)
	}
	// Empty file.
	empty := mustRead(t, storage, nil, 0, 200, false)
	if empty.Total != 0 || empty.Offset != 0 || len(empty.Messages) != 0 {
		t.Fatalf("empty = %+v", empty)
	}
	encoded, _ := json.Marshal(empty)
	if !strings.Contains(string(encoded), `"messages":[]`) {
		t.Fatalf("empty messages must be []: %s", encoded)
	}
}

func TestPaginationBoundaries(t *testing.T) {
	storage := newTestStorage(t)
	var lines []string
	for i := 0; i < 7; i++ {
		lines = append(lines, fmt.Sprintf(`{"type":"user_message","content":"m%d"}`, i))
	}
	result := mustRead(t, storage, lines, 2, 3, false)
	if result.Total != 7 || result.Offset != 2 || len(result.Messages) != 3 || result.Messages[0].Sources[0].Line != 3 {
		t.Fatalf("page = %+v", result)
	}
	result = mustRead(t, storage, lines, 100, 5, false)
	if result.Total != 7 || result.Offset != 100 || len(result.Messages) != 0 {
		t.Fatalf("beyond page = %+v", result)
	}
	result = mustRead(t, storage, lines, 999, 3, true)
	if result.Total != 7 || result.Offset != 4 || len(result.Messages) != 3 || result.Messages[0].Sources[0].Line != 5 {
		t.Fatalf("fromEnd = %+v", result)
	}
	result = mustRead(t, storage, lines, 0, 200, true)
	if result.Offset != 0 || len(result.Messages) != 7 {
		t.Fatalf("fromEnd all = %+v", result)
	}
	empty := mustRead(t, storage, nil, 5, 3, true)
	if empty.Total != 0 || empty.Offset != 0 || len(empty.Messages) != 0 {
		t.Fatalf("empty fromEnd = %+v", empty)
	}
}

func TestMessageTreeAndSelections(t *testing.T) {
	storage := newTestStorage(t)
	// No messageId keeps events; no nodes means all events are retained.
	lines := []string{
		`{"type":"user_message","content":"u"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]}}`,
	}
	result := mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];agent[2];" {
		t.Fatalf("no ids = %s", got)
	}
	// Version selection picks m2 over m3.
	lines = []string{
		`{"type":"user_message","content":"u","messageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]},"messageId":"m2","parentMessageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"b"}]},"messageId":"m3","parentMessageId":"m1"}`,
		`{"type":"message_version_selected","messageId":"m2","slotId":"m2"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];agent[2];" {
		t.Fatalf("selection = %s", got)
	}
	// Incompatible slots keep the full selected set; siblings narrow to the last choice.
	lines = []string{
		`{"type":"user_message","content":"u","messageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]},"messageId":"m2","parentMessageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"b"}]},"messageId":"m3","parentMessageId":"m1"}`,
		`{"type":"message_version_selected","messageId":"m2","slotId":"m2"}`,
		`{"type":"message_version_selected","messageId":"m3","slotId":"m3"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];agent[3];" {
		t.Fatalf("siblings = %s", got)
	}
	// Duplicate ids: byId uses the last node, narrowing is disabled.
	lines = []string{
		`{"type":"user_message","content":"u","messageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]},"messageId":"m2","parentMessageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"b"}]},"messageId":"m2","parentMessageId":"m1"}`,
		`{"type":"message_version_selected","messageId":"m2","slotId":"m2"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];agent[2];agent[3];" {
		t.Fatalf("duplicate = %s", got)
	}
	// Cycle terminates and keeps the cycle path.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]},"messageId":"a","parentMessageId":"b"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"b"}]},"messageId":"b","parentMessageId":"a"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];agent[2];" {
		t.Fatalf("cycle = %s", got)
	}
	// Missing parent and empty-string messageId.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]},"messageId":"m1","parentMessageId":"missing"}`,
		`{"type":"user_message","content":"dropped","messageId":""}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];" {
		t.Fatalf("missing parent = %s", got)
	}
	// Slot mismatch disables narrowing.
	lines = []string{
		`{"type":"user_message","content":"u","messageId":"m1","slotId":"s1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]},"messageId":"m2","parentMessageId":"m1"}`,
		`{"type":"message_version_selected","messageId":"m2","slotId":"other"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];agent[2];" {
		t.Fatalf("slot mismatch = %s", got)
	}
	// Empty slotId is used literally.
	lines = []string{
		`{"type":"user_message","content":"u","messageId":"m1","slotId":""}`,
		`{"type":"message_version_selected","messageId":"m1","slotId":""}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];" {
		t.Fatalf("empty slot = %s", got)
	}
}

func TestProjectionBranches(t *testing.T) {
	storage := newTestStorage(t)
	// Recovered result moves before the next boundary.
	lines := []string{
		`{"type":"user_message","content":"u1"}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c1"}`,
		`{"type":"user_message","content":"u2"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok","recovered":true}`,
	}
	result := mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];toolCalls[2];toolResult[4];user[3];" {
		t.Fatalf("recovered order = %s", got)
	}
	// Recovered result anchors before an assistant agent_message toolCall.
	lines = []string{
		`{"type":"user_message","content":"u"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"t","arguments":{}}]},"messageId":"m1"}`,
		`{"type":"user_message","content":"u2"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok","recovered":true}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];agent[2];toolResult[4];user[3];" {
		t.Fatalf("recovered agent anchor = %s", got)
	}
	// Discarded tool call omits its part and its skipped result.
	lines = []string{
		`{"type":"user_message","content":"u"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"t","arguments":{}},{"type":"text","text":"x"},{"type":"toolCall","id":"c2","name":"t","arguments":{}}]}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","executionStatus":"cancelled","result":{"status":"skipped"}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c2","result":"ok"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];agent[2] omit=0;toolResult[3];toolResult[4];" {
		t.Fatalf("discarded = %s", got)
	}
	// Assistant messages are skipped inside a canonical turn.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"canonical"}]}}`,
		`{"type":"assistant_message","content":"old"}`,
		`{"type":"user_message","content":"u"}`,
		`{"type":"assistant_message","content":"after"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];user[3];assistant[4];" {
		t.Fatalf("canonical turn = %s", got)
	}
	// reasoningBlocks need non-empty text and providerOptions.
	lines = []string{
		`{"type":"assistant_message","content":"","reasoningBlocks":[{"text":"r","providerOptions":{}}]}`,
		`{"type":"assistant_message","content":"","reasoningBlocks":[{"text":"r"}]}`,
		`{"type":"assistant_message","content":"","reasoningBlocks":[{"text":"","providerOptions":{}}]}`,
		`{"type":"assistant_message","content":""}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "assistant[1];" {
		t.Fatalf("reasoning = %s", got)
	}
	// Tail batch call survives canonical turn suppression.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"t","arguments":{}}]}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok"}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c2"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c2","result":"ok"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];toolResult[2];toolCalls[3];toolResult[4];" {
		t.Fatalf("tail batch = %s", got)
	}
	// importSource bypasses canonical turn suppression.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"a"}]}}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c1","importSource":{"format":"claude","record":1}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok","importSource":{"format":"claude","record":2}}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];toolCalls[2];toolResult[3];" {
		t.Fatalf("importSource = %s", got)
	}
	// Tool calls reappear when open calls remain, but reset once all are settled.
	lines = []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1"}`,
		`{"type":"message_version_selected","messageId":"m","slotId":"s"}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c2"}`,
		`{"type":"message_version_selected","messageId":"m","slotId":"s"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c2","result":"ok"}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c3"}`,
		`{"type":"message_version_selected","messageId":"m","slotId":"s"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c3","result":"ok"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "toolCalls[1];toolCalls[1,3];toolResult[5];toolResult[6];toolCalls[7];toolResult[9];" {
		t.Fatalf("reappear = %s", got)
	}
	// Synthetic canonical result uses the tool_result source line.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"read","arguments":{}}]}}`,
		`{"type":"tool_result","tool":"read","toolCallId":"c1","result":"ok"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];toolResult[2];" {
		t.Fatalf("synthetic = %s", got)
	}
	// Tool mismatch produces no synthetic result and the audited result is skipped.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"read","arguments":{}}]}}`,
		`{"type":"tool_result","tool":"other","toolCallId":"c1","result":"ok"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];" {
		t.Fatalf("tool mismatch = %s", got)
	}
	// Recovered result bypasses canonical turn suppression.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"read","arguments":{}}]}}`,
		`{"type":"tool_result","tool":"read","toolCallId":"c1","result":"ok","recovered":true}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];toolResult[2];" {
		t.Fatalf("recovered canonical = %s", got)
	}
	// Agent toolResult is always added even with empty content.
	lines = []string{
		`{"type":"agent_message","message":{"role":"toolResult","toolCallId":"c1","toolName":"t","content":[]}}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];" {
		t.Fatalf("empty toolResult = %s", got)
	}
}

func TestTreeDuplicateIdAndRuntimeFiltering(t *testing.T) {
	storage := newTestStorage(t)
	// byId uses the last duplicate node when walking parents.
	lines := []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"m1"}]},"messageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"dup1"}]},"messageId":"dup","parentMessageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"dup2"}]},"messageId":"dup"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"child"}]},"messageId":"child","parentMessageId":"dup"}`,
	}
	result := mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[2];agent[3];agent[4];" {
		t.Fatalf("duplicate parent lookup = %s", got)
	}
	// Events from inactive runtime runs are dropped; active runs are kept.
	lines = []string{
		`{"type":"user_message","content":"u","messageId":"m1","runtime":{"eventId":"e1","eventSeq":1,"runId":"r1"}}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c1","runtime":{"eventId":"e2","eventSeq":2,"runId":"r1"}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok","runtime":{"eventId":"e3","eventSeq":3,"runId":"r1"}}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c2","runtime":{"eventId":"e4","eventSeq":4,"runId":"r2"}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c2","result":"ok","runtime":{"eventId":"e5","eventSeq":5,"runId":"r2"}}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "user[1];toolCalls[2];toolResult[3];" {
		t.Fatalf("runtime runs = %s", got)
	}
	// A tail call only counts when its assistant frontier is retained.
	lines = []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"text","text":"m1"}]},"messageId":"m1"}`,
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"x","name":"t","arguments":{}}]},"messageId":"m2"}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c","result":"ok"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"x","result":"ok"}`,
		`{"type":"message_version_selected","messageId":"m1","slotId":"m1"}`,
	}
	result = mustRead(t, storage, lines, 0, 200, false)
	if got := messageSummary(result); got != "agent[1];" {
		t.Fatalf("dropped frontier = %s", got)
	}
}

func TestHistoryRejections(t *testing.T) {
	storage := newTestStorage(t)
	expect := func(name string, lines []string, code string) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			_, err := readLines(t, storage, lines, 0, 200, false)
			expectCode(t, err, code)
		})
	}
	expect("duplicate runtime id", []string{
		`{"type":"error","message":"","runtime":{"eventId":"e1","eventSeq":1}}`,
		`{"type":"error","message":"","runtime":{"eventId":"e1","eventSeq":2}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("runtime sequence gap", []string{
		`{"type":"error","message":"","runtime":{"eventId":"e1","eventSeq":5}}`,
		`{"type":"error","message":"","runtime":{"eventId":"e2","eventSeq":7}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("tool_call missing id", []string{`{"type":"tool_call","tool":"t"}`}, CodeUnsupportedInvalidHistory)
	expect("tool_result missing id", []string{`{"type":"tool_result","tool":"t","result":"ok"}`}, CodeUnsupportedInvalidHistory)
	expect("pairing execution without call", []string{
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"running","runtime":{"eventId":"e1","eventSeq":1}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("pairing tool mismatch", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1","runtime":{"eventId":"e1","eventSeq":1}}`,
		`{"type":"tool_result","tool":"other","toolCallId":"c1","result":"ok","runtime":{"eventId":"e2","eventSeq":2}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("pairing turn mismatch", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1","runtime":{"eventId":"e1","eventSeq":1,"runId":"r","turnId":"t1"}}`,
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"running","runtime":{"eventId":"e2","eventSeq":2,"runId":"r","turnId":"t2"}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("pairing operation mismatch", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1","runtime":{"eventId":"e1","eventSeq":1}}`,
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"running","runtime":{"eventId":"e2","eventSeq":2}}`,
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o2","state":"running","runtime":{"eventId":"e3","eventSeq":3}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("pairing duplicate runtime call", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1","runtime":{"eventId":"e1","eventSeq":1}}`,
		`{"type":"tool_call","tool":"t","toolCallId":"c1","runtime":{"eventId":"e2","eventSeq":2}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("pairing duplicate runtime result", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1","runtime":{"eventId":"e1","eventSeq":1}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok","runtime":{"eventId":"e2","eventSeq":2}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok","runtime":{"eventId":"e3","eventSeq":3}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("agent tool call empty id", []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"","name":"t","arguments":{}}]}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("execution empty id", []string{
		`{"type":"tool_execution","tool":"t","toolCallId":"","sequence":1,"operationId":"o1","state":"running"}`,
	}, CodeUnsupportedInvalidHistory)
	expect("change without call", []string{
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"side_effect_committed","change":{"operation":"create","path":"a","committed":true,"diff":"d"}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("change wrong state", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1"}`,
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"running","change":{"operation":"create","path":"a","committed":true,"diff":"d"}}`,
	}, CodeUnsupportedInvalidHistory)
	expect("second change", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1"}`,
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"side_effect_committed","change":{"operation":"create","path":"a","committed":true,"diff":"d"}}`,
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":2,"operationId":"o1","state":"side_effect_committed","change":{"operation":"create","path":"a","committed":true,"diff":"d"}}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok"}`,
	}, CodeUnsupportedInvalidHistory)
	expect("lifecycle operation mismatch", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","executionStatus":"cancelled","result":{"status":"skipped"}}`,
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"running"}`,
	}, CodeUnsupportedInvalidHistory)
	expect("open tool call", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1"}`,
	}, CodeUnsupportedOpenToolCall)
	expect("open agent tool call", []string{
		`{"type":"agent_message","message":{"role":"assistant","content":[{"type":"toolCall","id":"c1","name":"t","arguments":{}}]}}`,
	}, CodeUnsupportedOpenToolCall)
	expect("invalid history before open call", []string{
		`{"type":"tool_call","tool":"t","toolCallId":"c1"}`,
		`{"type":"error","message":"","runtime":{"eventId":"e1","eventSeq":1}}`,
		`{"type":"error","message":"","runtime":{"eventId":"e2","eventSeq":3}}`,
	}, CodeUnsupportedInvalidHistory)
	// No runtime anywhere skips pairing; tool_execution creates a ledger entry.
	result := mustRead(t, storage, []string{
		`{"type":"tool_execution","tool":"t","toolCallId":"c1","sequence":1,"operationId":"o1","state":"succeeded"}`,
		`{"type":"tool_result","tool":"t","toolCallId":"c1","result":"ok"}`,
	}, 0, 200, false)
	if result.Total != 1 || result.Messages[0].Kind != "toolResult" {
		t.Fatalf("no runtime pairing = %+v", result)
	}
}

func TestEventLimitAndNesting(t *testing.T) {
	storage := newTestStorage(t)
	// Nesting: root object is depth 1, each array adds one.
	depthLine := func(arrays int) string {
		return `{"type":"user_message","content":"x","deep":` + strings.Repeat("[", arrays) + strings.Repeat("]", arrays) + `}`
	}
	if _, err := readLines(t, storage, []string{depthLine(999)}, 0, 200, false); err != nil {
		t.Fatalf("depth 1000 rejected: %v", err)
	}
	_, err := readLines(t, storage, []string{depthLine(1000)}, 0, 200, false)
	expectCode(t, err, protocol.CodeUnsupportedNestingDepth)

	// 50000 events accepted, 50001 rejected as invalid history.
	lines := make([]string, MaxEvents)
	for i := range lines {
		lines[i] = `{"type":"error","message":""}`
	}
	result := mustRead(t, storage, lines, 0, 200, false)
	if result.Total != 0 {
		t.Fatalf("50000 events total = %d", result.Total)
	}
	tooMany := append(append([]string{}, lines...), `{"type":"error","message":""}`)
	_, err = readLines(t, storage, tooMany, 0, 200, false)
	expectCode(t, err, CodeUnsupportedInvalidHistory)
	// A later invalid line wins over invalid history.
	withBad := append(append([]string{}, tooMany...), `{"type":"user_message","content":1}`)
	_, err = readLines(t, storage, withBad, 0, 200, false)
	expectCode(t, err, protocol.CodeUnsupportedInvalidEvent)
	// File change during read wins over invalid history.
	request := storage.baseRequest(t, "change.jsonl", linesData(tooMany...), 0, 200, false)
	_, err = readMessagesWithHook(context.Background(), request, func(line int64) error {
		if line == 50000 {
			file, openErr := os.OpenFile(request.Path, os.O_WRONLY|os.O_APPEND, 0)
			if openErr != nil {
				return openErr
			}
			_, writeErr := file.Write([]byte("z"))
			closeErr := file.Close()
			if writeErr != nil {
				return writeErr
			}
			return closeErr
		}
		return nil
	})
	expectCode(t, err, sessionfile.CodeUnsupportedFileChange)
}

func TestLineAndFileRejections(t *testing.T) {
	storage := newTestStorage(t)
	check := func(name string, lines []string, code string) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			_, err := readLines(t, storage, lines, 0, 200, false)
			expectCode(t, err, code)
		})
	}
	check("invalid json", []string{`{`}, protocol.CodeUnsupportedInvalidEvent)
	check("invalid event", []string{`{"type":"user_message","content":1}`}, protocol.CodeUnsupportedInvalidEvent)
	check("lone surrogate", []string{`{"type":"user_message","content":"\ud800"}`}, protocol.CodeUnsupportedLoneSurrogate)
	check("proto key", []string{`{"type":"user_message","content":"x","__proto__":1}`}, protocol.CodeUnsupportedProtoKey)
	check("number notation", []string{`{"type":"error","message":"x","n":1e1000}`}, protocol.CodeUnsupportedNumberNotation)
	check("timestamp", []string{`{"type":"context_checkpoint","reason":"manual","summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"2024-01-01"}`}, protocol.CodeUnsupportedTimestampFormat)

	// Tail.
	request := storage.baseRequest(t, "tail.jsonl", []byte(`{"type":"error","message":"x"}`), 0, 200, false)
	_, err := ReadMessages(context.Background(), request)
	expectCode(t, err, protocol.CodeUnsupportedFileTail)
	// Line length.
	long := []byte(strings.Repeat("a", sessionfile.MaxEventLineBytes+1) + "\n")
	request = storage.baseRequest(t, "long.jsonl", long, 0, 200, false)
	_, err = ReadMessages(context.Background(), request)
	expectCode(t, err, sessionfile.CodeUnsupportedLineLength)
	// File size.
	request = storage.baseRequest(t, "size.jsonl", []byte("\n"), 0, 200, false)
	request.Size = sessionfile.MaxFileBytes + 1
	_, err = ReadMessages(context.Background(), request)
	expectCode(t, err, sessionfile.CodeUnsupportedFileSize)
	// File access: missing file.
	request = storage.baseRequest(t, "missing.jsonl", []byte("\n"), 0, 200, false)
	_ = os.Remove(request.Path)
	_, err = ReadMessages(context.Background(), request)
	expectCode(t, err, sessionfile.CodeUnsupportedFileAccess)
	// File binding: hard link.
	request = storage.baseRequest(t, "hard.jsonl", []byte("\n"), 0, 200, false)
	link := filepath.Join(storage.root, "target.jsonl")
	if err := os.Link(request.Path, link); err != nil {
		t.Fatal(err)
	}
	_, err = ReadMessages(context.Background(), request)
	expectCode(t, err, sessionfile.CodeUnsupportedFileBinding)
}

func TestChangeDuringRead(t *testing.T) {
	storage := newTestStorage(t)
	lines := []string{
		`{"type":"user_message","content":"a"}`,
		`{"type":"user_message","content":"b"}`,
	}
	actions := []struct {
		name   string
		code   string
		action func(t *testing.T, path string)
	}{
		{"append", sessionfile.CodeUnsupportedFileChange, func(t *testing.T, path string) {
			file, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := file.Write([]byte("z")); err != nil {
				t.Fatal(err)
			}
			_ = file.Close()
		}},
		{"truncate", sessionfile.CodeUnsupportedFileChange, func(t *testing.T, path string) {
			if err := os.Truncate(path, 0); err != nil {
				t.Fatal(err)
			}
		}},
		{"replace", sessionfile.CodeUnsupportedFileBinding, func(t *testing.T, path string) {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			temp, err := os.CreateTemp(filepath.Dir(path), ".replace-*")
			if err != nil {
				t.Fatal(err)
			}
			tempPath := temp.Name()
			if _, err := temp.Write(data); err != nil {
				t.Fatal(err)
			}
			_ = temp.Close()
			if err := os.Rename(tempPath, path); err != nil {
				t.Fatal(err)
			}
		}},
	}
	for _, tc := range actions {
		t.Run(tc.name, func(t *testing.T) {
			request := storage.baseRequest(t, tc.name+".jsonl", linesData(lines...), 0, 200, false)
			done := false
			_, err := readMessagesWithHook(context.Background(), request, func(line int64) error {
				if !done && line == 1 {
					done = true
					tc.action(t, request.Path)
				}
				return nil
			})
			expectCode(t, err, tc.code)
		})
	}
}

func TestPageSourceLimit(t *testing.T) {
	storage := newTestStorage(t)
	// Build 199 toolCalls messages whose source lists grow from 501 to 699.
	lines := make([]string, 0, 2000)
	for i := 0; i < 500; i++ {
		lines = append(lines, fmt.Sprintf(`{"type":"tool_call","tool":"t","toolCallId":"c%d"}`, i))
	}
	nextID := 500
	for round := 0; round < 199; round++ {
		lines = append(lines, fmt.Sprintf(`{"type":"tool_call","tool":"t","toolCallId":"c%d"}`, nextID))
		nextID++
		lines = append(lines, `{"type":"message_version_selected","messageId":"m","slotId":"s"}`)
	}
	for i := 0; i < nextID; i++ {
		lines = append(lines, fmt.Sprintf(`{"type":"tool_result","tool":"t","toolCallId":"c%d","result":"ok"}`, i))
	}
	_, err := readLines(t, storage, lines, 0, 200, false)
	expectCode(t, err, CodeUnsupportedPageSize)
	// The same input with a smaller page succeeds.
	result := mustRead(t, storage, lines, 0, 1, false)
	if result.Total == 0 || len(result.Messages) != 1 {
		t.Fatalf("small page = %+v", result)
	}
}
