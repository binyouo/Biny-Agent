package sessionfile

import (
	"bytes"
	"encoding/json"
	pathpkg "path"
	"strconv"
	"strings"

	"github.com/binyouo/Biny-Agent/server-go/internal/filebind"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

// DirIdentity is one canonical directory identity sent by TypeScript from
// SessionStorageLocation (workspace, global, globalSessions, sessions).
type DirIdentity struct {
	Path string
	Dev  uint64
	Ino  uint64
}

// Request is a validated session file request.
type Request struct {
	Path           string
	Size           int64
	Workspace      DirIdentity
	Global         DirIdentity
	GlobalSessions DirIdentity
	Sessions       DirIdentity
}

// ParseParams validates the path, size and directory identity fields shared by
// session.summary and session.messages. method is only used in the platform
// refusal message.
func ParseParams(raw json.RawMessage, method string) (Request, error) {
	return ParseParamsWith(raw, method, nil)
}

// ParseParamsWith parses the shared fields and then calls parseExtra before the
// platform, lone-surrogate and path checks so method-specific invalid_request
// fields are rejected in the same phase as the shared ones.
func ParseParamsWith(raw json.RawMessage, method string, parseExtra func(map[string]json.RawMessage) error) (Request, error) {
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
	size, err := ParseDecimalParam(fields, "size", 0, 9007199254740991)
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

	if parseExtra != nil {
		if err := parseExtra(fields); err != nil {
			return Request{}, err
		}
	}
	if !filebind.PlatformSupported {
		return Request{}, protocol.NewError(CodeUnsupportedPlatform, method+" is not supported on this platform")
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

// ParseDecimalParam parses one unsigned decimal integer request field.
func ParseDecimalParam(fields map[string]json.RawMessage, name string, minimum, maximum int64) (int64, error) {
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
