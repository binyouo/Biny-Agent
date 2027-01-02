package readpage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

var chunkSizes = []int{1, 7, 64 * 1024}

var errFIFOUnsupported = errors.New("fifo unsupported on this platform")

func canonicalTempDir(t testing.TB) string {
	t.Helper()
	dir := t.TempDir()
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", dir, err)
	}
	return real
}

func codeOf(err error) string {
	if err == nil {
		return ""
	}
	var perr *protocol.Error
	if errors.As(err, &perr) {
		return perr.Code
	}
	return "non_protocol:" + err.Error()
}

func readAllChunks(t *testing.T, request Request) (Result, string) {
	t.Helper()
	var first Result
	var firstCode string
	for i, size := range chunkSizes {
		result, err := readPageChunked(context.Background(), request, size, nil)
		code := codeOf(err)
		if i == 0 {
			first, firstCode = result, code
			continue
		}
		if code != firstCode {
			t.Fatalf("chunk size %d: error code %q, want %q", size, code, firstCode)
		}
		if result != first {
			t.Fatalf("chunk size %d: result %+v, want %+v", size, result, first)
		}
	}
	return first, firstCode
}

func writeTempFile(t *testing.T, content []byte) string {
	t.Helper()
	path := filepath.Join(canonicalTempDir(t), "file.txt")
	if err := os.WriteFile(path, content, 0o644); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	return path
}

