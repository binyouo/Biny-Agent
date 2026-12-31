// Package readpage implements the Go side of the Read tool's line paging
// (read.page). It mirrors visitBoundUtf8Lines in src/tools/file/safeFileIo.ts
// and the file paging callback in src/tools/file/readFile.ts.
//
// The hard rule is byte-for-byte parity with TypeScript for every accepted
// input. Anything Go cannot reproduce exactly is refused with an Error, and
// the caller falls back to TypeScript. This package never opens a database and
// never writes a file.
package readpage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"unicode/utf8"
)

const (
	// MaxLineBytes matches safeFileIo.ts:46 maxStreamedLineBytes.
	MaxLineBytes = 1024 * 1024
	// MaxPageBytes matches readFile.ts:44 maxReadPageBytes.
	MaxPageBytes = 1024 * 1024
	// MaxFileBytes bounds how much input the Go scanner will touch. TypeScript
	// has no file size cap for Read; this conservative refusal hands very large
	// files back to TypeScript.
	MaxFileBytes = 64 * 1024 * 1024

	// defaultChunkSize matches safeFileIo.ts:65 (64 * 1024).
	defaultChunkSize = 64 * 1024
)

// ErrorKind is the provisional internal error category. Names will be mapped
// to the public read.page contract once that contract lands.
type ErrorKind string

const (
	KindInvalidParams       ErrorKind = "invalid_params"
	KindUnsupportedPlatform ErrorKind = "unsupported_platform"
	KindOpenFailed          ErrorKind = "open_failed"
	KindStatFailed          ErrorKind = "stat_failed"
	KindReadFailed          ErrorKind = "read_failed"
	KindNotRegularFile      ErrorKind = "not_regular_file"
	KindSymbolicLink        ErrorKind = "symbolic_link"
	KindBindingMismatch     ErrorKind = "binding_mismatch"
	KindFileChanged         ErrorKind = "file_changed"
	KindInvalidUTF8         ErrorKind = "invalid_utf8"
	KindLineTooLong         ErrorKind = "line_too_long"
	KindPageTooLarge        ErrorKind = "page_too_large"
	KindFileTooLarge        ErrorKind = "file_too_large"
	KindCancelled           ErrorKind = "cancelled"
	KindDeadlineExceeded    ErrorKind = "deadline_exceeded"
)

// Error is a refusal. It carries no text intended for the model; TypeScript
// recomputes the user-visible error.
type Error struct {
	Kind ErrorKind
	Err  error
}

func (e *Error) Error() string {
	if e == nil {
		return "<nil>"
	}
	if e.Err != nil {
		return string(e.Kind) + ": " + e.Err.Error()
	}
	return string(e.Kind)
}

func (e *Error) Unwrap() error { return e.Err }

func newError(kind ErrorKind, format string, args ...any) *Error {
	return &Error{Kind: kind, Err: fmt.Errorf(format, args...)}
}

func wrapError(kind ErrorKind, err error) *Error {
	return &Error{Kind: kind, Err: err}
}

// KindOf reports the refusal category of err.
func KindOf(err error) (ErrorKind, bool) {
	var target *Error
	if errors.As(err, &target) {
		return target.Kind, true
	}
	return "", false
}

// Request is a validated read.page request: an absolute path already resolved
// and permission-checked by TypeScript, a one-based first line, and a positive
// maximum number of lines.
type Request struct {
	Path      string
	StartLine int
	LineCount int
}

// Page is the read.page result. Content joins the returned lines with LF and
// carries no hashline tags.
type Page struct {
	Content string
	Lines   int
	HasMore bool
}

// ReadPage reads one page of lines from req.Path.
func ReadPage(ctx context.Context, req Request) (Page, error) {
	return readPageChunked(ctx, req, defaultChunkSize)
}

