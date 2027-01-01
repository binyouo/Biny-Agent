// Package readpage implements the Go side of the Read tool's line paging
// (read.page). It follows tests/fixtures/go-contract/read-page/README.txt and
// mirrors visitBoundUtf8Lines in src/tools/file/safeFileIo.ts plus the page
// assembly in src/tools/file/readFile.ts.
//
// Every accepted input must produce the same content, lines, and hasMore as
// TypeScript. Inputs Go cannot reproduce exactly are refused with the contract
// reason codes; TypeScript recomputes the visible error. This package only
// reads the one requested file and never writes anything.
package readpage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

const (
	// MaxLineBytes matches README.txt section 7 / safeFileIo.ts:46.
	MaxLineBytes = 1024 * 1024
	// MaxPageBytes matches README.txt section 7 / readFile.ts:44.
	MaxPageBytes = 1024 * 1024
	// MaxFileBytes matches README.txt section 7: 64 MiB, greater-than refuses.
	MaxFileBytes = 64 * 1024 * 1024

	maxStartLine = 9007199254740991
	maxLineCount = 2000

	// defaultChunkSize matches safeFileIo.ts:65 and README.txt section 9
	// (no single read larger than 64 KiB).
	defaultChunkSize = 64 * 1024
	maxChunkSize     = 64 * 1024
)

// Contract reason codes from README.txt section 8.
const (
	CodeUnsupportedPlatform      = "unsupported_platform"
	CodeUnsupportedLoneSurrogate = "unsupported_lone_surrogate"
	CodeUnsupportedPath          = "unsupported_path"
	CodeUnsupportedFileAccess    = "unsupported_file_access"
	CodeUnsupportedFileBinding   = "unsupported_file_binding"
	CodeUnsupportedFileSize      = "unsupported_file_size"
	CodeUnsupportedLineLength    = "unsupported_line_length"
	CodeUnsupportedTextEncoding  = "unsupported_text_encoding"
	CodeUnsupportedPageSize      = "unsupported_page_size"
	CodeUnsupportedFileChange    = "unsupported_file_change"
)

// Request is a validated read.page request.
type Request struct {
	Path      string
	StartLine int64
	LineCount int
}

// Result is the read.page response payload. It must carry exactly these three
// fields.
type Result struct {
	Content string `json:"content"`
	Lines   int    `json:"lines"`
	HasMore bool   `json:"hasMore"`
}

const platformSupported = filebind.PlatformSupported

// fileSnapshot is kept as an alias for the shared snapshot type.
type fileSnapshot = filebind.Snapshot

func openRegular(filePath string) (*os.File, error) {
	handle, err := filebind.OpenRegular(filePath)
	if err != nil {
		return nil, protocolAccessError(err)
	}
	return handle, nil
}

func snapshotFromInfo(info os.FileInfo) (fileSnapshot, error) {
	return filebind.SnapshotFromInfo(info)
}

func canonicalPath(filePath string, handle *os.File) (string, error) {
	return filebind.CanonicalPathForFile(filePath, handle)
}

func sameFileSnapshot(left, right fileSnapshot) bool {
	return filebind.SameSnapshot(left, right)
}

// lineHook is a test-only hook invoked after a line has been cut out, before
// page assembly or the next read. Production passes nil.
type lineHook func(lineNumber int64)

// sizeHook is a test-only hook that rewrites the fstat size of the opened
// descriptor, simulating filesystems such as /proc and /sys where fstat
// reports a size that differs from the bytes actually readable. Production
// passes nil.
type sizeHook func(size int64) int64

// Handle parses raw params and reads the page.
func Handle(ctx context.Context, rawParams json.RawMessage) (Result, error) {
	request, err := ParseParams(rawParams)
	if err != nil {
		return Result{}, err
	}
	return ReadPage(ctx, request)
}

