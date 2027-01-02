package sessionsummary

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	pathpkg "path"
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
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

type contentPart struct {
	Text   *string      `json:"text"`
	Base64 *string      `json:"base64"`
	Repeat *contentPart `json:"repeat"`
	Count  int64        `json:"count"`
}

type variantLine struct {
	Line     string          `json:"line"`
	Expected json.RawMessage `json:"expected"`
	Error    string          `json:"error"`
	GoError  string          `json:"goError"`
}

type summaryFixture struct {
	Name string `json:"name"`
	File *struct {
		Kind string  `json:"kind"`
		Mode *uint32 `json:"mode"`
	} `json:"file"`
	Content  []contentPart `json:"content"`
	Variants *struct {
		Before string        `json:"before"`
		After  string        `json:"after"`
		Lines  []variantLine `json:"lines"`
	} `json:"variants"`
	Params json.RawMessage `json:"params"`
	Change *struct {
		AfterLine int64  `json:"afterLine"`
		Action    string `json:"action"`
	} `json:"change"`
	Requires []string        `json:"requires"`
	Expected json.RawMessage `json:"expected"`
	Error    string          `json:"error"`
	GoError  string          `json:"goError"`
}

func sessionSummaryFixtureDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, "tests", "fixtures", "go-contract", "session-summary")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("session-summary fixture directory not found walking up from %s", filepath.Dir(file))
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

func contentSize(parts []contentPart) int64 {
	var total int64
	for _, part := range parts {
		total += contentPartSize(part)
	}
	return total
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
	size := contentSize(parts)
	out := make([]byte, 0, size)
	return appendContent(out, parts)
}

func rawJSONString(value string) json.RawMessage {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return raw
}

