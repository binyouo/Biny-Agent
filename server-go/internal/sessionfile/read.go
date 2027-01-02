// Package sessionfile contains the session file validation, directory and file
// binding, and line scanning shared by session.summary and session.messages.
package sessionfile

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

const (
	MaxFileBytes          = 128 * 1024 * 1024
	MaxEventLineBytes     = sessioncore.MaxSessionEventLineBytes
	maxLineNestingDepth   = sessioncore.MaxLineNestingDepth
	sessionReadChunkBytes = 64 * 1024
)

// Existing reason codes shared with read.page and search.project.
const (
	CodeUnsupportedPlatform        = "unsupported_platform"
	CodeUnsupportedLoneSurrogate   = "unsupported_lone_surrogate"
	CodeUnsupportedPath            = "unsupported_path"
	CodeUnsupportedFileAccess      = "unsupported_file_access"
	CodeUnsupportedFileBinding     = "unsupported_file_binding"
	CodeUnsupportedFileSize        = "unsupported_file_size"
	CodeUnsupportedFileTail        = "unsupported_file_tail"
	CodeUnsupportedLineLength      = "unsupported_line_length"
	CodeUnsupportedNestingDepth    = "unsupported_nesting_depth"
	CodeUnsupportedProtoKey        = "unsupported_proto_key"
	CodeUnsupportedNumberNotation  = "unsupported_number_notation"
	CodeUnsupportedTimestampFormat = "unsupported_timestamp_format"
	CodeUnsupportedInvalidEvent    = "unsupported_invalid_event"
	CodeUnsupportedFileChange      = "unsupported_file_change"
)

// FileIdentity is the initial fstat snapshot returned with the result.
type FileIdentity struct {
	Dev     string `json:"dev"`
	Ino     string `json:"ino"`
	Size    string `json:"size"`
	MtimeNs string `json:"mtimeNs"`
	CtimeNs string `json:"ctimeNs"`
}

// Line is one LF-terminated line of the scanned file. Event is nil for a blank
// line. Offset is the byte offset of the line start and Length excludes the LF
// but includes a preceding CR.
type Line struct {
	Number int64
	Offset int64
	Length int64
	Event  map[string]any
}

// ReadOptions controls how the shared file reader validates lines.
type ReadOptions struct {
	// Method is only used in the platform refusal message.
	Method string
	// MaxNestingDepth defaults to sessioncore.MaxLineNestingDepth when zero.
	MaxNestingDepth int
	// OnLine is called for every line, including blank lines, after the line
	// passes validation.
	OnLine func(Line) error
}

// ReadResult carries the initial file identity of an accepted read.
type ReadResult struct {
	File FileIdentity
}

func lineError(code string, lineNumber int64, detail string) error {
	return protocol.NewError(code, fmt.Sprintf("line %d: %s", lineNumber, detail))
}

