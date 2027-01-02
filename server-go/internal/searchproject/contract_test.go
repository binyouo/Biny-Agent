package searchproject

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

type searchFixtureInput struct {
	Text   *string `json:"text"`
	Base64 *string `json:"base64"`
}

type searchFixture struct {
	Name     string             `json:"name"`
	Input    searchFixtureInput `json:"input"`
	Expected json.RawMessage    `json:"expected"`
	GoError  string             `json:"goError"`
}

func searchProjectionFixtureDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, "tests", "fixtures", "go-contract", "search-projection")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("search-projection fixture directory not found walking up from %s", filepath.Dir(file))
		}
		dir = parent
	}
}

func searchProjectionFixtureFiles(t *testing.T, dir string) []string {
	t.Helper()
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
		t.Fatalf("no search-projection fixtures found in %s", dir)
	}
	return files
}

func loadSearchFixture(t *testing.T, dir, name string) searchFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatalf("read fixture %s: %v", name, err)
	}
	if !utf8.Valid(raw) {
		t.Fatalf("fixture %s is not valid UTF-8", name)
	}
	var fixture searchFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode fixture %s: %v", name, err)
	}
	if fixture.Name != strings.TrimSuffix(name, ".json") {
		t.Fatalf("fixture name = %q, file %s", fixture.Name, name)
	}
	if (fixture.Input.Text == nil) == (fixture.Input.Base64 == nil) {
		t.Fatalf("fixture %s must set exactly one of input.text/input.base64", name)
	}
	return fixture
}

func fixtureInputBytes(t *testing.T, fixture searchFixture) []byte {
	t.Helper()
	if fixture.Input.Text != nil {
		return []byte(*fixture.Input.Text)
	}
	decoded, err := base64.StdEncoding.DecodeString(*fixture.Input.Base64)
	if err != nil {
		t.Fatalf("fixture %s: invalid input.base64: %v", fixture.Name, err)
	}
	return decoded
}

// decodeStrictJSON decodes JSON without accepting invalid UTF-8 or silently
// replacing lone surrogate escapes with U+FFFD.
func decodeStrictJSON(t *testing.T, label string, raw []byte) any {
	t.Helper()
	if !utf8.Valid(raw) {
		t.Fatalf("%s is not valid UTF-8", label)
	}
	analysis := sessioncore.AnalyzeJSON(string(raw))
	if !analysis.Valid {
		t.Fatalf("%s is not valid JSON", label)
	}
	if analysis.LoneSurrogate {
		t.Fatalf("%s contains a lone surrogate escape; refusing silent replacement", label)
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatalf("%s decode: %v", label, err)
	}
	return value
}

func TestSearchProjectionContractFixtures(t *testing.T) {
	dir := searchProjectionFixtureDir(t)
	files := searchProjectionFixtureFiles(t, dir)
	passed := 0
	for _, name := range files {
		name := name
		t.Run(name, func(t *testing.T) {
			fixture := loadSearchFixture(t, dir, name)
			input := fixtureInputBytes(t, fixture)
			result, err := Project(context.Background(), input)
			if fixture.GoError != "" {
				if err == nil {
					t.Fatalf("expected error %q, got result %+v", fixture.GoError, result)
				}
				var perr *protocol.Error
				if !errors.As(err, &perr) || perr.Code != fixture.GoError {
					t.Fatalf("error = %v, want code %q", err, fixture.GoError)
				}
				passed++
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			gotJSON, err := json.Marshal(result)
			if err != nil {
				t.Fatal(err)
			}
			var got any
			if err := json.Unmarshal(gotJSON, &got); err != nil {
				t.Fatal(err)
			}
			want := decodeStrictJSON(t, "expected", fixture.Expected)
			if !reflect.DeepEqual(got, want) {
				gotPretty, _ := json.MarshalIndent(got, "", "  ")
				wantPretty, _ := json.MarshalIndent(want, "", "  ")
				t.Fatalf("mismatch\n got: %s\nwant: %s", gotPretty, wantPretty)
			}
			passed++
		})
	}
	t.Logf("search-projection contract fixtures passed: %d/%d", passed, len(files))
}
