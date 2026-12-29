package usagescan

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

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

type contractInput struct {
	Text   *string `json:"text"`
	Base64 *string `json:"base64"`
}

type contractFixture struct {
	Name     string          `json:"name"`
	Input    contractInput   `json:"input"`
	Expected json.RawMessage `json:"expected"`
	GoError  string          `json:"goError"`
}

func usageScanFixtureDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, "tests", "fixtures", "go-contract", "usage-scan")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("usage-scan fixture directory not found walking up from %s", filepath.Dir(file))
		}
		dir = parent
	}
}

func decodeFixtureInput(t *testing.T, input contractInput) []byte {
	t.Helper()
	switch {
	case input.Text != nil && input.Base64 != nil:
		t.Fatal("fixture input has both text and base64")
		return nil
	case input.Text != nil:
		return []byte(*input.Text)
	case input.Base64 != nil:
		data, err := base64.StdEncoding.DecodeString(*input.Base64)
		if err != nil {
			t.Fatalf("decode fixture base64: %v", err)
		}
		return data
	default:
		t.Fatal("fixture input has neither text nor base64")
		return nil
	}
}

func TestContractFixtures(t *testing.T) {
	dir := usageScanFixtureDir(t)
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read fixture directory %s: %v", dir, err)
	}
	var files []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") {
			files = append(files, entry.Name())
		}
	}
	if len(files) == 0 {
		t.Fatalf("no usage-scan fixtures found in %s", dir)
	}

	passed := 0
	for _, name := range files {
		name := name
		t.Run(name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				t.Fatalf("read fixture: %v", err)
			}
			var fixture contractFixture
			if err := json.Unmarshal(raw, &fixture); err != nil {
				t.Fatalf("decode fixture: %v", err)
			}
			if fixture.Name != strings.TrimSuffix(name, ".json") {
				t.Fatalf("fixture name = %q, want %q", fixture.Name, strings.TrimSuffix(name, ".json"))
			}
			input := decodeFixtureInput(t, fixture.Input)
			result, err := Scan(input)
			if fixture.GoError != "" {
				if err == nil {
					t.Fatalf("expected error %q, got result %+v", fixture.GoError, result)
				}
				var perr *protocol.Error
				if !errors.As(err, &perr) || perr.Code != fixture.GoError {
					t.Fatalf("error = %v, want code %q", err, fixture.GoError)
				}
				if !strings.Contains(perr.Message, "line ") {
					t.Fatalf("error message %q does not name the line", perr.Message)
				}
				passed++
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			expectedAnalysis := analyzeJSON(string(fixture.Expected))
			if !expectedAnalysis.valid {
				t.Fatalf("expected is not valid JSON: %s", fixture.Expected)
			}
			if expectedAnalysis.loneSurrogate {
				t.Fatalf("expected contains an unpaired surrogate escape without goError; Go cannot represent it losslessly")
			}
			gotJSON, err := json.Marshal(result)
			if err != nil {
				t.Fatalf("marshal result: %v", err)
			}
			var got any
			if err := json.Unmarshal(gotJSON, &got); err != nil {
				t.Fatalf("decode result JSON %s: %v", gotJSON, err)
			}
			var want any
			if err := json.Unmarshal(fixture.Expected, &want); err != nil {
				t.Fatalf("decode expected: %v", err)
			}
			if !reflect.DeepEqual(got, want) {
				gotPretty, _ := json.MarshalIndent(got, "", "  ")
				wantPretty, _ := json.MarshalIndent(want, "", "  ")
				t.Fatalf("mismatch\n got: %s\nwant: %s", gotPretty, wantPretty)
			}
			passed++
		})
	}
	t.Logf("usage-scan contract fixtures passed: %d/%d", passed, len(files))
}

