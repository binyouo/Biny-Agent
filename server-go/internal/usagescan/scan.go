// Package usagescan extracts usage contributions from session JSONL bytes.
package usagescan

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"
)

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
func Scan(content []byte) Result {
	result, _ := ScanContext(context.Background(), content)
	return result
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
	for lineStart < len(content) {
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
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
		parsed, ok := parseJSON(text)
		if !ok {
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
