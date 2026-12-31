// Package usagescan extracts usage contributions from session JSONL bytes.
package usagescan

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

// maxGoNestingDepth matches encoding/json's maxNestingDepth.
const maxGoNestingDepth = 10000

// resultUsageWrapperDepth is the net number of extra nesting levels the
// response adds around a usage object compared with its session line: the
// response envelope, result object, contributions array, contribution object,
// and usage array (5 containers) replace the single event object (1), net +4.
const resultUsageWrapperDepth = 4

// MaxLineNestingDepth is the deepest session line the scanner accepts. Leaving
// room for the result wrapper guarantees an accepted usage object can still be
// encoded into a response without hitting encoding/json's nesting limit.
const MaxLineNestingDepth = maxGoNestingDepth - resultUsageWrapperDepth

var (
	markerLower = []byte(`"usage":`)
	markerUpper = []byte(`Usage":`)
)

// Contribution is one event's usage entries in file order.
type Contribution struct {
	EventID string `json:"eventId,omitempty"`
	Usage   []any  `json:"usage"`
}

// Result is the scan result for one session file.
type Result struct {
	Contributions []Contribution `json:"contributions"`
	InvalidLines  int            `json:"invalidLines"`
}

// Scan runs ScanContext with a background context.
func Scan(content []byte) (Result, error) {
	return ScanContext(context.Background(), content)
}

// ScanContext scans content line by line, checking ctx between lines so long
// files can be cancelled by a client deadline or cancel request.
func ScanContext(ctx context.Context, content []byte) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	result := Result{Contributions: make([]Contribution, 0)}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}

	lineStart := 0
	lineNumber := 0
	for lineStart < len(content) {
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		lineNumber++
		lineEnd := bytes.IndexByte(content[lineStart:], '\n')
		var line []byte
		if lineEnd < 0 {
			line = content[lineStart:]
			lineStart = len(content)
		} else {
			line = content[lineStart : lineStart+lineEnd]
			lineStart += lineEnd + 1
		}
		if !bytes.Contains(line, markerLower) && !bytes.Contains(line, markerUpper) {
			continue
		}

		text := decodeUTF8(line)
		analysis := analyzeJSON(text)
		if !analysis.valid {
			result.InvalidLines++
			continue
		}
		if analysis.loneSurrogate {
			return Result{}, protocol.NewError(
				protocol.CodeUnsupportedLoneSurrogate,
				fmt.Sprintf("line %d contains an unpaired surrogate escape", lineNumber),
			)
		}
		if analysis.maxDepth > MaxLineNestingDepth {
			return Result{}, protocol.NewError(
				protocol.CodeUnsupportedNestingDepth,
				fmt.Sprintf("line %d exceeds the JSON nesting depth limit of %d", lineNumber, MaxLineNestingDepth),
			)
		}

		parsed, ok := parseJSON(text)
		if !ok {
			// analyzeJSON already validated the syntax; keep this defensive
			// path consistent with damaged lines if the two ever disagree.
			result.InvalidLines++
			continue
		}
		if contribution, ok := contributionOf(parsed); ok {
			result.Contributions = append(result.Contributions, contribution)
		}
	}
	return result, nil
}

func parseJSON(text string) (any, bool) {
	decoder := json.NewDecoder(strings.NewReader(text))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, false
	}
	return value, true
}

func contributionOf(parsed any) (Contribution, bool) {
	event, ok := parsed.(map[string]any)
	if !ok {
		return Contribution{}, false
	}
	usage := make([]any, 0)
	eventType, _ := event["type"].(string)

	if eventType == "assistant_message" {
		if entry, ok := event["usage"].(map[string]any); ok {
			usage = append(usage, entry)
		}
	}
	if eventType == "user_message" {
		if entries, ok := event["preparationUsage"].([]any); ok {
			for _, entry := range entries {
				if usageEntry, ok := entry.(map[string]any); ok {
					usage = append(usage, usageEntry)
				}
			}
		}
	}
	if entries, ok := event["relatedUsage"].([]any); ok {
		for _, entry := range entries {
			if usageEntry, ok := entry.(map[string]any); ok {
				usage = append(usage, usageEntry)
			}
		}
	}
	if len(usage) == 0 {
		return Contribution{}, false
	}

	contribution := Contribution{Usage: usage}
	if runtime, ok := event["runtime"].(map[string]any); ok {
		if eventID, ok := runtime["eventId"].(string); ok && eventID != "" {
			contribution.EventID = eventID
		}
	}
	return contribution, true
}