func TestScanContextCancel(t *testing.T) {
	content := []byte(`{"type":"assistant_message","usage":{"model":"m"}}` + "\n")

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := ScanContext(ctx, content); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled context: err = %v", err)
	}

	deadlineCtx, deadlineCancel := context.WithTimeout(context.Background(), -1)
	defer deadlineCancel()
	if _, err := ScanContext(deadlineCtx, content); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expired deadline: err = %v", err)
	}
}

func TestDecodeUTF8MatchesWHATWGReplacement(t *testing.T) {
	cases := []struct {
		name  string
		input []byte
		want  string
	}{
		{name: "valid", input: []byte("中文🙂"), want: "中文🙂"},
		{name: "truncated three byte", input: []byte{'a', 0xE2, 0x82, 'b'}, want: "a\uFFFDb"},
		{name: "invalid byte", input: []byte{'a', 0xFF, 'b'}, want: "a\uFFFDb"},
		{name: "truncated at end", input: []byte{'a', 0xE2, 0x82}, want: "a\uFFFD"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := decodeUTF8(test.input); got != test.want {
				t.Fatalf("got %q, want %q", got, test.want)
			}
		})
	}
}

func buildBenchContent(targetBytes int) []byte {
	var builder strings.Builder
	builder.Grow(targetBytes + 1024)
	padding := strings.Repeat("x", 180)
	line := `{"type":"tool_result","tool":"Bash","result":"` + padding + "\"}\n"
	assistant := `{"type":"assistant_message","usage":{"operation":"agent","modelAlias":"main","provider":"bench","model":"bench-model","inputTokens":123,"outputTokens":456,"pricingKnown":false,"time":"2026-01-01T00:00:00.000Z"},"runtime":{"eventId":"event-bench"}}` + "\n"
	index := 0
	for builder.Len() < targetBytes {
		if index%50 == 0 {
			builder.WriteString(assistant)
		} else {
			builder.WriteString(line)
		}
		index++
	}
	return []byte(builder.String())
}

func BenchmarkScan(b *testing.B) {
	content := buildBenchContent(4 << 20)
	b.SetBytes(int64(len(content)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		result, err := Scan(content)
		if err != nil {
			b.Fatal(err)
		}
		if len(result.Contributions) == 0 || result.InvalidLines != 0 {
			b.Fatalf("unexpected result: contributions=%d invalidLines=%d", len(result.Contributions), result.InvalidLines)
		}
	}
}

func TestOverflowingNumberIsPreserved(t *testing.T) {
	input := []byte(`{"type":"assistant_message","usage":{"value":1e999,"negativeZero":-0}}` + "\n")
	result, err := Scan(input)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.InvalidLines != 0 || len(result.Contributions) != 1 {
		t.Fatalf("result = %+v", result)
	}
	data, err := json.Marshal(result)
	if err != nil {
		t.Fatalf("marshal result: %v", err)
	}
	if !strings.Contains(string(data), `"value":1e999`) {
		t.Fatalf("overflowing number was not preserved: %s", data)
	}
}

func TestUnsupportedLoneSurrogate(t *testing.T) {
	cases := []struct {
		name  string
		input string
	}{
		{name: "event id", input: `{"type":"assistant_message","usage":{"x":1},"runtime":{"eventId":"id\ud800"}}` + "\n"},
		{name: "low surrogate value", input: `{"type":"assistant_message","usage":{"x":"\udc00"}}` + "\n"},
		{name: "key", input: `{"type":"assistant_message","usage":{"\ud800":1}}` + "\n"},
		{name: "nested", input: `{"type":"assistant_message","usage":{"x":1},"other":{"a":["\uD800\u0041"]}}` + "\n"},
		{name: "high then high", input: `{"type":"assistant_message","usage":{"x":1},"other":"\uD800\uD800"}` + "\n"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			_, err := Scan([]byte(test.input))
			var perr *protocol.Error
			if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedLoneSurrogate {
				t.Fatalf("err = %v, want %s", err, protocol.CodeUnsupportedLoneSurrogate)
			}
			if !strings.Contains(perr.Message, "line 1") {
				t.Fatalf("message = %q, want line 1", perr.Message)
			}
		})
	}

	// Paired surrogates and escaped backslashes are ordinary JSON strings.
	valid := []string{
		`{"type":"assistant_message","usage":{"emoji":"\ud83d\ude42"}}` + "\n",
		`{"type":"assistant_message","usage":{"path":"C:\\Users\\ud800"}}` + "\n",
		`{"type":"assistant_message","usage":{"v":"\\ud800"}}` + "\n",
	}
	for _, input := range valid {
		result, err := Scan([]byte(input))
		if err != nil {
			t.Fatalf("input %s: unexpected error: %v", input, err)
		}
		if len(result.Contributions) != 1 || result.InvalidLines != 0 {
			t.Fatalf("input %s: result = %+v", input, result)
		}
	}

	// A damaged line is counted as invalid, not reported as an unsupported input.
	damaged := `{"type":"assistant_message","usage":{"x":"\ud800"` + "\n"
	result, err := Scan([]byte(damaged))
	if err != nil {
		t.Fatalf("damaged line: unexpected error: %v", err)
	}
	if result.InvalidLines != 1 || len(result.Contributions) != 0 {
		t.Fatalf("damaged line: result = %+v", result)
	}

	// Line number points at the offending line.
	twoLines := `{"type":"tool_result","result":"ok"}` + "\n" +
		`{"type":"assistant_message","usage":{"x":1},"runtime":{"eventId":"id\ud801"}}` + "\n"
	_, err = Scan([]byte(twoLines))
	var perr *protocol.Error
	if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedLoneSurrogate {
		t.Fatalf("two lines: err = %v", err)
	}
	if !strings.Contains(perr.Message, "line 2") {
		t.Fatalf("two lines message = %q, want line 2", perr.Message)
	}
}