// ScanBytes mirrors the line loop of readSessionSummarySnapshot. It expects
// data to be the bytes read from the start of the file up to the requested
// size; all lines in an accepted file are LF-terminated.
func ScanBytes(ctx context.Context, data []byte, options ReadOptions, onLine func(Line) error) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if onLine == nil {
		onLine = options.OnLine
	}
	maxDepth := options.MaxNestingDepth
	if maxDepth <= 0 {
		maxDepth = maxLineNestingDepth
	}
	start := 0
	var lineNumber int64
	for start < len(data) {
		if err := ctx.Err(); err != nil {
			return ContextError(err)
		}
		newlineOffset := bytes.IndexByte(data[start:], '\n')
		if newlineOffset < 0 {
			return protocol.NewError(CodeUnsupportedFileTail, "file does not end with LF")
		}
		newline := start + newlineOffset
		lineNumber++
		lineBytes := data[start:newline]
		lineStart := int64(start)
		start = newline + 1
		if len(lineBytes) == 0 {
			if onLine != nil {
				if err := onLine(Line{Number: lineNumber, Offset: lineStart}); err != nil {
					return err
				}
			}
			continue
		}
		if len(lineBytes) > MaxEventLineBytes {
			return lineError(CodeUnsupportedLineLength, lineNumber, "line exceeds the maximum size")
		}
		if err := ctx.Err(); err != nil {
			return ContextError(err)
		}
		text, err := sessioncore.DecodeUTF8Context(ctx, lineBytes)
		if err != nil {
			return ContextError(err)
		}
		if len(text) > MaxEventLineBytes {
			return lineError(CodeUnsupportedLineLength, lineNumber, "decoded line exceeds the maximum size")
		}
		if !utf8.Valid(lineBytes) {
			return lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid UTF-8")
		}
		if err := ctx.Err(); err != nil {
			return ContextError(err)
		}
		analysis, err := sessioncore.AnalyzeJSONContext(ctx, text)
		if err != nil {
			return ContextError(err)
		}
		if !analysis.Valid {
			return lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid JSON")
		}
		if analysis.LoneSurrogate {
			return lineError(CodeUnsupportedLoneSurrogate, lineNumber, "unpaired surrogate escape")
		}
		if analysis.MaxDepth > maxDepth {
			return lineError(CodeUnsupportedNestingDepth, lineNumber, "nesting depth exceeds limit")
		}
		if analysis.ProtoKey {
			return lineError(CodeUnsupportedProtoKey, lineNumber, "__proto__ key")
		}
		if analysis.NumberNotation {
			return lineError(CodeUnsupportedNumberNotation, lineNumber, "unsupported number notation")
		}
		if err := ctx.Err(); err != nil {
			return ContextError(err)
		}
		value, ok := sessioncore.ParseJSONValue(text)
		if !ok {
			return lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid JSON")
		}
		event, ok := value.(map[string]any)
		if ok && hasUnsupportedEventTimestamp(event) {
			return lineError(CodeUnsupportedTimestampFormat, lineNumber, "timestamp outside the supported format")
		}
		if !ok || !validateEventRecord(event) {
			return lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid session event")
		}
		if err := ctx.Err(); err != nil {
			return ContextError(err)
		}
		if onLine != nil {
			if err := onLine(Line{
				Number: lineNumber,
				Offset: lineStart,
				Length: int64(len(lineBytes)),
				Event:  event,
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func hasUnsupportedEventTimestamp(event map[string]any) bool {
	eventType, _ := event["type"].(string)
	switch eventType {
	case "user_message", "assistant_message":
		if contextState, present := event["contextState"]; present {
			return sessioncore.HasUnsupportedContextTimestamp(contextState)
		}
		return false
	case "context_checkpoint":
		for _, name := range []string{"createdAt", "parentCreatedAt"} {
			value, present := event[name]
			if !present {
				continue
			}
			text, isString := value.(string)
			if !isString {
				continue
			}
			if _, ok := sessioncore.ParseStrictTimestamp(text); !ok {
				return true
			}
		}
	}
	return false
}

// ContextError maps a context error to the protocol codes.
func ContextError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return protocol.NewError(protocol.CodeDeadlineExceeded, "request deadline exceeded")
	}
	return protocol.NewError(protocol.CodeCancelled, "request cancelled")
}

func ctxError(ctx context.Context) error {
	err := ctx.Err()
	if err == nil {
		return nil
	}
	return ContextError(err)
}

// Read opens and validates the session file described by request, then scans
// every line through options.OnLine before re-checking the directories and
// file binding.
func Read(ctx context.Context, request Request, options ReadOptions) (ReadResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if !filebind.PlatformSupported {
		return ReadResult{}, protocol.NewError(CodeUnsupportedPlatform, options.Method+" is not supported on this platform")
	}
	if err := ctxError(ctx); err != nil {
		return ReadResult{}, err
	}
	if err := assertDirectories(ctx, request); err != nil {
		return ReadResult{}, err
	}
	if err := ctxError(ctx); err != nil {
		return ReadResult{}, err
	}
	handle, err := filebind.OpenRegular(request.Path)
	if err != nil {
		return ReadResult{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("open failed: %v", err))
	}
	defer handle.Close()
	if err := ctxError(ctx); err != nil {
		return ReadResult{}, err
	}
	initial, err := assertFileBinding(ctx, request.Path, handle)
	if err != nil {
		return ReadResult{}, err
	}
	if request.Size > MaxFileBytes {
		return ReadResult{}, protocol.NewError(CodeUnsupportedFileSize, fmt.Sprintf("file exceeds %d bytes", MaxFileBytes))
	}

	var data []byte
	position := int64(0)
	for position < request.Size {
		if err := ctxError(ctx); err != nil {
			return ReadResult{}, err
		}
		chunkSize := int64(sessionReadChunkBytes)
		if remaining := request.Size - position; remaining < chunkSize {
			chunkSize = remaining
		}
		buffer := make([]byte, chunkSize)
		n, readErr := handle.ReadAt(buffer, position)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return ReadResult{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("read failed: %v", readErr))
		}
		if n > 0 {
			data = append(data, buffer[:n]...)
			position += int64(n)
		}
		if n == 0 {
			break
		}
	}
	shortRead := int64(len(data)) < request.Size
	if !shortRead {
		if request.Size > 0 && data[len(data)-1] != '\n' {
			return ReadResult{}, protocol.NewError(CodeUnsupportedFileTail, "file does not end with LF")
		}
		if err := ctxError(ctx); err != nil {
			return ReadResult{}, err
		}
		if err := ScanBytes(ctx, data, options, nil); err != nil {
			return ReadResult{}, err
		}
	}
	if err := ctxError(ctx); err != nil {
		return ReadResult{}, err
	}
	if err := assertDirectories(ctx, request); err != nil {
		return ReadResult{}, err
	}
	if err := ctxError(ctx); err != nil {
		return ReadResult{}, err
	}
	final, err := assertFileBinding(ctx, request.Path, handle)
	if err != nil {
		return ReadResult{}, err
	}
	if err := ctxError(ctx); err != nil {
		return ReadResult{}, err
	}
	if shortRead || !filebind.SameSnapshot(initial, final) || final.Size != request.Size {
		return ReadResult{}, protocol.NewError(CodeUnsupportedFileChange, "file changed while it was being read")
	}
	return ReadResult{
		File: FileIdentity{
			Dev:     strconv.FormatUint(initial.Dev, 10),
			Ino:     strconv.FormatUint(initial.Ino, 10),
			Size:    strconv.FormatInt(initial.Size, 10),
			MtimeNs: strconv.FormatInt(initial.ModifiedAt, 10),
			CtimeNs: strconv.FormatInt(initial.ChangedAt, 10),
		},
	}, nil
}

func assertDirectories(ctx context.Context, request Request) error {
	for _, identity := range []DirIdentity{request.Workspace, request.Global, request.GlobalSessions, request.Sessions} {
		if err := ctxError(ctx); err != nil {
			return err
		}
		info, err := os.Lstat(identity.Path)
		if err != nil {
			return protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat directory failed: %v", err))
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return protocol.NewError(CodeUnsupportedFileBinding, "session storage path is not a real directory")
		}
		snapshot, err := filebind.SnapshotFromInfo(info)
		if err != nil {
			return protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat directory snapshot failed: %v", err))
		}
		if snapshot.Dev != identity.Dev || snapshot.Ino != identity.Ino {
			return protocol.NewError(CodeUnsupportedFileBinding, "session storage directory identity changed")
		}
	}
	if err := ctxError(ctx); err != nil {
		return err
	}
	canonical, err := filebind.CanonicalPathForDir(request.Sessions.Path)
	if err != nil {
		return protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("realpath directory failed: %v", err))
	}
	if canonical != request.Sessions.Path {
		return protocol.NewError(CodeUnsupportedFileBinding, "session storage directory is not canonical")
	}
	return nil
}

func assertFileBinding(ctx context.Context, filePath string, handle *os.File) (filebind.Snapshot, error) {
	if err := ctxError(ctx); err != nil {
		return filebind.Snapshot{}, err
	}
	descriptorInfo, err := handle.Stat()
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("fstat failed: %v", err))
	}
	pathInfo, err := os.Lstat(filePath)
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat failed: %v", err))
	}
	if !descriptorInfo.Mode().IsRegular() || pathInfo.Mode()&os.ModeSymlink != 0 || !pathInfo.Mode().IsRegular() {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "session file is not a regular file")
	}
	descriptor, err := filebind.SnapshotFromInfo(descriptorInfo)
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("fstat snapshot failed: %v", err))
	}
	pathSnapshot, err := filebind.SnapshotFromInfo(pathInfo)
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat snapshot failed: %v", err))
	}
	if descriptor.Links != 1 || pathSnapshot.Links != 1 || descriptor.Dev != pathSnapshot.Dev || descriptor.Ino != pathSnapshot.Ino {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "descriptor and path identity differ")
	}
	return descriptor, nil
}
