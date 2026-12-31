// Package readpagetest loads and builds read.page contract fixtures from
// tests/fixtures/go-contract/read-page for Go tests. It is test support only
// and is not imported by the production server.
package readpagetest

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type ContentPart struct {
	Text   *string      `json:"text"`
	Base64 *string      `json:"base64"`
	Repeat *ContentPart `json:"repeat"`
	Count  int          `json:"count"`
}

type FileSpec struct {
	Kind    string        `json:"kind"`
	Name    string        `json:"name"`
	Mode    *uint32       `json:"mode"`
	Content []ContentPart `json:"content"`
}

type ParamsSpec struct {
	StartLine json.RawMessage `json:"startLine"`
	LineCount json.RawMessage `json:"lineCount"`
}

type Change struct {
	AtLine int    `json:"atLine"`
	Action string `json:"action"`
}

type ExpectedError struct {
	Code    *string `json:"code"`
	Message string  `json:"message"`
}

type Expected struct {
	Content       *string        `json:"content"`
	ContentBytes  *int           `json:"contentBytes"`
	ContentSHA256 *string        `json:"contentSha256"`
	Lines         int            `json:"lines"`
	HasMore       bool           `json:"hasMore"`
	Error         *ExpectedError `json:"error"`
}

// Case is one fixture file, preserving path as raw JSON so lone surrogate
// escapes survive.
type Case struct {
	Name        string          `json:"name"`
	File        FileSpec        `json:"file"`
	Path        json.RawMessage `json:"path"`
	WithoutBase bool            `json:"withoutBase"`
	Params      ParamsSpec      `json:"params"`
	Change      *Change         `json:"change"`
	Requires    []string        `json:"requires"`
	Expected    Expected        `json:"expected"`
	GoError     string          `json:"goError"`
}

// LoadDir enumerates *.json in dir. Missing directories and empty directories
// are errors, matching README.txt section 1.
func LoadDir(dir string) ([]Case, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") {
			names = append(names, entry.Name())
		}
	}
	if len(names) == 0 {
		return nil, fmt.Errorf("no *.json fixtures in %s", dir)
	}
	sort.Strings(names)
	cases := make([]Case, 0, len(names))
	for _, name := range names {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return nil, err
		}
		var contract Case
		if err := json.Unmarshal(raw, &contract); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		cases = append(cases, contract)
	}
	return cases, nil
}

// Prepared is a built fixture and its raw request params.
type Prepared struct {
	Base           string
	RequestPath    string
	RequestPathRaw []byte
	ParamsRaw      []byte
}

// Prepare creates the fixture file under base and builds the raw params JSON.
func Prepare(base string, contract Case) (Prepared, error) {
	name := contract.File.Name
	if name == "" {
		name = "file.txt"
	}
	at := func(segments ...string) string {
		return filepath.Join(append([]string{base}, segments...)...)
	}
	switch contract.File.Kind {
	case "regular":
		if err := writeFileWithContent(at(name), contract.File.Content); err != nil {
			return Prepared{}, err
		}
	case "hard-link":
		if err := writeFileWithContent(at("target.txt"), contract.File.Content); err != nil {
			return Prepared{}, err
		}
		if err := os.Link(at("target.txt"), at("file.txt")); err != nil {
			return Prepared{}, err
		}
	case "symlink":
		if err := writeFileWithContent(at("target.txt"), contract.File.Content); err != nil {
			return Prepared{}, err
		}
		if err := os.Symlink("target.txt", at("file.txt")); err != nil {
			return Prepared{}, err
		}
	case "parent-symlink":
		if err := os.Mkdir(at("real"), 0o755); err != nil {
			return Prepared{}, err
		}
		if err := writeFileWithContent(at("real", "file.txt"), contract.File.Content); err != nil {
			return Prepared{}, err
		}
		if err := os.Symlink("real", at("dir")); err != nil {
			return Prepared{}, err
		}
	case "fifo":
		if err := makeFIFO(at("file.txt")); err != nil {
			return Prepared{}, err
		}
	case "directory":
		if err := os.Mkdir(at("file.txt"), 0o755); err != nil {
			return Prepared{}, err
		}
	case "missing":
	default:
		return Prepared{}, fmt.Errorf("unknown file kind %q", contract.File.Kind)
	}
	if contract.File.Mode != nil {
		if err := os.Chmod(at(name), os.FileMode(*contract.File.Mode)); err != nil {
			return Prepared{}, err
		}
	}

	defaultRelative := "file.txt"
	if contract.File.Kind == "parent-symlink" {
		defaultRelative = "dir/file.txt"
	}
	rawRelative := bytes.TrimSpace(contract.Path)
	if len(rawRelative) == 0 {
		encoded, err := json.Marshal(defaultRelative)
		if err != nil {
			return Prepared{}, err
		}
		rawRelative = encoded
	}
	if len(rawRelative) < 2 || rawRelative[0] != '"' || rawRelative[len(rawRelative)-1] != '"' {
		return Prepared{}, fmt.Errorf("path is not a JSON string: %s", rawRelative)
	}

	var rawRequest []byte
	if contract.WithoutBase {
		rawRequest = append([]byte(nil), rawRelative...)
	} else {
		baseJSON, err := json.Marshal(base + "/")
		if err != nil {
			return Prepared{}, err
		}
		// Keep the fixture path's raw escape bytes intact; only prepend base.
		rawRequest = make([]byte, 0, len(baseJSON)-2+len(rawRelative)+1)
		rawRequest = append(rawRequest, '"')
		rawRequest = append(rawRequest, baseJSON[1:len(baseJSON)-1]...)
		rawRequest = append(rawRequest, rawRelative[1:len(rawRelative)-1]...)
		rawRequest = append(rawRequest, '"')
	}

	var requestPath string
	if err := json.Unmarshal(rawRequest, &requestPath); err != nil {
		return Prepared{}, err
	}

	startLine := bytes.TrimSpace(contract.Params.StartLine)
	lineCount := bytes.TrimSpace(contract.Params.LineCount)
	if len(startLine) == 0 || len(lineCount) == 0 {
		return Prepared{}, fmt.Errorf("fixture params must include startLine and lineCount")
	}
	var params bytes.Buffer
	params.WriteString(`{"path":`)
	params.Write(rawRequest)
	params.WriteString(`,"startLine":`)
	params.Write(startLine)
	params.WriteString(`,"lineCount":`)
	params.Write(lineCount)
	params.WriteString(`}`)

	return Prepared{
		Base:           base,
		RequestPath:    requestPath,
		RequestPathRaw: rawRequest,
		ParamsRaw:      params.Bytes(),
	}, nil
}