// ParseParams validates raw params in contract order: invalid_request,
// unsupported_platform, unsupported_lone_surrogate, unsupported_path. It does
// not touch the filesystem.
func ParseParams(raw json.RawMessage) (Request, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return Request{}, protocol.InvalidRequest("params must be an object")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil || fields == nil {
		return Request{}, protocol.InvalidRequest("params must be an object")
	}

	rawPath, ok := fields["path"]
	if !ok {
		return Request{}, protocol.InvalidRequest("params.path is required")
	}
	rawPath = bytes.TrimSpace(rawPath)
	if len(rawPath) < 2 || rawPath[0] != '"' || rawPath[len(rawPath)-1] != '"' {
		return Request{}, protocol.InvalidRequest("params.path must be a string")
	}
	var path string
	if err := json.Unmarshal(rawPath, &path); err != nil {
		return Request{}, protocol.InvalidRequest("params.path must be a string")
	}
	startLine, err := parseDecimalParam(fields, "startLine", 1, maxStartLine)
	if err != nil {
		return Request{}, err
	}
	lineCount, err := parseDecimalParam(fields, "lineCount", 1, maxLineCount)
	if err != nil {
		return Request{}, err
	}

	if !platformSupported {
		return Request{}, protocol.NewError(CodeUnsupportedPlatform, "read.page is not supported on this platform")
	}
	if hasLoneSurrogate(rawPath) {
		return Request{}, protocol.NewError(CodeUnsupportedLoneSurrogate, "params.path contains a lone surrogate")
	}
	if !validCanonicalPath(path) {
		return Request{}, protocol.NewError(CodeUnsupportedPath, "params.path is not a canonical absolute path")
	}
	return Request{Path: path, StartLine: startLine, LineCount: int(lineCount)}, nil
}

func parseDecimalParam(fields map[string]json.RawMessage, name string, minimum, maximum int64) (int64, error) {
	raw, ok := fields[name]
	if !ok {
		return 0, protocol.InvalidRequest("params." + name + " is required")
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return 0, protocol.InvalidRequest("params." + name + " must be a decimal integer")
	}
	for _, b := range raw {
		if b < '0' || b > '9' {
			return 0, protocol.InvalidRequest("params." + name + " must be a decimal integer")
		}
	}
	value, err := strconv.ParseInt(string(raw), 10, 64)
	if err != nil || value < minimum || value > maximum {
		return 0, protocol.InvalidRequest("params." + name + " is out of range")
	}
	return value, nil
}

// hasLoneSurrogate inspects the raw JSON string token before encoding/json can
// replace a lone surrogate with U+FFFD. It matches the contract rule: a high
// surrogate must be immediately followed by a low surrogate escape.
func hasLoneSurrogate(raw []byte) bool {
	if len(raw) < 2 {
		return false
	}
	end := len(raw) - 1
	for i := 1; i < end; {
		if raw[i] != '\\' {
			i++
			continue
		}
		i++
		if i >= end {
			break
		}
		if raw[i] != 'u' {
			i++
			continue
		}
		if i+4 >= end {
			return false
		}
		value, ok := parseHex4(raw[i+1 : i+5])
		if !ok {
			return false
		}
		i += 5
		if value >= 0xD800 && value <= 0xDBFF {
			if i+5 < end && raw[i] == '\\' && raw[i+1] == 'u' {
				if low, ok := parseHex4(raw[i+2 : i+6]); ok && low >= 0xDC00 && low <= 0xDFFF {
					i += 6
					continue
				}
			}
			return true
		}
		if value >= 0xDC00 && value <= 0xDFFF {
			return true
		}
	}
	return false
}

func parseHex4(raw []byte) (int, bool) {
	value := 0
	for _, b := range raw {
		value <<= 4
		switch {
		case b >= '0' && b <= '9':
			value |= int(b - '0')
		case b >= 'a' && b <= 'f':
			value |= int(b-'a') + 10
		case b >= 'A' && b <= 'F':
			value |= int(b-'A') + 10
		default:
			return 0, false
		}
	}
	return value, true
}

