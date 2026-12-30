package workspacescan

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

type treeEntry struct {
	Path   string `json:"path"`
	Type   string `json:"type"`
	Target string `json:"target"`
}

type workspaceFixture struct {
	Name     string          `json:"name"`
	Tree     []treeEntry     `json:"tree"`
	Params   json.RawMessage `json:"params"`
	Expected json.RawMessage `json:"expected"`
	GoError  string          `json:"goError"`
}

func workspaceFixtureDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, "tests", "fixtures", "go-contract", "workspace-scan")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("workspace-scan fixture directory not found walking up from %s", filepath.Dir(file))
		}
		dir = parent
	}
}

func buildWorkspaceTree(t *testing.T, base string, entries []treeEntry) string {
	t.Helper()
	root := filepath.Join(base, "root")
	outside := filepath.Join(base, "outside")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		full := filepath.Join(root, filepath.FromSlash(entry.Path))
		switch entry.Type {
		case "file":
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(full, nil, 0o644); err != nil {
				t.Fatal(err)
			}
		case "directory":
			if err := os.MkdirAll(full, 0o755); err != nil {
				t.Fatal(err)
			}
		case "symlink":
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(entry.Target, full); err != nil {
				t.Fatal(err)
			}
		default:
			t.Fatalf("unknown tree entry type %q", entry.Type)
		}
	}
	return root
}

func paramsWithRoot(t *testing.T, raw json.RawMessage, root string) []byte {
	t.Helper()
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		t.Fatalf("fixture params is not a JSON object: %s", raw)
	}
	rootJSON, err := json.Marshal(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(trimmed) == 2 {
		return []byte(`{"root":` + string(rootJSON) + `}`)
	}
	out := make([]byte, 0, len(trimmed)+len(rootJSON)+8)
	out = append(out, `{"root":`...)
	out = append(out, rootJSON...)
	out = append(out, ',')
	out = append(out, trimmed[1:]...)
	return out
}

func TestWorkspaceContractFixtures(t *testing.T) {
	dir := workspaceFixtureDir(t)
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read fixture directory: %v", err)
	}
	var files []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") {
			files = append(files, entry.Name())
		}
	}
	if len(files) == 0 {
		t.Fatalf("no workspace-scan fixtures found in %s", dir)
	}

	passed := 0
	for _, name := range files {
		name := name
		t.Run(name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				t.Fatal(err)
			}
			var fixture workspaceFixture
			if err := json.Unmarshal(raw, &fixture); err != nil {
				t.Fatal(err)
			}
			if fixture.Name != strings.TrimSuffix(name, ".json") {
				t.Fatalf("fixture name = %q", fixture.Name)
			}
			base := t.TempDir()
			root := buildWorkspaceTree(t, base, fixture.Tree)
			paramsRaw := paramsWithRoot(t, fixture.Params, root)

			req, perr := ParseParams(paramsRaw)
			var scanErr error
			var result Result
			if perr != nil {
				scanErr = perr
			} else {
				result, scanErr = Scan(context.Background(), req)
			}

			if fixture.GoError != "" {
				if scanErr == nil {
					t.Fatalf("expected error %q, got result %+v", fixture.GoError, result)
				}
				var protocolErr *protocol.Error
				if !errors.As(scanErr, &protocolErr) || protocolErr.Code != fixture.GoError {
					t.Fatalf("error = %v, want code %q", scanErr, fixture.GoError)
				}
				passed++
				return
			}
			if scanErr != nil {
				t.Fatalf("unexpected error: %v", scanErr)
			}
			gotJSON, err := json.Marshal(result)
			if err != nil {
				t.Fatal(err)
			}
			var got any
			if err := json.Unmarshal(gotJSON, &got); err != nil {
				t.Fatal(err)
			}
			var want any
			if err := json.Unmarshal(fixture.Expected, &want); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				gotPretty, _ := json.MarshalIndent(got, "", "  ")
				wantPretty, _ := json.MarshalIndent(want, "", "  ")
				t.Fatalf("mismatch\n got: %s\nwant: %s", gotPretty, wantPretty)
			}
			passed++
		})
	}
	t.Logf("workspace-scan contract fixtures passed: %d/%d", passed, len(files))
}
