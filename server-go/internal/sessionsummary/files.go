package sessionsummary

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

// DirIdentity is one canonical directory identity sent by TypeScript from
// SessionStorageLocation (workspace, global, globalSessions, sessions).
type DirIdentity struct {
	Path string
	Dev  uint64
	Ino  uint64
}

// Request is a validated session.summary request.
type Request struct {
	Path           string
	Size           int64
	Workspace      DirIdentity
	Global         DirIdentity
	GlobalSessions DirIdentity
	Sessions       DirIdentity
}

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
	size, err := parseDecimalParam(fields, "size", 0, 9007199254740991)
	if err != nil {
		return Request{}, err
	}
	workspace, err := parseDirIdentity(fields, "workspace")
	if err != nil {
		return Request{}, err
	}
	global, err := parseDirIdentity(fields, "global")
	if err != nil {
		return Request{}, err
	}
	globalSessions, err := parseDirIdentity(fields, "globalSessions")
	if err != nil {
		return Request{}, err
	}
	sessions, err := parseDirIdentity(fields, "sessions")
	if err != nil {
		return Request{}, err
	}

	if !filebind.PlatformSupported {
		return Request{}, protocol.NewError(CodeUnsupportedPlatform, "session.summary is not supported on this platform")
	}
	if hasLoneSurrogate(rawPath) {
		return Request{}, protocol.NewError(CodeUnsupportedLoneSurrogate, "params.path contains a lone surrogate")
	}
	if !validCanonicalPath(path) {
		return Request{}, protocol.NewError(CodeUnsupportedPath, "params.path is not a canonical absolute path")
	}
	return Request{
		Path: path, Size: size,
		Workspace: workspace, Global: global,
		GlobalSessions: globalSessions, Sessions: sessions,
	}, nil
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

func parseDirIdentity(fields map[string]json.RawMessage, name string) (DirIdentity, error) {
	raw, ok := fields[name]
	if !ok {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + " is required")
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '{' {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + " must be an object")
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil || object == nil {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + " must be an object")
	}
	rawPath, ok := object["path"]
	if !ok {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + ".path is required")
	}
	rawPath = bytes.TrimSpace(rawPath)
	if len(rawPath) < 2 || rawPath[0] != '"' || rawPath[len(rawPath)-1] != '"' {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + ".path must be a string")
	}
	var dirPath string
	if err := json.Unmarshal(rawPath, &dirPath); err != nil {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + ".path must be a string")
	}
	devRaw, ok := object["dev"]
	if !ok {
		devRaw, ok = object["device"]
	}
	if !ok {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + ".dev is required")
	}
	inoRaw, ok := object["ino"]
	if !ok {
		inoRaw, ok = object["inode"]
	}
	if !ok {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + ".ino is required")
	}
	dev, err := parseUintParam(devRaw)
	if err != nil {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + ".dev must be a decimal unsigned integer")
	}
	ino, err := parseUintParam(inoRaw)
	if err != nil {
		return DirIdentity{}, protocol.InvalidRequest("params." + name + ".ino must be a decimal unsigned integer")
	}
	if !validCanonicalPath(dirPath) {
		return DirIdentity{}, protocol.NewError(CodeUnsupportedPath, "params."+name+".path is not a canonical absolute path")
	}
	return DirIdentity{Path: dirPath, Dev: dev, Ino: ino}, nil
}

func parseUintParam(raw json.RawMessage) (uint64, error) {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return 0, fmt.Errorf("empty")
	}
	text := string(raw)
	if raw[0] == '"' {
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			return 0, err
		}
		text = value
	}
	if text == "" {
		return 0, fmt.Errorf("empty")
	}
	for _, b := range text {
		if b < '0' || b > '9' {
			return 0, fmt.Errorf("not decimal")
		}
	}
	return strconv.ParseUint(text, 10, 64)
}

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