// validCanonicalPath matches README.txt section 8.4: absolute, no empty
// segments, no "." or ".." segments, no trailing slash except "/", no NUL.
func validCanonicalPath(path string) bool {
	if path == "" || path[0] != '/' || strings.IndexByte(path, 0) >= 0 {
		return false
	}
	if path == "/" {
		return true
	}
	if strings.HasSuffix(path, "/") {
		return false
	}
	rest := path[1:]
	for {
		slash := strings.IndexByte(rest, '/')
		segment := rest
		if slash >= 0 {
			segment = rest[:slash]
		}
		if segment == "" || segment == "." || segment == ".." {
			return false
		}
		if slash < 0 {
			return true
		}
		rest = rest[slash+1:]
	}
}

// ReadPage reads one page of lines from request.Path.
func ReadPage(ctx context.Context, request Request) (Result, error) {
	return readPageChunked(ctx, request, defaultChunkSize, nil)
}

func readPageChunked(ctx context.Context, request Request, chunkSize int, onLine lineHook) (Result, error) {
	return readPageChunkedWithSizeHook(ctx, request, chunkSize, onLine, nil)
}

func readPageChunkedWithSizeHook(ctx context.Context, request Request, chunkSize int, onLine lineHook, onSize sizeHook) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if request.StartLine < 1 || request.LineCount < 1 {
		return Result{}, protocol.InvalidRequest("startLine and lineCount must be positive")
	}
	if !platformSupported {
		return Result{}, protocol.NewError(CodeUnsupportedPlatform, "read.page is not supported on this platform")
	}
	if !validCanonicalPath(request.Path) {
		return Result{}, protocol.NewError(CodeUnsupportedPath, "params.path is not a canonical absolute path")
	}
	if chunkSize < 1 {
		chunkSize = defaultChunkSize
	}
	if chunkSize > maxChunkSize {
		chunkSize = maxChunkSize
	}

	// README.txt section 9: check before opening.
	if err := ctxError(ctx); err != nil {
		return Result{}, err
	}
	handle, err := openRegular(request.Path)
	if err != nil {
		return Result{}, err
	}
	defer handle.Close()

	initial, err := assertFileBindingWithSizeHook(request.Path, handle, onSize)
	if err != nil {
		return Result{}, err
	}
	// README.txt section 7/8.7: fstat size greater than 64 MiB refuses.
	if initial.Size > MaxFileBytes {
		return Result{}, protocol.NewError(CodeUnsupportedFileSize, fmt.Sprintf("file is %d bytes, exceeding %d", initial.Size, MaxFileBytes))
	}

	buffer := make([]byte, chunkSize)
	lineBuf := make([]byte, 0, 256)
	pageLines := make([][]byte, 0, min(request.LineCount, 64))
	pageBytes := 0
	position := int64(0)
	lineNumber := int64(0)
	completed := true
	stoppedAtNewline := false
	stoppedRemaining := false
	reachedEOF := false
	exceededReportedSize := false

	// visitLine mirrors safeFileIo.ts:82-89 plus readFile.ts:114-123. It is
	// called after the line has been cut out and validated.
	visitLine := func(line []byte) (stop bool, err error) {
		lineNumber++
		if onLine != nil {
			onLine(lineNumber)
		}
		if lineNumber < request.StartLine {
			return false, nil
		}
		add := len(line)
		if len(pageLines) > 0 {
			add++
		}
		if pageBytes+add > MaxPageBytes {
			return false, protocol.NewError(CodeUnsupportedPageSize, fmt.Sprintf("read page exceeds %d bytes", MaxPageBytes))
		}
		pageBytes += add
		pageLines = append(pageLines, append([]byte(nil), line...))
		return len(pageLines) == request.LineCount, nil
	}

	for {
		// README.txt section 9: check before every read.
		if err := ctxError(ctx); err != nil {
			return Result{}, err
		}
		n, readErr := handle.ReadAt(buffer, position)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return Result{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("read failed: %v", readErr))
		}
		if n == 0 {
			reachedEOF = true
			break
		}
		position += int64(n)
		if position > initial.Size {
			exceededReportedSize = true
		}
		chunk := buffer[:n]
		stopped := false
		for len(chunk) > 0 {
			newline := bytes.IndexByte(chunk, '\n')
			if newline < 0 {
				// README.txt section 8.8a: line length includes CR, excludes LF.
				if len(lineBuf)+len(chunk) > MaxLineBytes {
					return Result{}, protocol.NewError(CodeUnsupportedLineLength, fmt.Sprintf("line exceeds %d bytes", MaxLineBytes))
				}
				lineBuf = append(lineBuf, chunk...)
				chunk = nil
				break
			}
			if len(lineBuf)+newline > MaxLineBytes {
				return Result{}, protocol.NewError(CodeUnsupportedLineLength, fmt.Sprintf("line exceeds %d bytes", MaxLineBytes))
			}
			lineBuf = append(lineBuf, chunk[:newline]...)
			chunk = chunk[newline+1:]
			// README.txt section 8.8b: strict UTF-8 before page size.
			if !utf8.Valid(lineBuf) {
				return Result{}, protocol.NewError(CodeUnsupportedTextEncoding, fmt.Sprintf("line %d is not valid UTF-8", lineNumber+1))
			}
			// safeFileIo.ts:84: strip one trailing CR from LF-terminated lines.
			line := lineBuf
			if len(line) > 0 && line[len(line)-1] == '\r' {
				line = line[:len(line)-1]
			}
			stop, err := visitLine(line)
			if err != nil {
				return Result{}, err
			}
			if stop {
				completed = false
				stoppedAtNewline = true
				stoppedRemaining = len(chunk) > 0
				stopped = true
				break
			}
			lineBuf = lineBuf[:0]
		}
		if stopped {
			break
		}
	}

	if completed {
		// safeFileIo.ts:95-106: final line without LF. TS keeps a trailing CR
		// on this line (section 4.2).
		if len(lineBuf) > 0 {
			if !utf8.Valid(lineBuf) {
				return Result{}, protocol.NewError(CodeUnsupportedTextEncoding, fmt.Sprintf("line %d is not valid UTF-8", lineNumber+1))
			}
			stop, err := visitLine(lineBuf)
			if err != nil {
				return Result{}, err
			}
			if stop {
				completed = false
			}
			lineBuf = lineBuf[:0]
		}
	}

	// A page that stopped before EOF can still sit exactly on the reported
	// size. Probe one byte to catch content that extends past the reported
	// size; a normal file at EOF returns 0 here. The result is checked only
	// after the snapshot comparison so file changes keep their reason code.
	readBeyondReportedSize := false
	var probeErr error
	if !reachedEOF && position == initial.Size {
		if err := ctxError(ctx); err != nil {
			return Result{}, err
		}
		var probe [1]byte
		n, readErr := handle.ReadAt(probe[:], position)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			probeErr = readErr
		} else if n > 0 {
			readBeyondReportedSize = true
		}
	}

	// README.txt section 8.9: final binding check.
	if err := ctxError(ctx); err != nil {
		return Result{}, err
	}
	current, err := assertFileBindingWithSizeHook(request.Path, handle, onSize)
	if err != nil {
		return Result{}, err
	}
	if err := ctxError(ctx); err != nil {
		return Result{}, err
	}
	if !sameFileSnapshot(initial, current) {
		return Result{}, protocol.NewError(CodeUnsupportedFileChange, "file changed while it was being read")
	}
	if probeErr != nil {
		return Result{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("size probe read failed: %v", probeErr))
	}
	// README.txt section 8.10: a file whose readable content disagrees with
	// the fstat size (for example /proc and /sys attribute files) is refused
	// after the file-change check so change-* reason codes stay unchanged.
	if exceededReportedSize || readBeyondReportedSize || (reachedEOF && position != current.Size) {
		return Result{}, protocol.NewError(CodeUnsupportedFileSize, fmt.Sprintf("file reports %d bytes but readable content does not match", current.Size))
	}

	// README.txt section 5 hasMore: page full and its last line ended with LF,
	// then at least one byte after that LF; every other case is false.
	hasMore := false
	if !completed && stoppedAtNewline {
		hasMore = stoppedRemaining || position < current.Size
	}

	content := ""
	if len(pageLines) > 0 {
		content = string(bytes.Join(pageLines, []byte{'\n'}))
	}
	return Result{Content: content, Lines: len(pageLines), HasMore: hasMore}, nil
}