// readPageChunked exists so tests can prove results do not depend on chunk
// size. Production always uses defaultChunkSize.
func readPageChunked(ctx context.Context, req Request, chunkSize int) (Page, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if req.StartLine < 1 || req.LineCount < 1 {
		return Page{}, newError(KindInvalidParams, "startLine and lineCount must be positive")
	}
	if chunkSize < 1 {
		chunkSize = defaultChunkSize
	}

	// safeFileIo.ts:54 signal?.throwIfAborted()
	if err := ctxError(ctx); err != nil {
		return Page{}, err
	}
	// safeFileIo.ts:55 openBoundRegularFile(filePath)
	handle, err := openRegular(req.Path)
	if err != nil {
		return Page{}, err
	}
	defer handle.Close()

	// safeFileIo.ts:57 initial = await assertFileBinding(filePath, handle)
	initial, err := assertFileBinding(req.Path, handle)
	if err != nil {
		return Page{}, err
	}
	// Go-side conservative refusal; TypeScript has no size cap here.
	if initial.size > MaxFileBytes {
		return Page{}, newError(KindFileTooLarge, "file is %d bytes, exceeding %d", initial.size, MaxFileBytes)
	}

	buffer := make([]byte, chunkSize)
	lineBuf := make([]byte, 0, 256)
	pageLines := make([][]byte, 0, min(req.LineCount, 64))
	pageBytes := 0
	position := int64(0)
	lineNumber := 0
	completed := true
	stoppedAtNewline := false
	stoppedRemaining := false

	for {
		// safeFileIo.ts:64 signal?.throwIfAborted()
		if err := ctxError(ctx); err != nil {
			return Page{}, err
		}
		// safeFileIo.ts:66 handle.read(chunk, 0, chunk.length, position)
		n, readErr := handle.ReadAt(buffer, position)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return Page{}, wrapError(KindReadFailed, readErr)
		}
		// safeFileIo.ts:67 if (result.bytesRead === 0) break;
		if n == 0 {
			break
		}
		// safeFileIo.ts:68 position += result.bytesRead
		position += int64(n)
		chunk := buffer[:n]
		stopped := false
		for len(chunk) > 0 {
			newline := bytes.IndexByte(chunk, '\n')
			if newline < 0 {
				// safeFileIo.ts:70 pending byte length check before a newline
				// has been seen.
				if len(lineBuf)+len(chunk) > MaxLineBytes {
					return Page{}, newError(KindLineTooLong, "line exceeds %d bytes", MaxLineBytes)
				}
				lineBuf = append(lineBuf, chunk...)
				chunk = nil
				break
			}
			// safeFileIo.ts:74-78 rawLine = pending.slice(0, newline) and
			// byte length check; rawLine still includes a trailing CR here.
			if len(lineBuf)+newline > MaxLineBytes {
				return Page{}, newError(KindLineTooLong, "line exceeds %d bytes", MaxLineBytes)
			}
			lineBuf = append(lineBuf, chunk[:newline]...)
			chunk = chunk[newline+1:]

			// StringDecoder in TS replaces invalid UTF-8 with U+FFFD. Go
			// refuses the input instead so it never has to reproduce that.
			if !utf8.Valid(lineBuf) {
				return Page{}, newError(KindInvalidUTF8, "line %d is not valid UTF-8", lineNumber+1)
			}
			// safeFileIo.ts:82-84 pending = pending.slice(newline + 1);
			// lineNumber += 1; strip one trailing CR.
			lineNumber++
			line := lineBuf
			if len(line) > 0 && line[len(line)-1] == '\r' {
				line = line[:len(line)-1]
			}
			if lineNumber >= req.StartLine {
				// readFile.ts:117-121 page byte accounting; the LF separator
				// before every line after the first is counted first.
				add := len(line)
				if len(pageLines) > 0 {
					add++
				}
				if pageBytes+add > MaxPageBytes {
					return Page{}, newError(KindPageTooLarge, "read page exceeds %d bytes", MaxPageBytes)
				}
				pageBytes += add
				pageLines = append(pageLines, append([]byte(nil), line...))
				if len(pageLines) == req.LineCount {
					// readFile.ts:122 visit returns false -> safeFileIo.ts:86-93
					// completed = false and the read loop stops.
					completed = false
					stoppedAtNewline = true
					stoppedRemaining = len(chunk) > 0
					stopped = true
					break
				}
			}
			lineBuf = lineBuf[:0]
		}
		if stopped {
			break
		}
	}

	if completed {
		// safeFileIo.ts:95-106 decoder.end() and the final line without a
		// newline. Note TS does not strip a trailing CR from this final line.
		if len(lineBuf) > 0 {
			if !utf8.Valid(lineBuf) {
				return Page{}, newError(KindInvalidUTF8, "line %d is not valid UTF-8", lineNumber+1)
			}
			lineNumber++
			if lineNumber >= req.StartLine {
				add := len(lineBuf)
				if len(pageLines) > 0 {
					add++
				}
				if pageBytes+add > MaxPageBytes {
					return Page{}, newError(KindPageTooLarge, "read page exceeds %d bytes", MaxPageBytes)
				}
				pageBytes += add
				pageLines = append(pageLines, append([]byte(nil), lineBuf...))
				if len(pageLines) == req.LineCount {
					completed = false
				}
			}
			lineBuf = lineBuf[:0]
		}
	}

	// safeFileIo.ts:108-111 final abort check, binding recheck, snapshot
	// comparison. This runs even when the page stopped early.
	if err := ctxError(ctx); err != nil {
		return Page{}, err
	}
	current, err := assertFileBinding(req.Path, handle)
	if err != nil {
		return Page{}, err
	}
	if err := ctxError(ctx); err != nil {
		return Page{}, err
	}
	if !sameFileSnapshot(initial, current) {
		return Page{}, newError(KindFileChanged, "file changed while it was being read")
	}

	// safeFileIo.ts:112 hasRemaining:
	// pending.length > 0 || (!completed && decoder.end().length > 0) ||
	// BigInt(position) < current.size
	hasMore := false
	if !completed && stoppedAtNewline {
		hasMore = stoppedRemaining || position < current.size
	}

	content := ""
	if len(pageLines) > 0 {
		content = string(bytes.Join(pageLines, []byte{'\n'}))
	}
	return Page{Content: content, Lines: len(pageLines), HasMore: hasMore}, nil
}