func writeFileWithContent(path string, parts []ContentPart) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o666)
	if err != nil {
		return err
	}
	if err := WriteContent(file, parts); err != nil {
		file.Close()
		return err
	}
	return file.Close()
}

// ContentSize returns the byte length described by content parts without
// materializing repeated parts.
func ContentSize(parts []ContentPart) (int64, error) {
	var total int64
	for _, part := range parts {
		if part.Repeat != nil {
			unit, err := plainPartBytes(*part.Repeat)
			if err != nil {
				return 0, err
			}
			total += int64(len(unit)) * int64(part.Count)
			continue
		}
		value, err := plainPartBytes(part)
		if err != nil {
			return 0, err
		}
		total += int64(len(value))
	}
	return total, nil
}

func plainPartBytes(part ContentPart) ([]byte, error) {
	if part.Text != nil {
		return []byte(*part.Text), nil
	}
	if part.Base64 != nil {
		return base64.StdEncoding.DecodeString(*part.Base64)
	}
	return nil, fmt.Errorf("content part needs text or base64")
}

// Materialize returns the complete content bytes. Used only by small change
// fixtures that need to rewrite the same content.
func Materialize(parts []ContentPart) ([]byte, error) {
	var buffer bytes.Buffer
	if err := WriteContent(&buffer, parts); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

// WriteContent streams content parts to w.
func WriteContent(w io.Writer, parts []ContentPart) error {
	for _, part := range parts {
		if part.Repeat != nil {
			unit, err := plainPartBytes(*part.Repeat)
			if err != nil {
				return err
			}
			if err := writeRepeated(w, unit, part.Count); err != nil {
				return err
			}
			continue
		}
		value, err := plainPartBytes(part)
		if err != nil {
			return err
		}
		if len(value) > 0 {
			if _, err := w.Write(value); err != nil {
				return err
			}
		}
	}
	return nil
}

func writeRepeated(w io.Writer, unit []byte, count int) error {
	if count <= 0 || len(unit) == 0 {
		return nil
	}
	total := int64(len(unit)) * int64(count)
	const blockLimit = 64 * 1024
	block := make([]byte, 0, blockLimit)
	for len(block)+len(unit) <= blockLimit && int64(len(block)+len(unit)) <= total {
		block = append(block, unit...)
	}
	remaining := total
	for remaining > 0 {
		n := int64(len(block))
		if n > remaining {
			n = remaining
		}
		if _, err := w.Write(block[:n]); err != nil {
			return err
		}
		remaining -= n
	}
	return nil
}

// UnmetRequirement probes the current filesystem inside baseDir and returns
// the first required condition that is not met.
func UnmetRequirement(baseDir string, requires []string) (string, error) {
	if len(requires) == 0 {
		return "", nil
	}
	probeDir, err := os.MkdirTemp(baseDir, "probe-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(probeDir)
	if err := os.WriteFile(filepath.Join(probeDir, "Case"), nil, 0o666); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(probeDir, "\u00e9"), nil, 0o666); err != nil {
		return "", err
	}
	met := map[string]bool{
		"caseInsensitive":          fileExists(filepath.Join(probeDir, "case")),
		"normalizationInsensitive": fileExists(filepath.Join(probeDir, "e\u0301")),
		"unprivileged":             os.Geteuid() != 0,
	}
	for _, requirement := range requires {
		if !met[requirement] {
			return requirement, nil
		}
	}
	return "", nil
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
