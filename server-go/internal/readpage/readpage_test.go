package readpage

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// chunkSizes are the three chunk sizes every content case must agree on.
var chunkSizes = []int{1, 7, 64 * 1024}

var errFIFOUnsupported = errors.New("fifo unsupported on this platform")

// canonicalTempDir returns t.TempDir() with symlinked system prefixes resolved
// (on darwin /var is a symlink to /private/var). Files are still created only
// inside t.TempDir().
func canonicalTempDir(t testing.TB) string {
	t.Helper()
	dir := t.TempDir()
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", dir, err)
	}
	return real
}

// readAllChunks runs the same request with chunk sizes 1, 7, and 64 KiB and
// fails if the results differ. It returns the shared result and error kind.
func readAllChunks(t *testing.T, req Request) (Page, ErrorKind) {
	t.Helper()
	var firstPage Page
	var firstKind ErrorKind
	var firstErr error
	for i, size := range chunkSizes {
		page, err := readPageChunked(context.Background(), req, size)
		kind, _ := KindOf(err)
		if i == 0 {
			firstPage, firstKind, firstErr = page, kind, err
			continue
		}
		if kind != firstKind {
			t.Fatalf("chunk size %d: error kind %q, want %q", size, kind, firstKind)
		}
		if (err == nil) != (firstErr == nil) {
			t.Fatalf("chunk size %d: err=%v, want %v", size, err, firstErr)
		}
		if page != firstPage {
			t.Fatalf("chunk size %d: page %+v, want %+v", size, page, firstPage)
		}
	}
	return firstPage, firstKind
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
		startLine int
		lineCount int
		want      Page
		wantErr   ErrorKind
	}{
		{name: "empty file", content: []byte(""), startLine: 1, lineCount: 10, want: Page{}},
		{name: "single line no trailing newline", content: []byte("a"), startLine: 1, lineCount: 10, want: Page{Content: "a", Lines: 1}},
		{name: "single line with trailing newline", content: []byte("a\n"), startLine: 1, lineCount: 10, want: Page{Content: "a", Lines: 1}},
		{name: "first page has more", content: []byte("a\nb\nc\n"), startLine: 1, lineCount: 2, want: Page{Content: "a\nb", Lines: 2, HasMore: true}},
		{name: "last page", content: []byte("a\nb\nc\n"), startLine: 3, lineCount: 2, want: Page{Content: "c", Lines: 1}},
		{name: "start line beyond end", content: []byte("a\nb\n"), startLine: 5, lineCount: 2, want: Page{}},
		{name: "count larger than remaining", content: []byte("a\nb\nc\n"), startLine: 2, lineCount: 10, want: Page{Content: "b\nc", Lines: 2}},
		{name: "stop at final line without newline", content: []byte("a\nb"), startLine: 2, lineCount: 1, want: Page{Content: "b", Lines: 1}},
		{name: "stop at final line with newline", content: []byte("a\nb\n"), startLine: 2, lineCount: 1, want: Page{Content: "b", Lines: 1}},
		{name: "blank lines", content: []byte("\n\n"), startLine: 1, lineCount: 10, want: Page{Content: "\n", Lines: 2}},
		{name: "blank first line stops with more", content: []byte("\n\n"), startLine: 1, lineCount: 1, want: Page{Content: "", Lines: 1, HasMore: true}},
		{name: "crlf", content: []byte("a\r\nb\r\n"), startLine: 1, lineCount: 10, want: Page{Content: "a\nb", Lines: 2}},
		{name: "crlf at eof", content: []byte("a\r\n\r\n"), startLine: 1, lineCount: 10, want: Page{Content: "a\n", Lines: 2}},
		{name: "lone cr stays in line", content: []byte("a\rb\rc"), startLine: 1, lineCount: 10, want: Page{Content: "a\rb\rc", Lines: 1}},
		{name: "lone cr before newline strips only final cr", content: []byte("a\rb\r\n"), startLine: 1, lineCount: 10, want: Page{Content: "a\rb", Lines: 1}},
		{name: "final line keeps trailing cr", content: []byte("a\r\n\r"), startLine: 1, lineCount: 10, want: Page{Content: "a\n\r", Lines: 2}},
		{name: "bom kept on first line", content: []byte("\xef\xbb\xbfa\nb"), startLine: 1, lineCount: 10, want: Page{Content: "\xef\xbb\xbfa\nb", Lines: 2}},
		{name: "multibyte across 7 byte boundary", content: []byte(strings.Repeat("a", 6) + "中\n"), startLine: 1, lineCount: 10, want: Page{Content: strings.Repeat("a", 6) + "中", Lines: 1}},
		{name: "multibyte across 64k boundary", content: []byte(strings.Repeat("a", 65535) + "中\n"), startLine: 1, lineCount: 10, want: Page{Content: strings.Repeat("a", 65535) + "中", Lines: 1}},
		{name: "line exactly at limit", content: append(bytes.Repeat([]byte("a"), MaxLineBytes), '\n'), startLine: 1, lineCount: 1, want: Page{Content: string(bytes.Repeat([]byte("a"), MaxLineBytes)), Lines: 1}},
		{name: "line at limit without newline", content: bytes.Repeat([]byte("a"), MaxLineBytes), startLine: 1, lineCount: 1, want: Page{Content: string(bytes.Repeat([]byte("a"), MaxLineBytes)), Lines: 1}},
		{name: "line one byte over limit", content: append(bytes.Repeat([]byte("a"), MaxLineBytes+1), '\n'), startLine: 1, lineCount: 1, wantErr: KindLineTooLong},
		{name: "line one byte over limit at eof", content: bytes.Repeat([]byte("a"), MaxLineBytes+1), startLine: 1, lineCount: 1, wantErr: KindLineTooLong},
		{name: "crlf line at limit counts cr", content: append(bytes.Repeat([]byte("a"), MaxLineBytes-1), '\r', '\n'), startLine: 1, lineCount: 1, want: Page{Content: string(bytes.Repeat([]byte("a"), MaxLineBytes-1)), Lines: 1}},
		{name: "crlf line over limit counts cr", content: append(bytes.Repeat([]byte("a"), MaxLineBytes), '\r', '\n'), startLine: 1, lineCount: 1, wantErr: KindLineTooLong},
		{name: "page exactly at limit", content: append(append(bytes.Repeat([]byte("a"), MaxPageBytes-2), '\n'), 'b', '\n'), startLine: 1, lineCount: 2, want: Page{Content: string(bytes.Repeat([]byte("a"), MaxPageBytes-2)) + "\nb", Lines: 2}},
		{name: "page one byte over limit", content: append(append(bytes.Repeat([]byte("a"), MaxPageBytes-1), '\n'), 'b', '\n'), startLine: 1, lineCount: 2, wantErr: KindPageTooLarge},
		{name: "skipped lines do not count toward page", content: []byte("skipped line\nb\n"), startLine: 2, lineCount: 1, want: Page{Content: "b", Lines: 1}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := writeTempFile(t, tc.content)
			page, kind := readAllChunks(t, Request{Path: path, StartLine: tc.startLine, LineCount: tc.lineCount})
			if tc.wantErr != "" {
				if kind != tc.wantErr {
					t.Fatalf("error kind = %q, want %q", kind, tc.wantErr)
				}
				return
			}
			if kind != "" {
				t.Fatalf("unexpected error kind %q", kind)
			}
			if page != tc.want {
				if len(page.Content) > 80 {
					t.Fatalf("page content length %d lines %d hasMore %v, want length %d lines %d hasMore %v",
						len(page.Content), page.Lines, page.HasMore, len(tc.want.Content), tc.want.Lines, tc.want.HasMore)
				}
				t.Fatalf("page = %+v, want %+v", page, tc.want)
			}
		})
	}
}

