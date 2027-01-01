package sessionsummary

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	pathpkg "path"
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
	rawPath, path, err := parseStringField(fields, "path", "params.path")
	if err != nil {
		return Request{}, err
	}
	size, err := parseDecimalParam(fields, "size", 0, 9007199254740991)
	if err != nil {
		return Request{}, err
	}
	rawDirectories, ok := fields["directories"]
	if !ok {
		return Request{}, protocol.InvalidRequest("params.directories is required")
	}
	rawDirectories = bytes.TrimSpace(rawDirectories)
	if len(rawDirectories) == 0 || rawDirectories[0] != '{' {
		return Request{}, protocol.InvalidRequest("params.directories must be an object")
	}
	var directories map[string]json.RawMessage
	if err := json.Unmarshal(rawDirectories, &directories); err != nil || directories == nil {
		return Request{}, protocol.InvalidRequest("params.directories must be an object")
	}
	workspace, rawWorkspace, err := parseDirIdentity(directories, "workspace", "params.directories.workspace")
	if err != nil {
		return Request{}, err
	}
	global, rawGlobal, err := parseDirIdentity(directories, "global", "params.directories.global")
	if err != nil {
		return Request{}, err
	}
	globalSessions, rawGlobalSessions, err := parseDirIdentity(directories, "globalSessions", "params.directories.globalSessions")
	if err != nil {
		return Request{}, err
	}
	sessions, rawSessions, err := parseDirIdentity(directories, "sessions", "params.directories.sessions")
	if err != nil {
		return Request{}, err
	}

	if !filebind.PlatformSupported {
		return Request{}, protocol.NewError(CodeUnsupportedPlatform, "session.summary is not supported on this platform")
	}
	for _, token := range [][]byte{rawPath, rawWorkspace, rawGlobal, rawGlobalSessions, rawSessions} {
		if hasLoneSurrogate(token) {
			return Request{}, protocol.NewError(CodeUnsupportedLoneSurrogate, "a path contains a lone surrogate")
		}
	}
	paths := []string{path, workspace.Path, global.Path, globalSessions.Path, sessions.Path}
	for _, value := range paths {
		if !validCanonicalPath(value) {
			return Request{}, protocol.NewError(CodeUnsupportedPath, "a path is not a canonical absolute path")
		}
	}
	if !validSessionPathRelation(path, global.Path, globalSessions.Path, sessions.Path) {
		return Request{}, protocol.NewError(CodeUnsupportedPath, "session storage paths are not related as required")
	}
	return Request{
		Path: path, Size: size,
		Workspace: workspace, Global: global,
		GlobalSessions: globalSessions, Sessions: sessions,
	}, nil
}