type jsonAnalysis struct {
	valid         bool
	maxDepth      int
	loneSurrogate bool
}

// analyzeJSON validates the JSON grammar iteratively, counts object/array
// nesting depth without relying on encoding/json error text, and scans every
// JSON string (keys and values) for unpaired surrogate escapes.
func analyzeJSON(text string) jsonAnalysis {
	i := 0
	n := len(text)
	stack := make([]byte, 0, 16)
	needValue := true
	analysis := jsonAnalysis{}

	skipSpace := func() {
		for i < n && isJSONSpace(text[i]) {
			i++
		}
	}

	for {
		if needValue {
			skipSpace()
			if i >= n {
				return analysis
			}
			switch text[i] {
			case '{':
				i++
				stack = append(stack, '{')
				if len(stack) > analysis.maxDepth {
					analysis.maxDepth = len(stack)
				}
				skipSpace()
				if i < n && text[i] == '}' {
					i++
					stack = stack[:len(stack)-1]
					needValue = false
					continue
				}
				next, ok, lone := scanJSONString(text, i)
				if !ok {
					return analysis
				}
				i = next
				analysis.loneSurrogate = analysis.loneSurrogate || lone
				skipSpace()
				if i >= n || text[i] != ':' {
					return analysis
				}
				i++
				needValue = true
			case '[':
				i++
				stack = append(stack, '[')
				if len(stack) > analysis.maxDepth {
					analysis.maxDepth = len(stack)
				}
				skipSpace()
				if i < n && text[i] == ']' {
					i++
					stack = stack[:len(stack)-1]
					needValue = false
					continue
				}
				needValue = true
			case '"':
				next, ok, lone := scanJSONString(text, i)
				if !ok {
					return analysis
				}
				i = next
				analysis.loneSurrogate = analysis.loneSurrogate || lone
				needValue = false
			case 't':
				if !strings.HasPrefix(text[i:], "true") {
					return analysis
				}
				i += 4
				needValue = false
			case 'f':
				if !strings.HasPrefix(text[i:], "false") {
					return analysis
				}
				i += 5
				needValue = false
			case 'n':
				if !strings.HasPrefix(text[i:], "null") {
					return analysis
				}
				i += 4
				needValue = false
			default:
				if text[i] != '-' && (text[i] < '0' || text[i] > '9') {
					return analysis
				}
				next, ok := scanJSONNumber(text, i)
				if !ok {
					return analysis
				}
				i = next
				needValue = false
			}
			continue
		}

		skipSpace()
		if len(stack) == 0 {
			analysis.valid = i == n
			return analysis
		}
		if i >= n {
			return analysis
		}
		top := stack[len(stack)-1]
		if top == '[' {
			switch text[i] {
			case ',':
				i++
				needValue = true
			case ']':
				i++
				stack = stack[:len(stack)-1]
			default:
				return analysis
			}
			continue
		}
		switch text[i] {
		case ',':
			i++
			skipSpace()
			if i >= n {
				return analysis
			}
			next, ok, lone := scanJSONString(text, i)
			if !ok {
				return analysis
			}
			i = next
			analysis.loneSurrogate = analysis.loneSurrogate || lone
			skipSpace()
			if i >= n || text[i] != ':' {
				return analysis
			}
			i++
			needValue = true
		case '}':
			i++
			stack = stack[:len(stack)-1]
		default:
			return analysis
		}
	}
}

func isJSONSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\n' || c == '\r'
}