func deepUsageLine(arrayDepth int) []byte {
	line := `{"type":"assistant_message","usage":{"x":` +
		strings.Repeat("[", arrayDepth) + "0" + strings.Repeat("]", arrayDepth) + "}}\n"
	return []byte(line)
}

func TestUnsupportedNestingDepth(t *testing.T) {
	// Top object + usage object = depth 2, so arrayDepth = MaxLineNestingDepth-2
	// puts the line exactly at the accepted limit.
	if MaxLineNestingDepth != 9996 {
		t.Fatalf("MaxLineNestingDepth = %d, want 9996", MaxLineNestingDepth)
	}
	okLine := deepUsageLine(MaxLineNestingDepth - 2)
	result, err := Scan(okLine)
	if err != nil {
		t.Fatalf("depth %d: unexpected error: %v", MaxLineNestingDepth, err)
	}
	if len(result.Contributions) != 1 || result.InvalidLines != 0 {
		t.Fatalf("depth %d: result = %+v", MaxLineNestingDepth, result)
	}

	tooDeep := deepUsageLine(MaxLineNestingDepth - 1)
	_, err = Scan(tooDeep)
	var perr *protocol.Error
	if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedNestingDepth {
		t.Fatalf("depth %d: err = %v, want %s", MaxLineNestingDepth+1, err, protocol.CodeUnsupportedNestingDepth)
	}
	if !strings.Contains(perr.Message, "line 1") {
		t.Fatalf("depth message = %q, want line 1", perr.Message)
	}

	// Invalid JSON that is merely deep still counts as a damaged line.
	broken := []byte(`{"type":"assistant_message","usage":{"x":` + strings.Repeat("[", 10001) + "0\n")
	result, err = Scan(broken)
	if err != nil {
		t.Fatalf("broken deep line: unexpected error: %v", err)
	}
	if result.InvalidLines != 1 || len(result.Contributions) != 0 {
		t.Fatalf("broken deep line: result = %+v", result)
	}
}