func parseStringField(fields map[string]json.RawMessage, name, label string) ([]byte, string, error) {
	raw, ok := fields[name]
	if !ok {
		return nil, "", protocol.InvalidRequest(label + " is required")
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return nil, "", protocol.InvalidRequest(label + " must be a string")
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, "", protocol.InvalidRequest(label + " must be a string")
	}
	return raw, value, nil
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

func parseDirIdentity(fields map[string]json.RawMessage, name, label string) (DirIdentity, []byte, error) {
	raw, ok := fields[name]
	if !ok {
		return DirIdentity{}, nil, protocol.InvalidRequest(label + " is required")
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '{' {
		return DirIdentity{}, nil, protocol.InvalidRequest(label + " must be an object")
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil || object == nil {
		return DirIdentity{}, nil, protocol.InvalidRequest(label + " must be an object")
	}
	rawPath, dirPath, err := parseStringField(object, "path", label+".path")
	if err != nil {
		return DirIdentity{}, nil, err
	}
	dev, err := parseUintStringField(object, "dev", label+".dev")
	if err != nil {
		return DirIdentity{}, nil, err
	}
	ino, err := parseUintStringField(object, "ino", label+".ino")
	if err != nil {
		return DirIdentity{}, nil, err
	}
	return DirIdentity{Path: dirPath, Dev: dev, Ino: ino}, rawPath, nil
}

func parseUintStringField(fields map[string]json.RawMessage, name, label string) (uint64, error) {
	raw, ok := fields[name]
	if !ok {
		return 0, protocol.InvalidRequest(label + " is required")
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return 0, protocol.InvalidRequest(label + " must be a decimal unsigned integer string")
	}
	var text string
	if err := json.Unmarshal(raw, &text); err != nil {
		return 0, protocol.InvalidRequest(label + " must be a decimal unsigned integer string")
	}
	if text == "" || (len(text) > 1 && text[0] == '0') {
		return 0, protocol.InvalidRequest(label + " must be a decimal unsigned integer string")
	}
	for _, b := range text {
		if b < '0' || b > '9' {
			return 0, protocol.InvalidRequest(label + " must be a decimal unsigned integer string")
		}
	}
	value, err := strconv.ParseUint(text, 10, 64)
	if err != nil {
		return 0, protocol.InvalidRequest(label + " is out of range")
	}
	return value, nil
}

func validSessionPathRelation(path, global, globalSessions, sessions string) bool {
	if globalSessions != pathpkg.Join(global, "sessions") {
		return false
	}
	if pathpkg.Dir(sessions) != globalSessions || sessions == globalSessions {
		return false
	}
	if pathpkg.Dir(path) != sessions {
		return false
	}
	name := pathpkg.Base(path)
	return len(name) > len(".jsonl") && strings.HasSuffix(name, ".jsonl") && !strings.Contains(name, "\\")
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
	return readSummaryWithHook(ctx, request, nil)
}

func readSummaryWithHook(ctx context.Context, request Request, hook lineHook) (Summary, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if !filebind.PlatformSupported {
		return Summary{}, protocol.NewError(CodeUnsupportedPlatform, "session.summary is not supported on this platform")
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	if err := assertDirectories(ctx, request); err != nil {
		return Summary{}, err
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	handle, err := filebind.OpenRegular(request.Path)
	if err != nil {
		return Summary{}, protocol.NewError(CodeUnsupportedFileAccess, fmt.Sprintf("open failed: %v", err))
	}
	defer handle.Close()
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	initial, err := assertFileBinding(ctx, request.Path, handle)
	if err != nil {
		return Summary{}, err
	}
	if request.Size > MaxFileBytes {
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
	shortRead := int64(len(data)) < request.Size
	var parsed parsedSummary
	if !shortRead {
		if request.Size > 0 && data[len(data)-1] != '\n' {
			return Summary{}, protocol.NewError(CodeUnsupportedFileTail, "file does not end with LF")
		}
		if err := ctxError(ctx); err != nil {
			return Summary{}, err
		}
		parsed, err = summarizeBytesWithHook(ctx, data, hook)
		if err != nil {
			return Summary{}, err
		}
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	if err := assertDirectories(ctx, request); err != nil {
		return Summary{}, err
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	final, err := assertFileBinding(ctx, request.Path, handle)
	if err != nil {
		return Summary{}, err
	}
	if err := ctxError(ctx); err != nil {
		return Summary{}, err
	}
	if shortRead || !filebind.SameSnapshot(initial, final) || final.Size != request.Size {
		return Summary{}, protocol.NewError(CodeUnsupportedFileChange, "file changed while it was being read")
	}
	return Summary{
		HasUserMessage:       parsed.hasUserMessage,
		FirstUserMessage:     parsed.firstUserMessage,
		LastAssistantMessage: sessioncorePublicAssistant(parsed.lastAssistantContent),
		LastTurnStatus:       parsed.lastTurnStatus,
		EventCount:           parsed.eventCount,
		FirstTime:            parsed.firstTime,
		LastTime:             parsed.lastTime,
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

func sessioncorePublicAssistant(content string) string {
	return sessioncore.PublicAssistantMessage(content)
}