// assertFileBinding mirrors safeFileIo.ts:605-623 for the read path, with the
// contract's split between failed calls (access) and failed conditions
// (binding). canonicalPath matches fs.realpath for the requested path; on
// macOS it comes from the open descriptor so that it reports the on-disk
// spelling.
func assertFileBinding(filePath string, handle *os.File) (fileSnapshot, error) {
	return assertFileBindingWithSizeHook(filePath, handle, nil)
}

func assertFileBindingWithSizeHook(filePath string, handle *os.File, onSize sizeHook) (fileSnapshot, error) {
	descriptorInfo, err := handle.Stat()
	if err != nil {
		return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("fstat failed: %v", err))
	}
	pathInfo, err := os.Lstat(filePath)
	if err != nil {
		return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat failed: %v", err))
	}
	canonical, err := canonicalPath(filePath, handle)
	if err != nil {
		return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("realpath failed: %v", err))
	}

	if pathInfo.Mode()&os.ModeSymlink != 0 ||
		!descriptorInfo.Mode().IsRegular() ||
		!pathInfo.Mode().IsRegular() {
		return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "path is not a regular file")
	}
	descriptor, err := snapshotFromInfo(descriptorInfo)
	if err != nil {
		return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("fstat snapshot failed: %v", err))
	}
	if onSize != nil {
		descriptor.Size = onSize(descriptor.Size)
	}
	pathSnapshot, err := snapshotFromInfo(pathInfo)
	if err != nil {
		return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat snapshot failed: %v", err))
	}
	if descriptor.Dev != pathSnapshot.Dev || descriptor.Ino != pathSnapshot.Ino {
		return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "descriptor and path identity differ")
	}
	if canonical != filePath {
		// On macOS F_GETPATH returns a path from the kernel name cache; for a
		// file with multiple hard links it may name another link. Verify the
		// requested spelling through the parent directory instead. The parent
		// directory cannot have hard links, so its F_GETPATH is unique.
		matches, err := pathMatchesDirectoryEntry(filePath, descriptor)
		if err != nil {
			return fileSnapshot{}, err
		}
		if !matches {
			return fileSnapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "path is not its canonical path")
		}
	}
	return descriptor, nil
}