// fileSnapshot mirrors safeFileIo.ts:686-696 FileSnapshot.
type fileSnapshot struct {
	dev        uint64
	ino        uint64
	size       int64
	mode       uint32
	links      uint64
	modifiedAt int64
	changedAt  int64
}

// sameFileSnapshot mirrors safeFileIo.ts:707-715 sameFileSnapshot.
func sameFileSnapshot(left, right fileSnapshot) bool {
	return left.dev == right.dev &&
		left.ino == right.ino &&
		left.size == right.size &&
		left.mode == right.mode &&
		left.links == right.links &&
		left.modifiedAt == right.modifiedAt &&
		left.changedAt == right.changedAt
}

// assertFileBinding mirrors safeFileIo.ts:605-623 assertFileBinding for the
// read path (requireSingleLink is false in visitBoundUtf8Lines).
func assertFileBinding(filePath string, handle *os.File) (fileSnapshot, error) {
	// safeFileIo.ts:606-610 handle.stat, fs.lstat, fs.realpath.
	descriptorInfo, err := handle.Stat()
	if err != nil {
		return fileSnapshot{}, wrapError(KindStatFailed, err)
	}
	pathInfo, err := os.Lstat(filePath)
	if err != nil {
		return fileSnapshot{}, wrapError(KindStatFailed, err)
	}
	real, err := canonicalPath(filePath)
	if err != nil {
		return fileSnapshot{}, wrapError(KindBindingMismatch, err)
	}

	// safeFileIo.ts:611-619 descriptorStat.isFile, pathStat.isFile,
	// !pathStat.isSymbolicLink, dev/ino equality, real === path.resolve.
	if pathInfo.Mode()&os.ModeSymlink != 0 {
		return fileSnapshot{}, newError(KindSymbolicLink, "path is a symbolic link")
	}
	if !descriptorInfo.Mode().IsRegular() || !pathInfo.Mode().IsRegular() {
		return fileSnapshot{}, newError(KindNotRegularFile, "path is not a regular file")
	}
	descriptor, err := snapshotFromInfo(descriptorInfo)
	if err != nil {
		return fileSnapshot{}, wrapError(KindStatFailed, err)
	}
	pathSnapshot, err := snapshotFromInfo(pathInfo)
	if err != nil {
		return fileSnapshot{}, wrapError(KindStatFailed, err)
	}
	if descriptor.dev != pathSnapshot.dev || descriptor.ino != pathSnapshot.ino {
		return fileSnapshot{}, newError(KindBindingMismatch, "descriptor and path identity differ")
	}
	absolute, err := filepath.Abs(filePath)
	if err != nil {
		return fileSnapshot{}, wrapError(KindBindingMismatch, err)
	}
	if real != absolute {
		return fileSnapshot{}, newError(KindBindingMismatch, "path is not its canonical path")
	}
	// safeFileIo.ts:622 return fileSnapshot(descriptorStat)
	return descriptor, nil
}

// canonicalPath mirrors fs.realpath(filePath) compared against
// path.resolve(filePath) in safeFileIo.ts:609,618.
//
// Non-clean paths are refused: measured on darwin, Go's filepath.EvalSymlinks
// resolves ".." lexically while Node's fs.realpath resolves it physically, so
// Go could accept a path TS rejects. Requiring a clean absolute path removes
// that difference; anything else falls back to TS.
func canonicalPath(filePath string) (string, error) {
	if !filepath.IsAbs(filePath) || filepath.Clean(filePath) != filePath {
		return "", fmt.Errorf("path is not a clean absolute path")
	}
	return filepath.EvalSymlinks(filePath)
}

func ctxError(ctx context.Context) error {
	err := ctx.Err()
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return wrapError(KindDeadlineExceeded, err)
	}
	return wrapError(KindCancelled, err)
}
