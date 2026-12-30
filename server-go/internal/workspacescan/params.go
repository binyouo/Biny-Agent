package workspacescan

import (
	"bytes"
	"encoding/json"
	"fmt"
	"path/filepath"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

// Request is a decoded workspace.scan request with root filled in.
type Request struct {
	Root           string
	Ignore         []string
	Limit          int64
	RelativeRoot   string
	GlobIgnoreCase bool
	Glob           *string
	Cursor         *string

	compiledGlob *Glob
}

// Result is the workspace.scan response payload.
type Result struct {
	Files              []string `json:"files"`
	SkippedDirectories []string `json:"skippedDirectories"`
}

// ParseParams validates raw params in the contract order:
// invalid_request, unsupported_lone_surrogate, unsupported_glob.
func ParseParams(raw json.RawMessage) (Request, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return Request{}, protocol.InvalidRequest("params must be a JSON object")
	}

	var req Request

	root, err := requireString(fields, "root")
	if err != nil {
		return Request{}, err
	}
	if !filepath.IsAbs(root) {
		return Request{}, protocol.InvalidRequest("params.root must be an absolute path")
	}
	req.Root = root

	ignore, err := requireStringArray(fields, "ignore")
	if err != nil {
		return Request{}, err
	}
	req.Ignore = ignore

	limit, err := requirePositiveInt(fields, "limit")
	if err != nil {
		return Request{}, err
	}
	req.Limit = limit

	relativeRoot, err := requireString(fields, "relativeRoot")
	if err != nil {
		return Request{}, err
	}
	if relativeRoot == "" {
		return Request{}, protocol.InvalidRequest("params.relativeRoot must be non-empty")
	}
	req.RelativeRoot = relativeRoot

	globIgnoreCase, err := requireBool(fields, "globIgnoreCase")
	if err != nil {
		return Request{}, err
	}
	req.GlobIgnoreCase = globIgnoreCase

	glob, err := optionalString(fields, "glob")
	if err != nil {
		return Request{}, err
	}
	req.Glob = glob

	cursor, err := optionalString(fields, "cursor")
	if err != nil {
		return Request{}, err
	}
	if cursor != nil && *cursor == "" {
		return Request{}, protocol.InvalidRequest("params.cursor must be non-empty")
	}
	req.Cursor = cursor

	if hasLoneSurrogateJSON(raw) {
		return Request{}, protocol.NewError(protocol.CodeUnsupportedLoneSurrogate, "params contain an unpaired surrogate escape")
	}

	if req.Glob != nil {
		glob, err := CompileGlob(*req.Glob, req.GlobIgnoreCase)
		if err != nil {
			return Request{}, protocol.NewError(protocol.CodeUnsupportedGlob, fmt.Sprintf("unsupported glob: %v", err))
		}
		req.compiledGlob = glob
	}

	return req, nil
}

func isNullRaw(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

func requireString(fields map[string]json.RawMessage, name string) (string, error) {
	raw, ok := fields[name]
	if !ok {
		return "", protocol.InvalidRequest(fmt.Sprintf("params.%s is required", name))
	}
	if isNullRaw(raw) {
		return "", protocol.InvalidRequest(fmt.Sprintf("params.%s must be a string", name))
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", protocol.InvalidRequest(fmt.Sprintf("params.%s must be a string", name))
	}
	return value, nil
}

func optionalString(fields map[string]json.RawMessage, name string) (*string, error) {
	raw, ok := fields[name]
	if !ok {
		return nil, nil
	}
	if isNullRaw(raw) {
		return nil, protocol.InvalidRequest(fmt.Sprintf("params.%s must be a string", name))
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, protocol.InvalidRequest(fmt.Sprintf("params.%s must be a string", name))
	}
	return &value, nil
}

func requireStringArray(fields map[string]json.RawMessage, name string) ([]string, error) {
	raw, ok := fields[name]
	if !ok {
		return nil, protocol.InvalidRequest(fmt.Sprintf("params.%s is required", name))
	}
	if isNullRaw(raw) {
		return nil, protocol.InvalidRequest(fmt.Sprintf("params.%s must be an array of strings", name))
	}
	var items []json.RawMessage
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, protocol.InvalidRequest(fmt.Sprintf("params.%s must be an array of strings", name))
	}
	values := make([]string, 0, len(items))
	for _, item := range items {
		if isNullRaw(item) {
			return nil, protocol.InvalidRequest(fmt.Sprintf("params.%s must contain only strings", name))
		}
		var value string
		if err := json.Unmarshal(item, &value); err != nil {
			return nil, protocol.InvalidRequest(fmt.Sprintf("params.%s must contain only strings", name))
		}
		values = append(values, value)
	}
	return values, nil
}