func TestPageContent(t *testing.T) {
	cases := []struct {
		name      string
		content   []byte
		startLine int64
		lineCount int
		want      Result
		wantErr   string
	}{
		{name: "empty file", content: []byte(""), startLine: 1, lineCount: 10, want: Result{}},
		{name: "single line no trailing newline", content: []byte("a"), startLine: 1, lineCount: 10, want: Result{Content: "a", Lines: 1}},
		{name: "single line with trailing newline", content: []byte("a\n"), startLine: 1, lineCount: 10, want: Result{Content: "a", Lines: 1}},
		{name: "first page has more", content: []byte("a\nb\nc\n"), startLine: 1, lineCount: 2, want: Result{Content: "a\nb", Lines: 2, HasMore: true}},
		{name: "last page", content: []byte("a\nb\nc\n"), startLine: 3, lineCount: 2, want: Result{Content: "c", Lines: 1}},
		{name: "start line beyond end", content: []byte("a\nb\n"), startLine: 5, lineCount: 2, want: Result{}},
		{name: "count larger than remaining", content: []byte("a\nb\nc\n"), startLine: 2, lineCount: 10, want: Result{Content: "b\nc", Lines: 2}},
		{name: "stop at final line without newline", content: []byte("a\nb"), startLine: 2, lineCount: 1, want: Result{Content: "b", Lines: 1}},
		{name: "stop at final line with newline", content: []byte("a\nb\n"), startLine: 2, lineCount: 1, want: Result{Content: "b", Lines: 1}},
		{name: "blank lines", content: []byte("\n\n"), startLine: 1, lineCount: 10, want: Result{Content: "\n", Lines: 2}},
		{name: "blank first line stops with more", content: []byte("\n\n"), startLine: 1, lineCount: 1, want: Result{Content: "", Lines: 1, HasMore: true}},
		{name: "crlf", content: []byte("a\r\nb\r\n"), startLine: 1, lineCount: 10, want: Result{Content: "a\nb", Lines: 2}},
		{name: "crlf at eof", content: []byte("a\r\n\r\n"), startLine: 1, lineCount: 10, want: Result{Content: "a\n", Lines: 2}},
		{name: "lone cr stays in line", content: []byte("a\rb\rc"), startLine: 1, lineCount: 10, want: Result{Content: "a\rb\rc", Lines: 1}},
		{name: "lone cr before newline strips only final cr", content: []byte("a\rb\r\n"), startLine: 1, lineCount: 10, want: Result{Content: "a\rb", Lines: 1}},
		{name: "final line keeps trailing cr", content: []byte("a\r\n\r"), startLine: 1, lineCount: 10, want: Result{Content: "a\n\r", Lines: 2}},
		{name: "bom kept on first line", content: []byte("\xef\xbb\xbfa\nb"), startLine: 1, lineCount: 10, want: Result{Content: "\xef\xbb\xbfa\nb", Lines: 2}},
		{name: "multibyte across 7 byte boundary", content: []byte(strings.Repeat("a", 6) + "中\n"), startLine: 1, lineCount: 10, want: Result{Content: strings.Repeat("a", 6) + "中", Lines: 1}},
		{name: "multibyte across 64k boundary", content: []byte(strings.Repeat("a", 65535) + "中\n"), startLine: 1, lineCount: 10, want: Result{Content: strings.Repeat("a", 65535) + "中", Lines: 1}},
		{name: "line exactly at limit", content: append(bytes.Repeat([]byte("a"), MaxLineBytes), '\n'), startLine: 1, lineCount: 1, want: Result{Content: string(bytes.Repeat([]byte("a"), MaxLineBytes)), Lines: 1}},
		{name: "line at limit without newline", content: bytes.Repeat([]byte("a"), MaxLineBytes), startLine: 1, lineCount: 1, want: Result{Content: string(bytes.Repeat([]byte("a"), MaxLineBytes)), Lines: 1}},
		{name: "line one byte over limit", content: append(bytes.Repeat([]byte("a"), MaxLineBytes+1), '\n'), startLine: 1, lineCount: 1, wantErr: CodeUnsupportedLineLength},
		{name: "line one byte over limit at eof", content: bytes.Repeat([]byte("a"), MaxLineBytes+1), startLine: 1, lineCount: 1, wantErr: CodeUnsupportedLineLength},
		{name: "crlf line at limit counts cr", content: append(bytes.Repeat([]byte("a"), MaxLineBytes-1), '\r', '\n'), startLine: 1, lineCount: 1, want: Result{Content: string(bytes.Repeat([]byte("a"), MaxLineBytes-1)), Lines: 1}},
		{name: "crlf line over limit counts cr", content: append(bytes.Repeat([]byte("a"), MaxLineBytes), '\r', '\n'), startLine: 1, lineCount: 1, wantErr: CodeUnsupportedLineLength},
		{name: "page exactly at limit", content: append(append(bytes.Repeat([]byte("a"), MaxPageBytes-2), '\n'), 'b', '\n'), startLine: 1, lineCount: 2, want: Result{Content: string(bytes.Repeat([]byte("a"), MaxPageBytes-2)) + "\nb", Lines: 2}},
		{name: "page one byte over limit", content: append(append(bytes.Repeat([]byte("a"), MaxPageBytes-1), '\n'), 'b', '\n'), startLine: 1, lineCount: 2, wantErr: CodeUnsupportedPageSize},
		{name: "skipped lines do not count toward page", content: []byte("skipped line\nb\n"), startLine: 2, lineCount: 1, want: Result{Content: "b", Lines: 1}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := writeTempFile(t, tc.content)
			result, code := readAllChunks(t, Request{Path: path, StartLine: tc.startLine, LineCount: tc.lineCount})
			if tc.wantErr != "" {
				if code != tc.wantErr {
					t.Fatalf("error code = %q, want %q", code, tc.wantErr)
				}
				return
			}
			if code != "" {
				t.Fatalf("unexpected error code %q", code)
			}
			if result != tc.want {
				if len(result.Content) > 80 {
					t.Fatalf("result content length %d lines %d hasMore %v, want length %d lines %d hasMore %v",
						len(result.Content), result.Lines, result.HasMore, len(tc.want.Content), tc.want.Lines, tc.want.HasMore)
				}
				t.Fatalf("result = %+v, want %+v", result, tc.want)
			}
		})
	}
}