func TestInvalidUTF8(t *testing.T) {
	cases := []struct {
		name      string
		content   []byte
		startLine int
		lineCount int
		want      Page
		wantErr   ErrorKind
	}{
		{name: "truncated at eof", content: []byte{0xe4, 0xb8}, startLine: 1, lineCount: 1, wantErr: KindInvalidUTF8},
		{name: "overlong", content: []byte{0xc0, 0xaf, '\n'}, startLine: 1, lineCount: 1, wantErr: KindInvalidUTF8},
		{name: "surrogate", content: []byte{0xed, 0xa0, 0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: KindInvalidUTF8},
		{name: "above max code point", content: []byte{0xf4, 0x90, 0x80, 0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: KindInvalidUTF8},
		{name: "five byte sequence", content: []byte{0xf8, 0x88, 0x80, 0x80, 0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: KindInvalidUTF8},
		{name: "lone continuation", content: []byte{0x80, '\n'}, startLine: 1, lineCount: 1, wantErr: KindInvalidUTF8},
		{name: "before page", content: []byte("ok\xff\nsecond\n"), startLine: 2, lineCount: 1, wantErr: KindInvalidUTF8},
		{name: "inside page", content: []byte("ok\nbad\xff\n"), startLine: 1, lineCount: 2, wantErr: KindInvalidUTF8},
		{name: "after page", content: []byte("ok\nbad\xff\n"), startLine: 1, lineCount: 1, want: Page{Content: "ok", Lines: 1, HasMore: true}},
		{name: "after page later chunk", content: []byte("ok\n" + strings.Repeat("x", 70000) + "\xff\n"), startLine: 1, lineCount: 1, want: Page{Content: "ok", Lines: 1, HasMore: true}},
		{name: "valid multibyte split", content: []byte(strings.Repeat("a", 65535) + "中\n"), startLine: 1, lineCount: 1, want: Page{Content: strings.Repeat("a", 65535) + "中", Lines: 1}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := writeTempFile(t, tc.content)
			page, kind := readAllChunks(t, Request{Path: path, StartLine: tc.startLine, LineCount: tc.lineCount})
			if tc.wantErr != "" {
				if kind != tc.wantErr {
					t.Fatalf("error kind = %q, want %q", kind, tc.wantErr)
				}
				return
			}
			if kind != "" {
				t.Fatalf("unexpected error kind %q", kind)
			}
			if page != tc.want {
				t.Fatalf("page = %+v, want %+v", page, tc.want)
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
		if kind, _ := KindOf(err); kind != KindSymbolicLink {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindSymbolicLink, err)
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
		if kind, _ := KindOf(err); kind != KindBindingMismatch {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindBindingMismatch, err)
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
		page, err := ReadPage(context.Background(), Request{Path: link, StartLine: 1, LineCount: 10})
		if err != nil {
			t.Fatalf("ReadPage hard link: %v", err)
		}
		want := Page{Content: "a\nb", Lines: 2}
		if page != want {
			t.Fatalf("page = %+v, want %+v", page, want)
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
		if kind, _ := KindOf(err); kind != KindNotRegularFile {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindNotRegularFile, err)
		}
	})

	t.Run("directory", func(t *testing.T) {
		dir := canonicalTempDir(t)
		_, err := ReadPage(context.Background(), Request{Path: dir, StartLine: 1, LineCount: 1})
		if kind, _ := KindOf(err); kind != KindNotRegularFile {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindNotRegularFile, err)
		}
	})

	t.Run("nonexistent", func(t *testing.T) {
		dir := canonicalTempDir(t)
		_, err := ReadPage(context.Background(), Request{Path: filepath.Join(dir, "missing.txt"), StartLine: 1, LineCount: 1})
		if kind, _ := KindOf(err); kind != KindOpenFailed {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindOpenFailed, err)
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
		if kind, _ := KindOf(err); kind != KindBindingMismatch {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindBindingMismatch, err)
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
		if kind, _ := KindOf(err); kind != KindFileTooLarge {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindFileTooLarge, err)
		}
	})
}

// hookContext lets tests trigger an action or cancellation at a chosen Err()
// call, which is how the read loop polls the context between chunks.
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
		trigger: 2, // loop check before the first chunk read
		onTrigger: func() {
			if err := os.WriteFile(path, []byte("abcd\nx"), 0o644); err != nil {
				t.Errorf("modify file: %v", err)
			}
		},
	}
	_, err := readPageChunked(ctx, Request{Path: path, StartLine: 1, LineCount: 1}, 1)
	if kind, _ := KindOf(err); kind != KindFileChanged {
		t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindFileChanged, err)
	}
}

