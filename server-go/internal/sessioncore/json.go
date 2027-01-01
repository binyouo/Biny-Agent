package sessioncore

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"
)

// JSONAnalysis is the result of the iterative JSON grammar scan.
type JSONAnalysis struct {
	Valid          bool
	MaxDepth       int
	LoneSurrogate  bool
	ProtoKey       bool
	NumberNotation bool
}

// analyzeJSON validates the JSON grammar iteratively, counts object/array
// nesting depth without relying on encoding/json error text, scans every JSON
// string (keys and values) for unpaired surrogate escapes, and checks every
// object key, including overwritten duplicates, for the decoded name __proto__,
// and checks number tokens outside strings for unsupported notation.
// AnalyzeJSON scans a complete JSON text without building a value.
func AnalyzeJSON(text string) JSONAnalysis {
	analysis, _ := AnalyzeJSONContext(context.Background(), text)
	return analysis
}

func AnalyzeJSONContext(ctx context.Context, text string) (JSONAnalysis, error) {
	if err := ctx.Err(); err != nil {
		return JSONAnalysis{}, err
	}
	i := 0
	n := len(text)
	stack := make([]byte, 0, 16)
	needValue := true
	analysis := JSONAnalysis{}

	skipSpace := func() error {
		for i < n && isJSONSpace(text[i]) {
			if i&0xFFF == 0 {
				if err := ctx.Err(); err != nil {
					return err
				}
			}
			i++
		}
		return nil
	}

	for {
		if err := ctx.Err(); err != nil {
			return JSONAnalysis{}, err
		}
		if needValue {
			if err := skipSpace(); err != nil {
				return JSONAnalysis{}, err
			}
			if i >= n {
				return analysis, nil
			}
			switch text[i] {
			case '{':
				i++
				stack = append(stack, '{')
				if len(stack) > analysis.MaxDepth {
					analysis.MaxDepth = len(stack)
				}
				if err := skipSpace(); err != nil {
					return JSONAnalysis{}, err
				}
				if i < n && text[i] == '}' {
					i++
					stack = stack[:len(stack)-1]
					needValue = false
					continue
				}
				next, ok, lone, err := scanJSONStringContext(ctx, text, i)
				if err != nil {
					return JSONAnalysis{}, err
				}
				if !ok {
					return analysis, nil
				}
				proto, err := jsonKeyIsProtoContext(ctx, text, i, next)
				if err != nil {
					return JSONAnalysis{}, err
				}
				if proto {
					analysis.ProtoKey = true
				}
				i = next
				analysis.LoneSurrogate = analysis.LoneSurrogate || lone
				if err := skipSpace(); err != nil {
					return JSONAnalysis{}, err
				}
				if i >= n || text[i] != ':' {
					return analysis, nil
				}
				i++
				needValue = true
			case '[':
				i++
				stack = append(stack, '[')
				if len(stack) > analysis.MaxDepth {
					analysis.MaxDepth = len(stack)
				}
				if err := skipSpace(); err != nil {
					return JSONAnalysis{}, err
				}
				if i < n && text[i] == ']' {
					i++
					stack = stack[:len(stack)-1]
					needValue = false
					continue
				}
				needValue = true
			case '"':
				next, ok, lone, err := scanJSONStringContext(ctx, text, i)
				if err != nil {
					return JSONAnalysis{}, err
				}
				if !ok {
					return analysis, nil
				}
				i = next
				analysis.LoneSurrogate = analysis.LoneSurrogate || lone
				needValue = false
			case 't':
				if !strings.HasPrefix(text[i:], "true") {
					return analysis, nil
				}
				i += 4
				needValue = false
			case 'f':
				if !strings.HasPrefix(text[i:], "false") {
					return analysis, nil
				}
				i += 5
				needValue = false
			case 'n':
				if !strings.HasPrefix(text[i:], "null") {
					return analysis, nil
				}
				i += 4
				needValue = false
			default:
				if text[i] != '-' && (text[i] < '0' || text[i] > '9') {
					return analysis, nil
				}
				next, ok, badNotation, err := scanJSONNumberContext(ctx, text, i)
				if err != nil {
					return JSONAnalysis{}, err
				}
				if !ok {
					return analysis, nil
				}
				if badNotation {
					analysis.NumberNotation = true
				}
				i = next
				needValue = false
			}
			continue
		}

		if err := skipSpace(); err != nil {
			return JSONAnalysis{}, err
		}
		if len(stack) == 0 {
			analysis.Valid = i == n
			return analysis, nil
		}
		if i >= n {
			return analysis, nil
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
				return analysis, nil
			}
			continue
		}
		switch text[i] {
		case ',':
			i++
			if err := skipSpace(); err != nil {
				return JSONAnalysis{}, err
			}
			if i >= n {
				return analysis, nil
			}
			next, ok, lone, err := scanJSONStringContext(ctx, text, i)
			if err != nil {
				return JSONAnalysis{}, err
			}
			if !ok {
				return analysis, nil
			}
			proto, err := jsonKeyIsProtoContext(ctx, text, i, next)
			if err != nil {
				return JSONAnalysis{}, err
			}
			if proto {
				analysis.ProtoKey = true
			}
			i = next
			analysis.LoneSurrogate = analysis.LoneSurrogate || lone
			if err := skipSpace(); err != nil {
				return JSONAnalysis{}, err
			}
			if i >= n || text[i] != ':' {
				return analysis, nil
			}
			i++
			needValue = true
		case '}':
			i++
			stack = stack[:len(stack)-1]
		default:
			return analysis, nil
		}
	}
}

func isJSONSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\n' || c == '\r'
}

func scanJSONStringContext(ctx context.Context, text string, start int) (int, bool, bool, error) {
	if start >= len(text) || text[start] != '"' {
		return start, false, false, nil
	}
	i := start + 1
	lone := false
	for i < len(text) {
		if i&0xFFF == 0 {
			if err := ctx.Err(); err != nil {
				return i, false, false, err
			}
		}
		c := text[i]
		if c == '"' {
			return i + 1, true, lone, nil
		}
		if c == '\\' {
			i++
			if i >= len(text) {
				return i, false, lone, nil
			}
			switch text[i] {
			case '"', '\\', '/', 'b', 'f', 'n', 'r', 't':
				i++
			case 'u':
				code, ok := parseHex4(text, i+1)
				if !ok {
					return i, false, lone, nil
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
				return i, false, lone, nil
			}
			continue
		}
		if c < 0x20 {
			return i, false, lone, nil
		}
		i++
	}
	return i, false, lone, nil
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

func jsonKeyIsProtoContext(ctx context.Context, text string, start, end int) (bool, error) {
	const target = "__proto__"
	if end-start < 2 {
		return false, nil
	}
	content := text[start+1 : end-1]
	if len(content) == len(target) && content == target {
		return true, nil
	}
	decoded := make([]byte, 0, len(target))
	for i := 0; i < len(content); {
		if i&0xFFF == 0 {
			if err := ctx.Err(); err != nil {
				return false, err
			}
		}
		c := content[i]
		if c != '\\' {
			if c >= 0x80 || len(decoded) >= len(target) {
				return false, nil
			}
			decoded = append(decoded, c)
			i++
			continue
		}
		i++
		if i >= len(content) {
			return false, nil
		}
		switch content[i] {
		case '"', '\\', '/':
			if len(decoded) >= len(target) {
				return false, nil
			}
			decoded = append(decoded, content[i])
			i++
		case 'b', 'f', 'n', 'r', 't':
			return false, nil
		case 'u':
			code, ok := parseHex4(content, i+1)
			if !ok || code > 0x7f {
				return false, nil
			}
			if len(decoded) >= len(target) {
				return false, nil
			}
			decoded = append(decoded, byte(code))
			i += 5
		default:
			return false, nil
		}
	}
	return string(decoded) == target, nil
}

// jsonKeyIsProto decodes a validated JSON string token and checks whether it
// equals __proto__. It only handles the ASCII target and stops early otherwise.
func jsonKeyIsProto(text string, start, end int) bool {
	const target = "__proto__"
	if end-start < 2 {
		return false
	}
	content := text[start+1 : end-1]
	if len(content) == len(target) && content == target {
		return true
	}
	decoded := make([]byte, 0, len(target))
	for i := 0; i < len(content); {
		c := content[i]
		if c != '\\' {
			if c >= 0x80 || len(decoded) >= len(target) {
				return false
			}
			decoded = append(decoded, c)
			i++
			continue
		}
		i++
		if i >= len(content) {
			return false
		}
		switch content[i] {
		case '"', '\\', '/':
			if len(decoded) >= len(target) {
				return false
			}
			decoded = append(decoded, content[i])
			i++
		case 'b', 'f', 'n', 'r', 't':
			return false
		case 'u':
			code, ok := parseHex4(content, i+1)
			if !ok || code > 0x7f {
				return false
			}
			if len(decoded) >= len(target) {
				return false
			}
			decoded = append(decoded, byte(code))
			i += 5
		default:
			return false
		}
	}
	return string(decoded) == target
}

func scanJSONNumberContext(ctx context.Context, text string, start int) (int, bool, bool, error) {
	i := start
	n := len(text)
	check := func() error {
		if i&0xFFF == 0 {
			return ctx.Err()
		}
		return nil
	}
	if i < n && text[i] == '-' {
		i++
	}
	if i >= n {
		return i, false, false, nil
	}
	mantissaDigits := 0
	if text[i] == '0' {
		i++
		mantissaDigits = 1
	} else if text[i] >= '1' && text[i] <= '9' {
		i++
		mantissaDigits = 1
		for i < n && text[i] >= '0' && text[i] <= '9' {
			if err := check(); err != nil {
				return start, false, false, err
			}
			i++
			mantissaDigits++
		}
	} else {
		return i, false, false, nil
	}
	if i < n && text[i] == '.' {
		i++
		if i >= n || text[i] < '0' || text[i] > '9' {
			return i, false, false, nil
		}
		for i < n && text[i] >= '0' && text[i] <= '9' {
			if err := check(); err != nil {
				return start, false, false, err
			}
			i++
			mantissaDigits++
		}
	}
	badNotation := mantissaDigits > 100
	if i < n && (text[i] == 'e' || text[i] == 'E') {
		i++
		if i < n && (text[i] == '+' || text[i] == '-') {
			i++
		}
		if i >= n || text[i] < '0' || text[i] > '9' {
			return i, false, false, nil
		}
		exponentDigits := 0
		seenNonZero := false
		for i < n && text[i] >= '0' && text[i] <= '9' {
			if err := check(); err != nil {
				return start, false, false, err
			}
			if seenNonZero || text[i] != '0' {
				seenNonZero = true
				exponentDigits++
			}
			i++
		}
		if exponentDigits > 3 {
			badNotation = true
		}
	}
	return i, true, badNotation, nil
}

// decodeUTF8 matches WHATWG UTF-8 decoding with U+FFFD replacement so an
// invalid sequence is replaced as a maximal subpart, like Buffer.toString.
func DecodeUTF8Context(ctx context.Context, input []byte) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if utf8.Valid(input) {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		return string(input), nil
	}
	var out strings.Builder
	out.Grow(len(input) + 8)
	needed := 0
	var codePoint rune
	lower, upper := byte(0x80), byte(0xBF)

	for i := 0; i < len(input); i++ {
		if i&0xFFF == 0 {
			if err := ctx.Err(); err != nil {
				return "", err
			}
		}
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
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return out.String(), nil
}

// ParseJSONValue decodes a validated JSON text into Go values, keeping numbers
// as json.Number so callers can apply exact integer/float rules.
func ParseJSONValue(text string) (any, bool) {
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
