package workspacescan

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

func TestIgnoreAndCredentialRules(t *testing.T) {
	credentialCases := map[string]bool{
		".env":                true,
		"sub/.env":            true,
		"sub/.env.local":      true,
		"sub/.env.":           true,
		"sub/config.json":     true,
		"sub/config.json.bak": true,
		"sub/.envrc":          true,
		".git-credentials":    true,
		".npmrc":              true,
		".pypirc":             true,
		".netrc":              true,
		".biny/a":             true,
		"sub/.ssh/x":          true,
		".aws":                true,
		".environment":        false,
		".env-local":          false,
		"a.env":               false,
		"env":                 false,
		"config.jsonc":        false,
		"xconfig.json":        false,
		"config.json5/a":      false,
		".npmrc.bak":          false,
		".netrc2":             false,
		".sshx/a":             false,
		"ssh/a":               false,
		".aws.d/a":            false,
		".envrc.local":        false,
		".agents/a":           false,
		".ENV":                false,
		"Config.json":         false,
		".SSH/a":              false,
		`a\.env`:              true,
		`.ssh\key`:            true,
		`a\.aws\b`:            true,
		`.env\`:               true,
		`.env\a`:              false,
		`config.json\a`:       false,
		`a\config.json.x`:     true,
		`.\b`:                 false,
	}
	for path, want := range credentialCases {
		if got := isIgnoredPath(path, nil); got != want {
			t.Errorf("credential path %q = %v, want %v", path, got, want)
		}
	}

	ignore := buildIgnoreSet([]string{"node_modules", "dist", "src/a.js", "*.log", "build", "", "b", "./src", "src/"})
	ignoreCases := map[string]bool{
		"node_modules/a.js":      true,
		"src/node_modules/b.js":  true,
		"src/node_modules.txt":   false,
		"src/xnode_modules/c.js": false,
		"dist":                   true,
		"out/dist/a":             true,
		"keep\\dist":             true,
		"a\\distx":               false,
		"src/a.js":               false,
		"x.log":                  false,
		"build":                  true,
		"Build/a":                false,
		"src/b.js":               false,
		"a b/c":                  false,
	}
	for path, want := range ignoreCases {
		if got := isIgnoredPath(path, ignore); got != want {
			t.Errorf("ignore path %q = %v, want %v", path, got, want)
		}
	}
}

func TestSymlinkOutsideRootIsNotFollowed(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "root")
	outside := filepath.Join(base, "outside")
	mustMkdir(t, root)
	mustMkdir(t, filepath.Join(root, "real"))
	mustMkdir(t, outside)
	mustWriteFile(t, filepath.Join(root, "b.txt"))
	mustWriteFile(t, filepath.Join(root, "real", "a.txt"))
	mustWriteFile(t, filepath.Join(outside, "secret.txt"))
	mustSymlink(t, filepath.Join(outside, "secret.txt"), filepath.Join(root, "outside-file"))
	mustSymlink(t, outside, filepath.Join(root, "outside-dir"))
	mustSymlink(t, filepath.Join(root, "real"), filepath.Join(root, "inside-dir"))
	mustSymlink(t, "missing", filepath.Join(root, "dangling"))

	result, err := Scan(context.Background(), Request{Root: root, Limit: 100, RelativeRoot: "."})
	if err != nil {
		t.Fatal(err)
	}
	wantFiles := []string{"b.txt", "real/a.txt"}
	if fmt.Sprint(result.Files) != fmt.Sprint(wantFiles) {
		t.Fatalf("files = %v, want %v", result.Files, wantFiles)
	}
	if len(result.SkippedDirectories) != 0 {
		t.Fatalf("skipped = %v, want []", result.SkippedDirectories)
	}
}

func TestRootSymlinkIsFollowed(t *testing.T) {
	base := t.TempDir()
	realRoot := filepath.Join(base, "real-root")
	linkRoot := filepath.Join(base, "link-root")
	mustMkdir(t, realRoot)
	mustWriteFile(t, filepath.Join(realRoot, "a.txt"))
	mustSymlink(t, realRoot, linkRoot)

	result, err := Scan(context.Background(), Request{Root: linkRoot, Limit: 10, RelativeRoot: "."})
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(result.Files) != fmt.Sprint([]string{"a.txt"}) {
		t.Fatalf("files = %v", result.Files)
	}
}

func TestPermissionDeniedDirectoryIsSkipped(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX directory permissions are not available on Windows")
	}
	if os.Geteuid() == 0 {
		t.Skip("running as root ignores directory permissions")
	}
	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "a.txt"))
	denied := filepath.Join(root, "secret")
	mustMkdir(t, denied)
	mustWriteFile(t, filepath.Join(denied, "x.txt"))
	if err := os.Chmod(denied, 0o000); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(denied, 0o755)
	if _, err := os.Open(denied); err == nil {
		t.Skip("filesystem permissions did not block reading the directory")
	}

	result, err := Scan(context.Background(), Request{Root: root, Limit: 100, RelativeRoot: "."})
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(result.Files) != fmt.Sprint([]string{"a.txt"}) {
		t.Fatalf("files = %v", result.Files)
	}
	if fmt.Sprint(result.SkippedDirectories) != fmt.Sprint([]string{"secret"}) {
		t.Fatalf("skipped = %v", result.SkippedDirectories)
	}
}

func TestNonUTF8FilenameRejected(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows paths do not allow arbitrary non-UTF-8 bytes")
	}
	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "a.txt"))
	badPath := filepath.Join(root, string([]byte{0xff, 'x'}))
	if err := os.WriteFile(badPath, nil, 0o644); err != nil {
		t.Skipf("filesystem rejected a non-UTF-8 filename: %v", err)
	}

	// limit 1 would be satisfied by a.txt, but the directory name check happens
	// before entries are processed.
	_, err := Scan(context.Background(), Request{Root: root, Limit: 1, RelativeRoot: "."})
	var perr *protocol.Error
	if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedFilenameEncoding {
		t.Fatalf("err = %v, want %s", err, protocol.CodeUnsupportedFilenameEncoding)
	}
}

func TestUTF16CodeUnitOrder(t *testing.T) {
	// U+1F600 starts with D83D, which sorts before E000 and FF01 in UTF-16.
	order := []string{"z", "\u4E2D", "\U0001F600", "\uE000", "\uFF01"}
	for i := 0; i < len(order); i++ {
		for j := i + 1; j < len(order); j++ {
			if compareUnits(utf16Units(order[i]), utf16Units(order[j])) >= 0 {
				t.Fatalf("%q should sort before %q in UTF-16", order[i], order[j])
			}
		}
	}
}

func TestParseParamsValidation(t *testing.T) {
	root := t.TempDir()
	rootJSON, _ := json.Marshal(root)
	valid := func(extra string) string {
		return `{"root":` + string(rootJSON) + `,"ignore":[],"limit":10,"relativeRoot":".","globIgnoreCase":false` + extra + `}`
	}

	invalid := []struct {
		name string
		raw  string
	}{
		{name: "missing root", raw: `{"ignore":[],"limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "relative root", raw: `{"root":"relative","ignore":[],"limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "null root", raw: `{"root":null,"ignore":[],"limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "missing ignore", raw: `{"root":` + string(rootJSON) + `,"limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "null ignore", raw: `{"root":` + string(rootJSON) + `,"ignore":null,"limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "ignore not array", raw: `{"root":` + string(rootJSON) + `,"ignore":"x","limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "ignore non-string", raw: `{"root":` + string(rootJSON) + `,"ignore":[1],"limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "ignore null item", raw: `{"root":` + string(rootJSON) + `,"ignore":[null],"limit":10,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "missing limit", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"relativeRoot":".","globIgnoreCase":false}`},
		{name: "zero limit", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":0,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "negative limit", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":-1,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "float limit", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":1.5,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "string limit", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":"1","relativeRoot":".","globIgnoreCase":false}`},
		{name: "null limit", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":null,"relativeRoot":".","globIgnoreCase":false}`},
		{name: "missing relativeRoot", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":10,"globIgnoreCase":false}`},
		{name: "empty relativeRoot", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":10,"relativeRoot":"","globIgnoreCase":false}`},
		{name: "null relativeRoot", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":10,"relativeRoot":null,"globIgnoreCase":false}`},
		{name: "missing globIgnoreCase", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":10,"relativeRoot":"."}`},
		{name: "string globIgnoreCase", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":10,"relativeRoot":".","globIgnoreCase":"false"}`},
		{name: "null glob", raw: valid(`,"glob":null`)},
		{name: "number glob", raw: valid(`,"glob":1`)},
		{name: "null cursor", raw: valid(`,"cursor":null`)},
		{name: "empty cursor", raw: valid(`,"cursor":""`)},
		{name: "invalid before surrogate", raw: `{"root":` + string(rootJSON) + `,"ignore":[],"limit":0,"relativeRoot":".","globIgnoreCase":false,"cursor":"\ud800"}`},
	}
	for _, test := range invalid {
		t.Run(test.name, func(t *testing.T) {
			_, err := ParseParams(json.RawMessage(test.raw))
			var perr *protocol.Error
			if !errors.As(err, &perr) || perr.Code != protocol.CodeInvalidRequest {
				t.Fatalf("err = %v, want invalid_request", err)
			}
		})
	}

	if _, err := ParseParams(json.RawMessage(valid(`,"unknown":{"x":1}`))); err != nil {
		t.Fatalf("unknown field should be ignored: %v", err)
	}
	if _, err := ParseParams(json.RawMessage(valid(`,"cursor":"\\ud800"`))); err != nil {
		t.Fatalf("escaped backslash before ud800 should be accepted: %v", err)
	}

	surrogateCases := []string{
		valid(`,"cursor":"\ud800"`),
		valid(`,"ignore":["\ud800"]`),
		valid(`,"glob":"+(a)","cursor":"\ud83d"`),
	}
	for _, raw := range surrogateCases {
		_, err := ParseParams(json.RawMessage(raw))
		var perr *protocol.Error
		if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedLoneSurrogate {
			t.Fatalf("raw %s: err = %v, want unsupported_lone_surrogate", raw, err)
		}
	}

	_, err := ParseParams(json.RawMessage(valid(`,"glob":"+(a)"`)))
	var perr *protocol.Error
	if !errors.As(err, &perr) || perr.Code != protocol.CodeUnsupportedGlob {
		t.Fatalf("bad glob: err = %v, want unsupported_glob", err)
	}
}

func TestGlobKelvinAndUTF16(t *testing.T) {
	match := func(pattern, path string, ignoreCase bool) bool {
		t.Helper()
		glob, err := CompileGlob(pattern, ignoreCase)
		if err != nil {
			t.Fatalf("CompileGlob(%q): %v", pattern, err)
		}
		return glob.Match(path)
	}

	if !match("*k", "\u212A", true) {
		t.Fatal("*k should match Kelvin sign under ignoreCase fast path")
	}
	if !match("*k", "x\u212A", true) {
		t.Fatal("*k should match x + Kelvin sign")
	}
	if match("*k", "\u212A", false) {
		t.Fatal("*k must not match Kelvin sign without ignoreCase")
	}
	if match("*k*", "\u212A", true) {
		t.Fatal("*k* must not apply the Kelvin fast path")
	}
	if match("a?k", "ax\u212A", true) {
		t.Fatal("a?k must not apply the Kelvin fast path")
	}
	if !match("a?k", "axK", true) {
		t.Fatal("a?k should fold ASCII case")
	}
	if match("*+k", "x+\u212A", true) {
		t.Fatal("literal + must disable the Kelvin fast path")
	}
	if match("?", "\U0001F600", false) {
		t.Fatal("? must match one UTF-16 code unit, not a whole emoji")
	}
	if !match("??", "\U0001F600", false) {
		t.Fatal("?? should match an emoji")
	}
	if !match("[!a]?", "\U0001F600", false) {
		t.Fatal("class + ? should match the two UTF-16 units of an emoji")
	}
}

func TestScanContextCancellation(t *testing.T) {
	root := t.TempDir()
	req := Request{Root: root, Limit: 10, RelativeRoot: "."}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Scan(ctx, req); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled context: err = %v", err)
	}

	deadlineCtx, deadlineCancel := context.WithTimeout(context.Background(), -1)
	defer deadlineCancel()
	if _, err := Scan(deadlineCtx, req); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expired deadline: err = %v", err)
	}
}

func mustMkdir(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
}

func mustWriteFile(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
}

func mustSymlink(t *testing.T, target, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
}

func TestGlobSubsetRefusals(t *testing.T) {
	refused := []string{
		"+(a)", "*(a)", "b?(a)", "@(a|b)", "!(a)", "{+,@}(a)",
		`a\b`, `\*`, "a{1..3}", "{a..c}", "a{b,c{d,e}}", "{a/b,c}",
		"{**,b}/c", "{a}", "{a,b", "a}", "${a,b}", "{,a}/b",
		"[[:alpha:]]", "[a", "a]", "[]", "[]a]", "[z-a]", "[.]a",
		"[-a]", "[a-c-e]", "[a/b]", "中?", "[中]", "中*", "{中,a}",
		"a\nb", "a**b", "a/***", "**/**/a", "/a", "a/", "a//b",
		"./a", "a/./b", "a/../b", strings.Repeat("{a,b}", 9),
		strings.Repeat("**/a/", 16) + "**", strings.Repeat("a", 1024) + "a",
	}
	for _, pattern := range refused {
		if _, err := CompileGlob(pattern, false); err == nil {
			t.Errorf("pattern %q should be refused", pattern)
		}
	}
}

func TestReadableDirectoryWithoutExecuteKeepsFilesAndSkipsSubdirs(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX directory permissions are not available on Windows")
	}
	if os.Geteuid() == 0 {
		t.Skip("running as root ignores directory permissions")
	}
	root := t.TempDir()
	noexec := filepath.Join(root, "noexec")
	mustMkdir(t, filepath.Join(noexec, "sub"))
	mustWriteFile(t, filepath.Join(noexec, "c.txt"))
	mustWriteFile(t, filepath.Join(noexec, "sub", "d.txt"))
	if err := os.Chmod(noexec, 0o600); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(noexec, 0o755)

	dir, err := os.Open(noexec)
	if err != nil {
		t.Skipf("cannot read directory entries without execute permission: %v", err)
	}
	dir.Close()
	sub, err := os.Open(filepath.Join(noexec, "sub"))
	if err == nil {
		sub.Close()
		t.Skip("filesystem permissions did not block entering the subdirectory")
	}

	result, err := Scan(context.Background(), Request{Root: root, Limit: 100, RelativeRoot: "."})
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(result.Files) != fmt.Sprint([]string{"noexec/c.txt"}) {
		t.Fatalf("files = %v, want [noexec/c.txt]", result.Files)
	}
	if fmt.Sprint(result.SkippedDirectories) != fmt.Sprint([]string{"noexec/sub"}) {
		t.Fatalf("skipped = %v, want [noexec/sub]", result.SkippedDirectories)
	}
}

type cancelOnErrCall struct {
	calls    int
	cancelAt int
}

func (c *cancelOnErrCall) Deadline() (time.Time, bool) { return time.Time{}, false }
func (c *cancelOnErrCall) Done() <-chan struct{}       { return nil }
func (c *cancelOnErrCall) Err() error {
	c.calls++
	if c.calls >= c.cancelAt {
		return context.Canceled
	}
	return nil
}
func (c *cancelOnErrCall) Value(any) any { return nil }

func TestWalkChecksContextBeforeProcessingEntries(t *testing.T) {
	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "a.txt"))

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result, err := scanWithReader(ctx, Request{Root: root, Limit: 10, RelativeRoot: "."}, func(path string) ([]os.DirEntry, error) {
		entries, readErr := readDirEntries(path)
		cancel()
		return entries, readErr
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	if len(result.Files) != 0 {
		t.Fatalf("files = %v, want none", result.Files)
	}
}

func TestWalkChecksContextBeforeEnteringDirectory(t *testing.T) {
	root := t.TempDir()
	mustMkdir(t, filepath.Join(root, "a"))

	// Call 1: Scan's initial check; call 2: root walk check; call 3: root entry
	// loop check; call 4: child walk check.
	ctx := &cancelOnErrCall{cancelAt: 4}
	result, err := Scan(ctx, Request{Root: root, Limit: 10, RelativeRoot: "."})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	if len(result.Files) != 0 {
		t.Fatalf("files = %v, want none", result.Files)
	}
}

func TestScanCancelsMidTraversal(t *testing.T) {
	root := t.TempDir()
	const directories = 60
	for i := 0; i < directories; i++ {
		mustMkdir(t, filepath.Join(root, fmt.Sprintf("d%02d", i)))
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	reads := 0
	result, err := scanWithReader(ctx, Request{Root: root, Limit: 10000, RelativeRoot: "."}, func(path string) ([]os.DirEntry, error) {
		entries, readErr := readDirEntries(path)
		reads++
		if reads == 10 {
			cancel()
		}
		return entries, readErr
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	if reads >= directories+1 {
		t.Fatalf("scan visited all directories: reads=%d", reads)
	}
	if len(result.Files) != 0 {
		t.Fatalf("files = %v, want none", result.Files)
	}
}

func TestGlobTwoGlobstarsDotfileRule(t *testing.T) {
	match := func(pattern, path string) bool {
		t.Helper()
		glob, err := CompileGlob(pattern, false)
		if err != nil {
			t.Fatalf("CompileGlob(%q): %v", pattern, err)
		}
		return glob.Match(path)
	}
	for _, test := range []struct {
		pattern string
		path    string
	}{
		{pattern: "**/a/**/.a", path: "a/a/.a"},
		{pattern: "**/*/**/.*", path: "a/a/.a"},
		{pattern: "a/**/a/**/.x", path: "a/a/a/a/.x"},
		{pattern: "**/src/**/.*", path: "src/x/.eslintrc"},
		{pattern: "**/a/**/{.c,d}", path: "a/a/.c"},
	} {
		if match(test.pattern, test.path) {
			t.Errorf("%q must not match %q (second ** dotfile restriction)", test.pattern, test.path)
		}
	}
	for _, test := range []struct {
		pattern string
		path    string
	}{
		{pattern: "**/.github/**/w", path: ".github/x/w"},
		{pattern: "**/.a", path: "x/.a"},
		{pattern: "src/**/.*", path: "src/x/.b"},
		{pattern: "**/a/**/{.c,d}", path: "a/a/d"},
	} {
		if !match(test.pattern, test.path) {
			t.Errorf("%q should match %q", test.pattern, test.path)
		}
	}
	if _, err := CompileGlob("**/a/**", false); err != nil {
		t.Fatalf("two ** segments should be allowed: %v", err)
	}
	if _, err := CompileGlob("**/a/**/b/**", false); err == nil {
		t.Fatal("three ** segments should be refused")
	}
}

func TestGlobKelvinFastPathRawSegmentRules(t *testing.T) {
	match := func(pattern, path string) bool {
		t.Helper()
		glob, err := CompileGlob(pattern, true)
		if err != nil {
			t.Fatalf("CompileGlob(%q): %v", pattern, err)
		}
		return glob.Match(path)
	}

	for _, test := range []struct {
		pattern string
		path    string
	}{
		{pattern: "*k", path: "x\u212A"},
		{pattern: "?k", path: "x\u212A"},
		{pattern: "?{k,z}", path: "x\u212A"},
		{pattern: "*k", path: "\u212A"},
	} {
		if !match(test.pattern, test.path) {
			t.Errorf("%q should match %q via Kelvin fast path", test.pattern, test.path)
		}
	}

	for _, test := range []struct {
		pattern string
		path    string
	}{
		{pattern: "?[k]", path: "s\u212A"},
		{pattern: "*[k]", path: "x\u212A"},
		{pattern: "*k[a]", path: "x\u212A"},
		{pattern: "?{[k],z}", path: "s\u212A"},
		{pattern: "a*k", path: "a\u212A"},
		{pattern: "?k?", path: "x\u212Ay"},
		{pattern: "*k*", path: "x\u212A"},
	} {
		if match(test.pattern, test.path) {
			t.Errorf("%q must not treat U+212A as k for %q", test.pattern, test.path)
		}
	}

	for _, test := range []struct {
		pattern string
		path    string
	}{
		{pattern: "?[k]", path: "sK"},
		{pattern: "*[k]", path: "xK"},
		{pattern: "*k[a]", path: "xkA"},
		{pattern: "?{[k],z}", path: "sK"},
		{pattern: "a*k", path: "aK"},
		{pattern: "?k?", path: "xKy"},
	} {
		if !match(test.pattern, test.path) {
			t.Errorf("%q should still match ASCII-folded %q", test.pattern, test.path)
		}
	}
}