func TestCancellationAndTimeout(t *testing.T) {
	path := writeTempFile(t, []byte("abcd\n"))

	t.Run("canceled before open", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		_, err := ReadPage(ctx, Request{Path: path, StartLine: 1, LineCount: 1})
		if kind, _ := KindOf(err); kind != KindCancelled {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindCancelled, err)
		}
	})

	t.Run("canceled in read loop", func(t *testing.T) {
		ctx := &hookContext{ctx: context.Background(), trigger: 3, err: context.Canceled}
		_, err := readPageChunked(ctx, Request{Path: path, StartLine: 1, LineCount: 1}, 1)
		if kind, _ := KindOf(err); kind != KindCancelled {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindCancelled, err)
		}
		if ctx.calls < 3 {
			t.Fatalf("context polled %d times, want at least 3", ctx.calls)
		}
	})

	t.Run("deadline before open", func(t *testing.T) {
		ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		defer cancel()
		_, err := ReadPage(ctx, Request{Path: path, StartLine: 1, LineCount: 1})
		if kind, _ := KindOf(err); kind != KindDeadlineExceeded {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindDeadlineExceeded, err)
		}
	})

	t.Run("deadline in read loop", func(t *testing.T) {
		ctx := &hookContext{ctx: context.Background(), trigger: 3, err: context.DeadlineExceeded}
		_, err := readPageChunked(ctx, Request{Path: path, StartLine: 1, LineCount: 1}, 1)
		if kind, _ := KindOf(err); kind != KindDeadlineExceeded {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindDeadlineExceeded, err)
		}
	})

	t.Run("invalid params", func(t *testing.T) {
		_, err := ReadPage(context.Background(), Request{Path: path, StartLine: 0, LineCount: 1})
		if kind, _ := KindOf(err); kind != KindInvalidParams {
			t.Fatalf("error kind = %q, want %q (err=%v)", kind, KindInvalidParams, err)
		}
	})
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
	req := Request{Path: path, StartLine: 1, LineCount: 200}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		page, err := ReadPage(context.Background(), req)
		if err != nil {
			b.Fatal(err)
		}
		if page.Lines != 50 || page.HasMore {
			b.Fatalf("page = lines %d hasMore %v", page.Lines, page.HasMore)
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
	req := Request{Path: path, StartLine: 499_801, LineCount: 200}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		page, err := ReadPage(context.Background(), req)
		if err != nil {
			b.Fatal(err)
		}
		if page.Lines != 200 || page.HasMore {
			b.Fatalf("page = lines %d hasMore %v", page.Lines, page.HasMore)
		}
	}
}