func requirePositiveInt(fields map[string]json.RawMessage, name string) (int64, error) {
	raw, ok := fields[name]
	if !ok {
		return 0, protocol.InvalidRequest(fmt.Sprintf("params.%s is required", name))
	}
	if isNullRaw(raw) {
		return 0, protocol.InvalidRequest(fmt.Sprintf("params.%s must be a positive integer", name))
	}
	var value int64
	if err := json.Unmarshal(raw, &value); err != nil || value <= 0 {
		return 0, protocol.InvalidRequest(fmt.Sprintf("params.%s must be a positive integer", name))
	}
	return value, nil
}

func requireBool(fields map[string]json.RawMessage, name string) (bool, error) {
	raw, ok := fields[name]
	if !ok {
		return false, protocol.InvalidRequest(fmt.Sprintf("params.%s is required", name))
	}
	if isNullRaw(raw) {
		return false, protocol.InvalidRequest(fmt.Sprintf("params.%s must be a boolean", name))
	}
	var value bool
	if err := json.Unmarshal(raw, &value); err != nil {
		return false, protocol.InvalidRequest(fmt.Sprintf("params.%s must be a boolean", name))
	}
	return value, nil
}

// hasLoneSurrogateJSON walks JSON strings lexically so escaped backslashes are
// ordinary text and only real \uD800-\uDFFF escapes are considered.
func hasLoneSurrogateJSON(data []byte) bool {
	for i := 0; i < len(data); {
		if data[i] != '"' {
			i++
			continue
		}
		i++
		for i < len(data) {
			c := data[i]
			if c == '"' {
				i++
				break
			}
			if c == '\\' {
				i++
				if i >= len(data) {
					return false
				}
				switch data[i] {
				case '"', '\\', '/', 'b', 'f', 'n', 'r', 't':
					i++
				case 'u':
					code, ok := parseHex4Bytes(data, i+1)
					if !ok {
						return false
					}
					i += 5
					if code >= 0xD800 && code <= 0xDBFF {
						if i+1 < len(data) && data[i] == '\\' && data[i+1] == 'u' {
							low, ok := parseHex4Bytes(data, i+2)
							if ok && low >= 0xDC00 && low <= 0xDFFF {
								i += 6
								continue
							}
						}
						return true
					}
					if code >= 0xDC00 && code <= 0xDFFF {
						return true
					}
				default:
					i++
				}
				continue
			}
			i++
		}
	}
	return false
}

func parseHex4Bytes(data []byte, start int) (uint16, bool) {
	if start+4 > len(data) {
		return 0, false
	}
	var value uint16
	for j := 0; j < 4; j++ {
		c := data[start+j]
		var digit uint16
		switch {
		case c >= '0' && c <= '9':
			digit = uint16(c - '0')
		case c >= 'a' && c <= 'f':
			digit = uint16(c-'a') + 10
		case c >= 'A' && c <= 'F':
			digit = uint16(c-'A') + 10
		default:
			return 0, false
		}
		value = value<<4 | digit
	}
	return value, true
}
