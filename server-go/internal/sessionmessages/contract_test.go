package sessionmessages

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessionfile"
)

type contentPart struct {
	Text   *string      `json:"text"`
	Base64 *string      `json:"base64"`
	Repeat *contentPart `json:"repeat"`
	Count  int64        `json:"count"`
}

type messagesFixture struct {
	Name string `json:"name"`
	File *struct {
		Kind string  `json:"kind"`
		Mode *uint32 `json:"mode"`
	} `json:"file"`
	Content []contentPart   `json:"content"`
	Lines   []string        `json:"lines"`
	Params  json.RawMessage `json:"params"`
	Change  *struct {
		AfterLine int64  `json:"afterLine"`
		Action    string `json:"action"`
	} `json:"change"`
	Requires []string        `json:"requires"`
	Expected json.RawMessage `json:"expected"`
	GoError  string          `json:"goError"`
}

func messagesFixtureDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, "tests", "fixtures", "go-contract", "session-messages")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("session-messages fixture directory not found walking up from %s", filepath.Dir(file))
		}
		dir = parent
	}
}

func contentPartSize(part contentPart) int64 {
	if part.Repeat != nil {
		return contentPartSize(*part.Repeat) * part.Count
	}
	if part.Text != nil {
		return int64(len(*part.Text))
	}
	if part.Base64 != nil {
		decoded, err := base64.StdEncoding.DecodeString(*part.Base64)
		if err != nil {
			panic(err)
		}
		return int64(len(decoded))
	}
	return 0
}

func appendContent(out []byte, parts []contentPart) []byte {
	for _, part := range parts {
		if part.Repeat != nil {
			block := appendContent(nil, []contentPart{*part.Repeat})
			for i := int64(0); i < part.Count; i++ {
				out = append(out, block...)
			}
			continue
		}
		if part.Text != nil {
			out = append(out, *part.Text...)
			continue
		}
		if part.Base64 != nil {
			decoded, err := base64.StdEncoding.DecodeString(*part.Base64)
			if err != nil {
				panic(err)
			}
			out = append(out, decoded...)
		}
	}
	return out
}

func buildContent(parts []contentPart) []byte {
	var size int64
	for _, part := range parts {
		size += contentPartSize(part)
	}
	out := make([]byte, 0, size)
	return appendContent(out, parts)
}

func fixtureBytes(fixture messagesFixture) []byte {
	if fixture.Lines != nil {
		var builder strings.Builder
		for _, line := range fixture.Lines {
			builder.WriteString(line)
			builder.WriteByte('\n')
		}
		return []byte(builder.String())
	}
	return buildContent(fixture.Content)
}

func rawJSONStringContent(value string) []byte {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return raw[1 : len(raw)-1]
}

func replaceRawPlaceholders(raw json.RawMessage, base, file, sessions string) json.RawMessage {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) < 2 || trimmed[0] != '"' || trimmed[len(trimmed)-1] != '"' {
		return trimmed
	}
	content := append([]byte(nil), trimmed[1:len(trimmed)-1]...)
	replacements := []struct {
		placeholder string
		value       string
	}{
		{"{base}", base},
		{"{file}", file},
		{"{sessions}", sessions},
	}
	for _, replacement := range replacements {
		content = bytes.ReplaceAll(content, []byte(replacement.placeholder), rawJSONStringContent(replacement.value))
	}
	out := make([]byte, 0, len(content)+2)
	out = append(out, '"')
	out = append(out, content...)
	out = append(out, '"')
	return out
}

func applyRawPatch(object map[string]json.RawMessage, segments []string, value json.RawMessage) error {
	if len(segments) == 1 {
		object[segments[0]] = value
		return nil
	}
	child := map[string]json.RawMessage{}
	if existing, ok := object[segments[0]]; ok {
		trimmed := bytes.TrimSpace(existing)
		if len(trimmed) == 0 || trimmed[0] != '{' {
			return fmt.Errorf("cannot patch through non-object %q", segments[0])
		}
		if err := json.Unmarshal(trimmed, &child); err != nil {
			return err
		}
	}
	if err := applyRawPatch(child, segments[1:], value); err != nil {
		return err
	}
	encoded, err := json.Marshal(child)
	if err != nil {
		return err
	}
	object[segments[0]] = encoded
	return nil
}

type messagesFixtureStorage struct {
	base           string
	workspace      string
	global         string
	globalSessions string
	sessions       string
	filePath       string
	targetPath     string
	directories    map[string]sessionfile.DirIdentity
}