// pathMatchesDirectoryEntry confirms that filePath's parent resolves to the
// requested parent path byte for byte and that the last component exists in
// that directory with exactly the requested spelling and refers to the opened
// file (same dev and ino). The parent is opened as a directory; its canonical
// path is compared with the requested parent string.
func pathMatchesDirectoryEntry(filePath string, descriptor fileSnapshot) (bool, error) {
	dir := filepath.Dir(filePath)
	base := filepath.Base(filePath)
	parent, err := os.Open(dir)
	if err != nil {
		return false, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("open parent failed: %v", err))
	}
	defer parent.Close()
	canonicalDir, err := canonicalPath(dir, parent)
	if err != nil {
		return false, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("parent realpath failed: %v", err))
	}
	if canonicalDir != dir {
		return false, nil
	}
	found := false
	for !found {
		names, err := parent.Readdirnames(256)
		for _, name := range names {
			if name == base {
				found = true
				break
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return false, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("read parent directory failed: %v", err))
		}
		if len(names) == 0 {
			break
		}
	}
	if !found {
		return false, nil
	}
	// Bind the directory entry back to the opened descriptor after the lookup.
	pathInfo, err := os.Lstat(filePath)
	if err != nil {
		return false, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat after directory check failed: %v", err))
	}
	pathSnapshot, err := snapshotFromInfo(pathInfo)
	if err != nil {
		return false, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat snapshot failed: %v", err))
	}
	if pathSnapshot.Dev != descriptor.Dev || pathSnapshot.Ino != descriptor.Ino {
		return false, nil
	}
	return true, nil
}

func protocolAccessError(err error) error {
	return protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("open failed: %v", err))
}

func ctxError(ctx context.Context) error {
	err := ctx.Err()
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return protocol.NewError(protocol.CodeDeadlineExceeded, "request deadline exceeded")
	}
	return protocol.NewError(protocol.CodeCancelled, "request cancelled")
}