// Handle parses raw params and computes the session summary.
func Handle(ctx context.Context, rawParams json.RawMessage) (Summary, error) {
	request, err := ParseParams(rawParams)
	if err != nil {
		return Summary{}, err
	}
	return ReadSummary(ctx, request)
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

func ReadSummary(ctx context.Context, request Request) (Summary, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if !filebind.PlatformSupported {
		return Summary{}, protocol.NewError(CodeUnsupportedPlatform, "session.summary is not supported on this platform")
	}
	if !validCanonicalPath(request.Path) {
		return Summary{}, protocol.NewError(CodeUnsupportedPath, "params.path is not a canonical absolute path")
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	handle, err := filebind.OpenRegular(request.Path)
	if err != nil {
		return Summary{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("open failed: %v", err))
	}
	defer handle.Close()

	initial, err := assertSessionBinding(ctx, request, handle)
	if err != nil {
		return Summary{}, err
	}
	if request.Size > MaxFileBytes || initial.Size > MaxFileBytes {
		return Summary{}, protocol.NewError(CodeUnsupportedFileSize, fmt.Sprintf("file exceeds %d bytes", MaxFileBytes))
	}

	var data []byte
	position := int64(0)
	for position < request.Size {
		if err := ctxError(ctx); err != nil {
			return Summary{}, err
		}
		chunkSize := int64(sessionReadChunkBytes)
		if remaining := request.Size - position; remaining < chunkSize {
			chunkSize = remaining
		}
		buffer := make([]byte, chunkSize)
		n, readErr := handle.ReadAt(buffer, position)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return Summary{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("read failed: %v", readErr))
		}
		if n > 0 {
			data = append(data, buffer[:n]...)
			position += int64(n)
		}
		if n == 0 {
			break
		}
	}
	sizeMismatch := int64(len(data)) != request.Size || initial.Size != request.Size
	if len(data) > 0 && data[len(data)-1] != '\n' {
		return Summary{}, protocol.NewError(CodeUnsupportedFileTail, "file does not end with LF")
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}

	parsed, err := summarizeBytes(ctx, data)
	if err != nil {
		return Summary{}, err
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	final, err := assertSessionBinding(ctx, request, handle)
	if err != nil {
		return Summary{}, err
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	if !filebind.SameSnapshot(initial, final) || sizeMismatch {
		return Summary{}, protocol.NewError(CodeUnsupportedFileChange, "file changed while it was being read")
	}
	summary := Summary{
		HasUserMessage:       parsed.hasUserMessage,
		FirstUserMessage:     parsed.firstUserMessage,
		LastAssistantMessage: sessioncore.PublicAssistantMessage(parsed.lastAssistantContent),
		LastTurnStatus:       parsed.lastTurnStatus,
		EventCount:           parsed.eventCount,
		FirstTime:            parsed.firstTime,
		LastTime:             parsed.lastTime,
		Dev:                  strconv.FormatUint(final.Dev, 10),
		Ino:                  strconv.FormatUint(final.Ino, 10),
		Size:                 strconv.FormatInt(final.Size, 10),
		Mtime:                strconv.FormatInt(final.ModifiedAt, 10),
		Ctime:                strconv.FormatInt(final.ChangedAt, 10),
	}
	return summary, nil
}

func assertSessionBinding(ctx context.Context, request Request, handle *os.File) (filebind.Snapshot, error) {
	if err := ctxError(ctx); err != nil {
		return filebind.Snapshot{}, err
	}
	descriptorInfo, err := handle.Stat()
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("fstat failed: %v", err))
	}
	descriptor, err := filebind.SnapshotFromInfo(descriptorInfo)
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("fstat snapshot failed: %v", err))
	}
	if !descriptorInfo.Mode().IsRegular() || descriptor.Links != 1 {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "session file is not a single-link regular file")
	}
	for _, identity := range []DirIdentity{request.Workspace, request.Global, request.GlobalSessions, request.Sessions} {
		if err := assertDirectoryIdentity(ctx, identity); err != nil {
			return filebind.Snapshot{}, err
		}
	}
	if err := ctxError(ctx); err != nil {
		return filebind.Snapshot{}, err
	}
	pathInfo, err := os.Lstat(request.Path)
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat failed: %v", err))
	}
	if pathInfo.Mode()&os.ModeSymlink != 0 || !pathInfo.Mode().IsRegular() {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "path is not a regular file")
	}
	pathSnapshot, err := filebind.SnapshotFromInfo(pathInfo)
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("lstat snapshot failed: %v", err))
	}
	if pathSnapshot.Links != 1 || pathSnapshot.Dev != descriptor.Dev || pathSnapshot.Ino != descriptor.Ino {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "descriptor and path identity differ")
	}
	if err := ctxError(ctx); err != nil {
		return filebind.Snapshot{}, err
	}
	canonical, err := filebind.CanonicalPathForFile(request.Path, handle)
	if err != nil {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("realpath failed: %v", err))
	}
	if canonical != request.Path {
		return filebind.Snapshot{}, protocol.NewError(CodeUnsupportedFileBinding, "path is not its canonical path")
	}
	return descriptor, nil
}

func assertDirectoryIdentity(ctx context.Context, identity DirIdentity) error {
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
	canonical, err := filebind.CanonicalPathForDir(identity.Path)
	if err != nil {
		return protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("realpath directory failed: %v", err))
	}
	if canonical != identity.Path {
		return protocol.NewError(CodeUnsupportedFileBinding, "session storage directory is not canonical")
	}
	return nil
}