func setupMessagesFixtureStorage(t *testing.T) messagesFixtureStorage {
	t.Helper()
	base, err := os.MkdirTemp("", "session-messages-fixture-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	base, err = filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	workspace := filepath.Join(base, "workspace")
	global := filepath.Join(base, "agent")
	globalSessions := filepath.Join(global, "sessions")
	sessions := filepath.Join(globalSessions, "project")
	for _, dir := range []string{workspace, global, globalSessions, sessions} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	identity := func(path string) sessionfile.DirIdentity {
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
	directories := map[string]sessionfile.DirIdentity{
		"workspace": identity(workspace), "global": identity(global),
		"globalSessions": identity(globalSessions), "sessions": identity(sessions),
	}
	return messagesFixtureStorage{
		base: base, workspace: workspace, global: global,
		globalSessions: globalSessions, sessions: sessions,
		filePath:    filepath.Join(sessions, "s.jsonl"),
		targetPath:  filepath.Join(base, "target.jsonl"),
		directories: directories,
	}
}

func (s messagesFixtureStorage) defaultParamsRaw(size int64) json.RawMessage {
	dirs := map[string]any{}
	for name, id := range s.directories {
		dirs[name] = map[string]any{
			"path": id.Path,
			"dev":  strconv.FormatUint(id.Dev, 10),
			"ino":  strconv.FormatUint(id.Ino, 10),
		}
	}
	params := map[string]any{
		"path":        s.filePath,
		"size":        size,
		"directories": dirs,
		"offset":      0,
		"limit":       200,
		"fromEnd":     false,
	}
	raw, err := json.Marshal(params)
	if err != nil {
		panic(err)
	}
	return raw
}

func (s messagesFixtureStorage) paramsRaw(t *testing.T, fixture messagesFixture, size int64) json.RawMessage {
	t.Helper()
	raw := s.defaultParamsRaw(size)
	trimmed := bytes.TrimSpace(fixture.Params)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return raw
	}
	if trimmed[0] != '{' {
		t.Fatalf("fixture params must be an object: %s", trimmed)
	}
	var base map[string]json.RawMessage
	if err := json.Unmarshal(raw, &base); err != nil {
		t.Fatal(err)
	}
	var patch map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &patch); err != nil {
		t.Fatal(err)
	}
	keys := make([]string, 0, len(patch))
	for key := range patch {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := replaceRawPlaceholders(patch[key], s.base, s.filePath, s.sessions)
		if err := applyRawPatch(base, strings.Split(key, "."), value); err != nil {
			t.Fatalf("patch %q: %v", key, err)
		}
	}
	out, err := json.Marshal(base)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func writeMessagesFixtureFile(t *testing.T, storage messagesFixtureStorage, fixture messagesFixture, data []byte) {
	t.Helper()
	kind := "regular"
	if fixture.File != nil && fixture.File.Kind != "" {
		kind = fixture.File.Kind
	}
	switch kind {
	case "regular", "sessions-symlink":
		if err := os.WriteFile(storage.filePath, data, 0o600); err != nil {
			t.Fatal(err)
		}
		if kind == "sessions-symlink" {
			moved := storage.sessions + "-real"
			if err := os.Rename(storage.sessions, moved); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(moved, storage.sessions); err != nil {
				t.Fatal(err)
			}
		}
	case "hard-link":
		if err := os.WriteFile(storage.targetPath, data, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Link(storage.targetPath, storage.filePath); err != nil {
			t.Fatal(err)
		}
	case "symlink":
		if err := os.WriteFile(storage.targetPath, data, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(storage.targetPath, storage.filePath); err != nil {
			t.Fatal(err)
		}
	case "fifo":
		if err := makeFIFO(storage.filePath); err != nil {
			t.Fatal(err)
		}
	case "directory":
		if err := os.Mkdir(storage.filePath, 0o700); err != nil {
			t.Fatal(err)
		}
	case "missing":
	default:
		t.Fatalf("unknown file kind %q", kind)
	}
	if fixture.File != nil && fixture.File.Mode != nil && kind == "regular" {
		if err := os.Chmod(storage.filePath, os.FileMode(*fixture.File.Mode)); err != nil {
			t.Fatal(err)
		}
	}
}

func runMessagesChangeAction(storage messagesFixtureStorage, action string, data []byte) error {
	switch action {
	case "append":
		file, err := os.OpenFile(storage.filePath, os.O_WRONLY|os.O_APPEND, 0)
		if err != nil {
			return err
		}
		_, writeErr := file.Write([]byte("z"))
		closeErr := file.Close()
		if writeErr != nil {
			return writeErr
		}
		return closeErr
	case "touch":
		timestamp := time.Date(2001, 9, 9, 1, 46, 40, 0, time.UTC)
		return os.Chtimes(storage.filePath, timestamp, timestamp)
	case "truncate":
		return os.Truncate(storage.filePath, 0)
	case "delete":
		return os.Remove(storage.filePath)
	case "replace":
		dir := filepath.Dir(storage.filePath)
		temp, err := os.CreateTemp(dir, ".replace-*")
		if err != nil {
			return err
		}
		tempPath := temp.Name()
		if _, err := temp.Write(data); err != nil {
			_ = temp.Close()
			_ = os.Remove(tempPath)
			return err
		}
		if err := temp.Close(); err != nil {
			_ = os.Remove(tempPath)
			return err
		}
		if err := os.Rename(tempPath, storage.filePath); err != nil {
			_ = os.Remove(tempPath)
			return err
		}
		return nil
	case "hard-link":
		return os.Link(storage.filePath, storage.targetPath)
	case "symlink":
		if err := os.Rename(storage.filePath, storage.targetPath); err != nil {
			return err
		}
		return os.Symlink(storage.targetPath, storage.filePath)
	case "replace-sessions":
		moved := storage.sessions + "-old"
		if err := os.Rename(storage.sessions, moved); err != nil {
			return err
		}
		if err := os.Mkdir(storage.sessions, 0o700); err != nil {
			return err
		}
		return os.WriteFile(storage.filePath, data, 0o600)
	default:
		return fmt.Errorf("unknown change action %q", action)
	}
}

func messagesFacts(result Result) map[string]any {
	messages := make([]any, len(result.Messages))
	for i, message := range result.Messages {
		sources := make([]any, len(message.Sources))
		for j, source := range message.Sources {
			sources[j] = map[string]any{
				"line":   float64(source.Line),
				"offset": float64(source.Offset),
				"length": float64(source.Length),
			}
		}
		omitted := make([]any, len(message.Omitted))
		for j, index := range message.Omitted {
			omitted[j] = float64(index)
		}
		messages[i] = map[string]any{
			"kind": message.Kind, "sources": sources, "omitted": omitted,
		}
	}
	return map[string]any{
		"total": float64(result.Total), "offset": float64(result.Offset), "messages": messages,
	}
}

func checkMessagesFileIdentity(t *testing.T, result Result, filePath string) {
	t.Helper()
	info, err := os.Lstat(filePath)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := filebind.SnapshotFromInfo(info)
	if err != nil {
		t.Fatal(err)
	}
	want := sessionfile.FileIdentity{
		Dev: strconv.FormatUint(snapshot.Dev, 10), Ino: strconv.FormatUint(snapshot.Ino, 10),
		Size: strconv.FormatInt(snapshot.Size, 10), MtimeNs: strconv.FormatInt(snapshot.ModifiedAt, 10),
		CtimeNs: strconv.FormatInt(snapshot.ChangedAt, 10),
	}
	if result.File != want {
		t.Fatalf("file identity = %+v, want %+v", result.File, want)
	}
}

func TestSessionMessagesContractFixtures(t *testing.T) {
	dir := messagesFixtureDir(t)
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") {
			names = append(names, entry.Name())
		}
	}
	if len(names) == 0 {
		t.Fatalf("no session-messages fixtures in %s", dir)
	}
	sort.Strings(names)
	for _, name := range names {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if !utf8.Valid(raw) {
			t.Fatalf("%s is not valid UTF-8", name)
		}
		var fixture messagesFixture
		if err := json.Unmarshal(raw, &fixture); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		t.Run(strings.TrimSuffix(name, ".json"), func(t *testing.T) {
			for _, requirement := range fixture.Requires {
				if requirement == "unprivileged" && currentUserIsRoot() {
					t.Skip("requires unprivileged user")
				}
			}
			data := fixtureBytes(fixture)
			storage := setupMessagesFixtureStorage(t)
			writeMessagesFixtureFile(t, storage, fixture, data)
			paramsRaw := storage.paramsRaw(t, fixture, int64(len(data)))
			var result Result
			var err error
			if fixture.Change == nil {
				result, err = Handle(context.Background(), paramsRaw)
			} else {
				request, parseErr := ParseParams(paramsRaw)
				if parseErr != nil {
					err = parseErr
				} else {
					done := false
					result, err = readMessagesWithHook(context.Background(), request, func(lineNumber int64) error {
						if done || lineNumber != fixture.Change.AfterLine {
							return nil
						}
						done = true
						return runMessagesChangeAction(storage, fixture.Change.Action, data)
					})
				}
			}
			if fixture.GoError != "" {
				if err == nil {
					t.Fatalf("accepted, want error %s (result=%+v)", fixture.GoError, result)
				}
				if code := codeOf(err); code != fixture.GoError {
					t.Fatalf("error code = %q, want %q (err=%v)", code, fixture.GoError, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("rejected: %v", err)
			}
			expectedRaw := bytes.TrimSpace(fixture.Expected)
			if len(expectedRaw) == 0 || bytes.Equal(expectedRaw, []byte("null")) {
				t.Fatalf("fixture has no expected result")
			}
			var want map[string]any
			if err := json.Unmarshal(expectedRaw, &want); err != nil {
				t.Fatal(err)
			}
			got := messagesFacts(result)
			if !reflect.DeepEqual(got, want) {
				gotJSON, _ := json.Marshal(got)
				wantJSON, _ := json.Marshal(want)
				t.Fatalf("result differs:\n got=%s\nwant=%s", gotJSON, wantJSON)
			}
			checkMessagesFileIdentity(t, result, storage.filePath)
		})
	}
}