func TestInvalidUTF8(t *testing.T) {
	cases := []struct {
		name      string
		content   []byte
		startLine int64
		lineCount int
		want      Result
		wantErr   string
	}{
		{name: "truncated at eof", content: []byte{0xe4, 0xb8}, startLine: 1, lineCount: 1, wantErr: CodeUnsupportedTextEncoding},
		{name: "overlong", content: []byte{0xc0, 0xaf, '\n'}, startLine: 1, lineCount: 1, wantErr: CodeUnsupportedTextEncoding},
		{name: "surrogate", content: []byte{0xed, 0xa0, 0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: CodeUnsupportedTextEncoding},
		{name: "above max code point", content: []byte{0xf4, 0x90, 0x80, 0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: CodeUnsupportedTextEncoding},
		{name: "five byte sequence", content: []byte{0xf8, 0x88, 0x80, 0x80, 0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: CodeUnsupportedTextEncoding},
		{name: "lone continuation", content: []byte{0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: CodeUnsupportedTextEncoding},
		{name: "before page", content: []byte("ok\xff\nsecond\n"), startLine: 2, lineCount: 1, wantErr: CodeUnsupportedTextEncoding},
		{name: "inside page", content: []byte("ok\nbad\xff\n"), startLine: 1, lineCount: 2, wantErr: CodeUnsupportedTextEncoding},
		{name: "after page", content: []byte("ok\nbad\xff\n"), startLine: 1, lineCount: 1, want: Result{Content: "ok", Lines: 1, HasMore: true}},
		{name: "after page later chunk", content: []byte("ok\n" + strings.Repeat("x", 70000) + "\xff\n"), startLine: 1, lineCount: 1, want: Result{Content: "ok", Lines: 1, HasMore: true}},
		{name: "valid multibyte split", content: []byte(strings.Repeat("a", 65535) + "中\n"), startLine: 1, lineCount: 1, want: Result{Content: strings.Repeat("a", 65535) + "中", Lines: 1}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := writeTempFile(t, tc.content)
			result, code := readAllChunks(t, Request{Path: path, StartLine: tc.startLine, LineCount: tc.lineCount})
			if tc.wantErr != "" {
				if code != tc.wantErr {
					t.Fatalf("error code = %q, want %q", code, tc.wantErr)
				}
				return
			}
			if code != "" {
				t.Fatalf("unexpected error code %q", code)
			}
			if result != tc.want {
				t.Fatalf("result = %+v, want %+v", result, tc.want)
			}
		})
	}
}

func TestFileBindingRefusals(t *testing.T) {
	t.Run("symlink file", func(t *testing.T) {
		dir := canonicalTempDir(t)
		target := filepath.Join(dir, "target.txt")
		if err := os.WriteFile(target, []byte("x\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(dir, "link.txt")
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
		_, err := ReadPage(context.Background(), Request{Path: link, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileAccess {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileAccess, err)
		}
	})

	t.Run("symlink parent directory", func(t *testing.T) {
		dir := canonicalTempDir(t)
		realDir := filepath.Join(dir, "real")
		if err := os.Mkdir(realDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(realDir, "file.txt"), []byte("x\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		linkDir := filepath.Join(dir, "link")
		if err := os.Symlink(realDir, linkDir); err != nil {
			t.Fatal(err)
		}
		_, err := ReadPage(context.Background(), Request{Path: filepath.Join(linkDir, "file.txt"), StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileBinding {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileBinding, err)
		}
	})

	t.Run("hard link accepted", func(t *testing.T) {
		dir := canonicalTempDir(t)
		target := filepath.Join(dir, "target.txt")
		if err := os.WriteFile(target, []byte("a\nb\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(dir, "hard.txt")
		if err := os.Link(target, link); err != nil {
			t.Fatal(err)
		}
		result, err := ReadPage(context.Background(), Request{Path: link, StartLine: 1, LineCount: 10})
		if err != nil {
			t.Fatalf("ReadPage hard link: %v", err)
		}
		want := Result{Content: "a\nb", Lines: 2}
		if result != want {
			t.Fatalf("result = %+v, want %+v", result, want)
		}
	})

	t.Run("fifo", func(t *testing.T) {
		dir := canonicalTempDir(t)
		fifo := filepath.Join(dir, "pipe")
		if err := makeFIFO(fifo); err != nil {
			if errors.Is(err, errFIFOUnsupported) {
				t.Skip(err)
			}
			t.Fatal(err)
		}
		_, err := ReadPage(context.Background(), Request{Path: fifo, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileBinding {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileBinding, err)
		}
	})

	t.Run("directory", func(t *testing.T) {
		dir := canonicalTempDir(t)
		_, err := ReadPage(context.Background(), Request{Path: dir, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileBinding {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileBinding, err)
		}
	})

	t.Run("nonexistent", func(t *testing.T) {
		dir := canonicalTempDir(t)
		_, err := ReadPage(context.Background(), Request{Path: filepath.Join(dir, "missing.txt"), StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileAccess {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileAccess, err)
		}
	})

	t.Run("non-clean path", func(t *testing.T) {
		dir := canonicalTempDir(t)
		sub := filepath.Join(dir, "sub")
		if err := os.Mkdir(sub, 0o755); err != nil {
			t.Fatal(err)
		}
		file := filepath.Join(dir, "file.txt")
		if err := os.WriteFile(file, []byte("x\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		nonClean := sub + "/../file.txt"
		_, err := ReadPage(context.Background(), Request{Path: nonClean, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedPath {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedPath, err)
		}
	})

	t.Run("file too large", func(t *testing.T) {
		dir := canonicalTempDir(t)
		path := filepath.Join(dir, "sparse.bin")
		file, err := os.Create(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := file.Truncate(MaxFileBytes + 1); err != nil {
			file.Close()
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
		_, err = ReadPage(context.Background(), Request{Path: path, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileSize {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileSize, err)
		}
	})
}

type hookContext struct {
	ctx       context.Context
	calls     int
	trigger   int
	err       error
	onTrigger func()
}

func (h *hookContext) Deadline() (time.Time, bool) { return h.ctx.Deadline() }
func (h *hookContext) Done() <-chan struct{}       { return h.ctx.Done() }
func (h *hookContext) Value(key any) any           { return h.ctx.Value(key) }
func (h *hookContext) Err() error {
	h.calls++
	if h.calls == h.trigger {
		if h.onTrigger != nil {
			h.onTrigger()
		}
		return h.err
	}
	return nil
}

func TestFileChangedDuringRead(t *testing.T) {
	path := writeTempFile(t, []byte("abcd\n"))
	ctx := &hookContext{
		ctx:     context.Background(),
		trigger: 2,
		onTrigger: func() {
			if err := os.WriteFile(path, []byte("abcd\nx"), 0o644); err != nil {
				t.Errorf("modify file: %v", err)
			}
		},
	}
	_, err := readPageChunked(ctx, Request{Path: path, StartLine: 1, LineCount: 1}, 1, nil)
	if code := codeOf(err); code != CodeUnsupportedFileChange {
		t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileChange, err)
	}
}

func TestCancellationAndTimeout(t *testing.T) {
	path := writeTempFile(t, []byte("abcd\n"))

	t.Run("canceled before open", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		_, err := ReadPage(ctx, Request{Path: path, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != protocol.CodeCancelled {
			t.Fatalf("error code = %q, want %q (err=%v)", code, protocol.CodeCancelled, err)
		}
	})

	t.Run("canceled in read loop", func(t *testing.T) {
		ctx := &hookContext{ctx: context.Background(), trigger: 3, err: context.Canceled}
		_, err := readPageChunked(ctx, Request{Path: path, StartLine: 1, LineCount: 1}, 1, nil)
		if code := codeOf(err); code != protocol.CodeCancelled {
			t.Fatalf("error code = %q, want %q (err=%v)", code, protocol.CodeCancelled, err)
		}
		if ctx.calls < 3 {
			t.Fatalf("context polled %d times, want at least 3", ctx.calls)
		}
	})

	t.Run("deadline before open", func(t *testing.T) {
		ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		defer cancel()
		_, err := ReadPage(ctx, Request{Path: path, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != protocol.CodeDeadlineExceeded {
			t.Fatalf("error code = %q, want %q (err=%v)", code, protocol.CodeDeadlineExceeded, err)
		}
	})

	t.Run("deadline in read loop", func(t *testing.T) {
		ctx := &hookContext{ctx: context.Background(), trigger: 3, err: context.DeadlineExceeded}
		_, err := readPageChunked(ctx, Request{Path: path, StartLine: 1, LineCount: 1}, 1, nil)
		if code := codeOf(err); code != protocol.CodeDeadlineExceeded {
			t.Fatalf("error code = %q, want %q (err=%v)", code, protocol.CodeDeadlineExceeded, err)
		}
	})

	t.Run("invalid params", func(t *testing.T) {
		_, err := ReadPage(context.Background(), Request{Path: path, StartLine: 0, LineCount: 1})
		if code := codeOf(err); code != protocol.CodeInvalidRequest {
			t.Fatalf("error code = %q, want %q (err=%v)", code, protocol.CodeInvalidRequest, err)
		}
	})
}

func TestParseParams(t *testing.T) {
	valid := func(t *testing.T, raw string) Request {
		t.Helper()
		request, err := ParseParams(json.RawMessage(raw))
		if err != nil {
			t.Fatalf("ParseParams(%s): %v", raw, err)
		}
		return request
	}
	refused := func(t *testing.T, raw, code string) {
		t.Helper()
		_, err := ParseParams(json.RawMessage(raw))
		if got := codeOf(err); got != code {
			t.Fatalf("ParseParams(%s) code = %q, want %q (err=%v)", raw, got, code, err)
		}
	}

	t.Run("unknown fields ignored", func(t *testing.T) {
		request := valid(t, `{"path":"/tmp/x","startLine":1,"lineCount":2000,"extra":true}`)
		if request.Path != "/tmp/x" || request.StartLine != 1 || request.LineCount != 2000 {
			t.Fatalf("request = %+v", request)
		}
	})
	t.Run("missing and wrong types", func(t *testing.T) {
		for _, raw := range []string{
			`null`, `[]`, `{}`,
			`{"startLine":1,"lineCount":1}`,
			`{"path":null,"startLine":1,"lineCount":1}`,
			`{"path":1,"startLine":1,"lineCount":1}`,
			`{"path":"/tmp/x","lineCount":1}`,
			`{"path":"/tmp/x","startLine":1}`,
			`{"path":"/tmp/x","startLine":null,"lineCount":1}`,
			`{"path":"/tmp/x","startLine":"1","lineCount":1}`,
		} {
			refused(t, raw, protocol.CodeInvalidRequest)
		}
	})
	t.Run("number notation and ranges", func(t *testing.T) {
		for _, raw := range []string{
			`{"path":"/tmp/x","startLine":0,"lineCount":1}`,
			`{"path":"/tmp/x","startLine":-1,"lineCount":1}`,
			`{"path":"/tmp/x","startLine":1.0,"lineCount":1}`,
			`{"path":"/tmp/x","startLine":1e2,"lineCount":1}`,
			`{"path":"/tmp/x","startLine":9007199254740992,"lineCount":1}`,
			`{"path":"/tmp/x","startLine":1,"lineCount":0}`,
			`{"path":"/tmp/x","startLine":1,"lineCount":2001}`,
			`{"path":"/tmp/x","startLine":1,"lineCount":1.0}`,
			`{"path":"/tmp/x","startLine":1,"lineCount":1e2}`,
		} {
			refused(t, raw, protocol.CodeInvalidRequest)
		}
		if request := valid(t, `{"path":"/tmp/x","startLine":9007199254740991,"lineCount":2000}`); request.StartLine != 9007199254740991 {
			t.Fatalf("startLine = %d", request.StartLine)
		}
	})
	t.Run("lone surrogates", func(t *testing.T) {
		for _, raw := range []string{
			`{"path":"a\ud800.txt","startLine":1,"lineCount":1}`,
			`{"path":"b\udc00.txt","startLine":1,"lineCount":1}`,
			`{"path":"\ude00\ud83d.txt","startLine":1,"lineCount":1}`,
			`{"path":"./a\ud800.txt","startLine":1,"lineCount":1}`,
		} {
			refused(t, raw, CodeUnsupportedLoneSurrogate)
		}
		refused(t, `{"path":"a\ud800.txt","startLine":0,"lineCount":1}`, protocol.CodeInvalidRequest)
		if request := valid(t, `{"path":"/tmp/\ud83d\ude00.txt","startLine":1,"lineCount":1}`); request.Path != "/tmp/\U0001F600.txt" {
			t.Fatalf("path = %q", request.Path)
		}
		if request := valid(t, `{"path":"/tmp/\\ud800.txt","startLine":1,"lineCount":1}`); request.Path != `/tmp/\ud800.txt` {
			t.Fatalf("escaped backslash path = %q", request.Path)
		}
	})
	t.Run("path shape", func(t *testing.T) {
		for _, raw := range []string{
			`{"path":"","startLine":1,"lineCount":1}`,
			`{"path":"relative.txt","startLine":1,"lineCount":1}`,
			`{"path":"/tmp/x/","startLine":1,"lineCount":1}`,
			`{"path":"/tmp//x","startLine":1,"lineCount":1}`,
			`{"path":"/tmp/./x","startLine":1,"lineCount":1}`,
			`{"path":"/tmp/../x","startLine":1,"lineCount":1}`,
			`{"path":"/tmp/a\u0000b","startLine":1,"lineCount":1}`,
		} {
			refused(t, raw, CodeUnsupportedPath)
		}
		if request := valid(t, `{"path":"/","startLine":1,"lineCount":1}`); request.Path != "/" {
			t.Fatalf("root path = %q", request.Path)
		}
	})
}

func TestResultShape(t *testing.T) {
	encoded, err := json.Marshal(Result{Content: "x", Lines: 1, HasMore: false})
	if err != nil {
		t.Fatal(err)
	}
	if string(encoded) != `{"content":"x","lines":1,"hasMore":false}` {
		t.Fatalf("result JSON = %s", encoded)
	}
}

func BenchmarkSmallFileFirstPage(b *testing.B) {
	dir := canonicalTempDir(b)
	var builder strings.Builder
	for i := 0; i < 50; i++ {
		builder.WriteString("0123456789abcdef some source line text\n")
	}
	path := filepath.Join(dir, "small.txt")
	if err := os.WriteFile(path, []byte(builder.String()), 0o644); err != nil {
		b.Fatal(err)
	}
	request := Request{Path: path, StartLine: 1, LineCount: 200}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		result, err := ReadPage(context.Background(), request)
		if err != nil {
			b.Fatal(err)
		}
		if result.Lines != 50 || result.HasMore {
			b.Fatalf("result = lines %d hasMore %v", result.Lines, result.HasMore)
		}
	}
}

func BenchmarkLargeFileLastPage(b *testing.B) {
	dir := canonicalTempDir(b)
	path := filepath.Join(dir, "large.txt")
	file, err := os.Create(path)
	if err != nil {
		b.Fatal(err)
	}
	line := []byte("line 000000 some source text here\n")
	buffer := make([]byte, 0, len(line)*4096)
	for i := 0; i < 500_000; i++ {
		buffer = append(buffer, line...)
		if len(buffer) >= 64*1024 {
			if _, err := file.Write(buffer); err != nil {
				b.Fatal(err)
			}
			buffer = buffer[:0]
		}
	}
	if len(buffer) > 0 {
		if _, err := file.Write(buffer); err != nil {
			b.Fatal(err)
		}
	}
	if err := file.Close(); err != nil {
		b.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		b.Fatal(err)
	}
	if info.Size() > MaxFileBytes {
		b.Fatalf("benchmark file is %d bytes, over MaxFileBytes %d", info.Size(), MaxFileBytes)
	}
	request := Request{Path: path, StartLine: 499_801, LineCount: 200}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		result, err := ReadPage(context.Background(), request)
		if err != nil {
			b.Fatal(err)
		}
		if result.Lines != 200 || result.HasMore {
			b.Fatalf("result = lines %d hasMore %v", result.Lines, result.HasMore)
		}
	}
}