func scanJSONString(text string, start int) (int, bool, bool) {
	if start >= len(text) || text[start] != '"' {
		return start, false, false
	}
	i := start + 1
	lone := false
	for i < len(text) {
		c := text[i]
		if c == '"' {
			return i + 1, true, lone
		}
		if c == '\\' {
			i++
			if i >= len(text) {
				return i, false, lone
			}
			switch text[i] {
			case '"', '\\', '/', 'b', 'f', 'n', 'r', 't':
				i++
			case 'u':
				code, ok := parseHex4(text, i+1)
				if !ok {
					return i, false, lone
				}
				i += 5
				if code >= 0xD800 && code <= 0xDBFF {
					// A high surrogate must be immediately followed by a \u
					// escape for a low surrogate in the same string.
					if i+1 < len(text) && text[i] == '\\' && text[i+1] == 'u' {
						low, ok := parseHex4(text, i+2)
						if ok && low >= 0xDC00 && low <= 0xDFFF {
							i += 6
							continue
						}
					}
					lone = true
				} else if code >= 0xDC00 && code <= 0xDFFF {
					lone = true
				}
			default:
				return i, false, lone
			}
			continue
		}
		if c < 0x20 {
			return i, false, lone
		}
		i++
	}
	return i, false, lone
}

func parseHex4(text string, start int) (uint16, bool) {
	if start+4 > len(text) {
		return 0, false
	}
	var value uint16
	for j := 0; j < 4; j++ {
		c := text[start+j]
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

func scanJSONNumber(text string, start int) (int, bool) {
	i := start
	n := len(text)
	if i < n && text[i] == '-' {
		i++
	}
	if i >= n {
		return i, false
	}
	if text[i] == '0' {
		i++
	} else if text[i] >= '1' && text[i] <= '9' {
		i++
		for i < n && text[i] >= '0' && text[i] <= '9' {
			i++
		}
	} else {
		return i, false
	}
	if i < n && text[i] == '.' {
		i++
		if i >= n || text[i] < '0' || text[i] > '9' {
			return i, false
		}
		for i < n && text[i] >= '0' && text[i] <= '9' {
			i++
		}
	}
	if i < n && (text[i] == 'e' || text[i] == 'E') {
		i++
		if i < n && (text[i] == '+' || text[i] == '-') {
			i++
		}
		if i >= n || text[i] < '0' || text[i] > '9' {
			return i, false
		}
		for i < n && text[i] >= '0' && text[i] <= '9' {
			i++
		}
	}
	return i, true
}

// decodeUTF8 matches WHATWG UTF-8 decoding with U+FFFD replacement so an
// invalid sequence is replaced as a maximal subpart, like Buffer.toString.
func decodeUTF8(input []byte) string {
	if utf8.Valid(input) {
		return string(input)
	}
	var out strings.Builder
	out.Grow(len(input) + 8)
	needed := 0
	var codePoint rune
	lower, upper := byte(0x80), byte(0xBF)

	for i := 0; i < len(input); i++ {
		b := input[i]
		if needed == 0 {
			switch {
			case b <= 0x7F:
				out.WriteByte(b)
			case b >= 0xC2 && b <= 0xDF:
				needed = 1
				codePoint = rune(b & 0x1F)
				lower, upper = 0x80, 0xBF
			case b >= 0xE0 && b <= 0xEF:
				needed = 2
				codePoint = rune(b & 0x0F)
				lower, upper = 0x80, 0xBF
				if b == 0xE0 {
					lower = 0xA0
				}
				if b == 0xED {
					upper = 0x9F
				}
			case b >= 0xF0 && b <= 0xF4:
				needed = 3
				codePoint = rune(b & 0x07)
				lower, upper = 0x80, 0xBF
				if b == 0xF0 {
					lower = 0x90
				}
				if b == 0xF4 {
					upper = 0x8F
				}
			default:
				out.WriteRune(utf8.RuneError)
			}
			continue
		}

		if b < lower || b > upper {
			needed = 0
			codePoint = 0
			lower, upper = 0x80, 0xBF
			out.WriteRune(utf8.RuneError)
			i-- // reconsume this byte as a new sequence
			continue
		}
		lower, upper = 0x80, 0xBF
		codePoint = (codePoint << 6) | rune(b&0x3F)
		needed--
		if needed == 0 {
			out.WriteRune(codePoint)
			codePoint = 0
		}
	}
	if needed != 0 {
		out.WriteRune(utf8.RuneError)
	}
	return out.String()
}