func rawJSONStringContent(value string) []byte {
	raw := rawJSONString(value)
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
		escaped := rawJSONStringContent(replacement.value)
		content = bytes.ReplaceAll(content, []byte(replacement.placeholder), escaped)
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

type fixtureStorage struct {
	base           string
	workspace      string
	global         string
	globalSessions string
	sessions       string
	filePath       string
	targetPath     string
	directories    map[string]DirIdentity
}

func setupFixtureStorage(t *testing.T) fixtureStorage {
	t.Helper()
	base, err := os.MkdirTemp("", "session-summary-fixture-*")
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
	identity := func(path string) DirIdentity {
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
	directories := map[string]DirIdentity{
		"workspace": identity(workspace), "global": identity(global),
		"globalSessions": identity(globalSessions), "sessions": identity(sessions),
	}
	return fixtureStorage{
		base: base, workspace: workspace, global: global,
		globalSessions: globalSessions, sessions: sessions,
		filePath:    filepath.Join(sessions, "s.jsonl"),
		targetPath:  filepath.Join(base, "target.jsonl"),
		directories: directories,
	}
}

func (s fixtureStorage) defaultParamsRaw(size int64) json.RawMessage {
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
	}
	raw, err := json.Marshal(params)
	if err != nil {
		panic(err)
	}
	return raw
}

func (s fixtureStorage) paramsRaw(t *testing.T, fixture summaryFixture, size int64) json.RawMessage {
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

func writeFixtureFile(t *testing.T, storage fixtureStorage, fixture summaryFixture, bytes []byte) {
	t.Helper()
	kind := "regular"
	if fixture.File != nil && fixture.File.Kind != "" {
		kind = fixture.File.Kind
	}
	switch kind {
	case "regular", "sessions-symlink":
		if err := os.WriteFile(storage.filePath, bytes, 0o600); err != nil {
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
		if err := os.WriteFile(storage.targetPath, bytes, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Link(storage.targetPath, storage.filePath); err != nil {
			t.Fatal(err)
		}
	case "symlink":
		if err := os.WriteFile(storage.targetPath, bytes, 0o600); err != nil {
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

func runChangeAction(storage fixtureStorage, action string, bytes []byte) error {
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
		if _, err := temp.Write(bytes); err != nil {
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
		return os.WriteFile(storage.filePath, bytes, 0o600)
	default:
		return fmt.Errorf("unknown change action %q", action)
	}
}

func expectedSummaryResult(raw json.RawMessage) (map[string]any, error) {
	var value map[string]any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, err
	}
	return value, nil
}

func shortSummaryText(text string) any {
	if len(text) > 4096 {
		sum := sha256.Sum256([]byte(text))
		return map[string]any{"bytes": float64(len(text)), "sha256": hex.EncodeToString(sum[:])}
	}
	return text
}

func actualSummaryFacts(summary Summary) map[string]any {
	var lastTurn any
	if summary.LastTurnStatus != nil {
		lastTurn = map[string]any{
			"line":   float64(summary.LastTurnStatus.Line),
			"offset": float64(summary.LastTurnStatus.Offset),
			"length": float64(summary.LastTurnStatus.Length),
		}
	}
	var firstTime, lastTime any
	if summary.FirstTime != nil {
		firstTime = *summary.FirstTime
	}
	if summary.LastTime != nil {
		lastTime = *summary.LastTime
	}
	return map[string]any{
		"hasUserMessage":       summary.HasUserMessage,
		"firstUserMessage":     shortSummaryText(summary.FirstUserMessage),
		"lastAssistantMessage": shortSummaryText(summary.LastAssistantMessage),
		"lastTurnStatus":       lastTurn,
		"eventCount":           float64(summary.EventCount),
		"firstTime":            firstTime,
		"lastTime":             lastTime,
	}
}

func checkSummaryFileIdentity(t *testing.T, summary Summary, filePath string) {
	t.Helper()
	info, err := os.Lstat(filePath)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := filebind.SnapshotFromInfo(info)
	if err != nil {
		t.Fatal(err)
	}
	want := FileIdentity{
		Dev: strconv.FormatUint(snapshot.Dev, 10), Ino: strconv.FormatUint(snapshot.Ino, 10),
		Size: strconv.FormatInt(snapshot.Size, 10), MtimeNs: strconv.FormatInt(snapshot.ModifiedAt, 10),
		CtimeNs: strconv.FormatInt(snapshot.ChangedAt, 10),
	}
	if summary.File != want {
		t.Fatalf("file identity = %+v, want %+v", summary.File, want)
	}
}

func TestSessionSummaryContractFixtures(t *testing.T) {
	dir := sessionSummaryFixtureDir(t)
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
		t.Fatalf("no session-summary fixtures in %s", dir)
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
		var fixture summaryFixture
		if err := json.Unmarshal(raw, &fixture); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		t.Run(strings.TrimSuffix(name, ".json"), func(t *testing.T) {
			for _, requirement := range fixture.Requires {
				if requirement == "unprivileged" && currentUserIsRoot() {
					t.Skip("requires unprivileged user")
				}
			}
			if fixture.Variants != nil {
				for index, variant := range fixture.Variants.Lines {
					t.Run(strconv.Itoa(index), func(t *testing.T) {
						bytes := []byte(fixture.Variants.Before + variant.Line + "\n" + fixture.Variants.After)
						expected := variant.Expected
						if variant.Error == "" && len(expected) == 0 {
							expected = fixture.Expected
						}
						runSummaryFixtureCase(t, fixture, bytes, expected, variant.GoError)
					})
				}
				return
			}
			bytes := buildContent(fixture.Content)
			runSummaryFixtureCase(t, fixture, bytes, fixture.Expected, fixture.GoError)
		})
	}
}

func runSummaryFixtureCase(t *testing.T, fixture summaryFixture, content []byte, expectedRaw json.RawMessage, goError string) {
	t.Helper()
	storage := setupFixtureStorage(t)
	writeFixtureFile(t, storage, fixture, content)
	paramsRaw := storage.paramsRaw(t, fixture, int64(len(content)))

	var summary Summary
	var err error
	if fixture.Change == nil {
		summary, err = Handle(context.Background(), paramsRaw)
	} else {
		request, parseErr := ParseParams(paramsRaw)
		if parseErr != nil {
			err = parseErr
		} else {
			action := fixture.Change.Action
			afterLine := fixture.Change.AfterLine
			done := false
			summary, err = readSummaryWithHook(context.Background(), request, func(lineNumber int64) error {
				if done || lineNumber != afterLine {
					return nil
				}
				done = true
				return runChangeAction(storage, action, content)
			})
		}
	}
	if goError != "" {
		if err == nil {
			t.Fatalf("accepted, want error %s (summary=%+v)", goError, summary)
		}
		if code := errorCode(err); code != goError {
			t.Fatalf("error code = %q, want %q (err=%v)", code, goError, err)
		}
		return
	}
	if err != nil {
		var perr *protocol.Error
		if errors.As(err, &perr) {
			t.Fatalf("rejected with %s: %v", perr.Code, err)
		}
		t.Fatalf("rejected: %v", err)
	}
	if len(expectedRaw) == 0 || bytes.Equal(bytes.TrimSpace(expectedRaw), []byte("null")) {
		t.Fatalf("fixture has no expected result")
	}
	want, err := expectedSummaryResult(expectedRaw)
	if err != nil {
		t.Fatal(err)
	}
	got := actualSummaryFacts(summary)
	if !reflect.DeepEqual(got, want) {
		gotJSON, _ := json.Marshal(got)
		wantJSON, _ := json.Marshal(want)
		t.Fatalf("summary differs:\n got=%s\nwant=%s", gotJSON, wantJSON)
	}
	checkSummaryFileIdentity(t, summary, storage.filePath)
}

func TestSessionSummaryContractCoverage(t *testing.T) {
	// Keep the fixture directory discoverable from the package root as well.
	dir := sessionSummaryFixtureDir(t)
	info, err := os.Stat(pathpkg.Join(dir, "README.txt"))
	if err != nil || info.IsDir() {
		t.Fatalf("README.txt missing in %s", dir)
	}
}
