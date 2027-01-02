package searchproject

import (
	"context"
	"sort"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// isJSSpace reports whether r is in the ECMAScript WhiteSpace or LineTerminator
// set, which is what String.prototype.trim and regex \s both use.
func isJSSpace(r rune) bool {
	switch {
	case r >= 0x09 && r <= 0x0D:
		return true
	case r == 0x20, r == 0xA0, r == 0x1680, r == 0x2028, r == 0x2029, r == 0x202F, r == 0x205F, r == 0x3000, r == 0xFEFF:
		return true
	case r >= 0x2000 && r <= 0x200A:
		return true
	default:
		return false
	}
}

// trimJS matches String.prototype.trim: it strips U+FEFF but keeps U+0085.
func trimJS(s string) string {
	return strings.TrimFunc(s, isJSSpace)
}

func inRanges(r rune, ranges []runeRange) bool {
	index := sort.Search(len(ranges), func(i int) bool { return ranges[i].hi >= r })
	return index < len(ranges) && ranges[index].lo <= r
}

func isJSCased(r rune) bool {
	return inRanges(r, jsCasedRanges)
}

func isJSCaseIgnorable(r rune) bool {
	return inRanges(r, jsCaseIgnorableRanges)
}

// toLowerJS matches JavaScript String.prototype.toLowerCase (Unicode default
// case conversion): full single-code-point mappings, U+0130 -> i + U+0307,
// and the context-sensitive Greek final sigma rule.
func toLowerJS(s string) string {
	lowered, _ := toLowerJSContext(context.Background(), s)
	return lowered
}

func toLowerJSContext(ctx context.Context, s string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if s == "" {
		return "", nil
	}
	runes := []rune(s)
	var builder strings.Builder
	builder.Grow(len(s))
	for i, r := range runes {
		if i&0xFFF == 0 {
			if err := ctx.Err(); err != nil {
				return "", err
			}
		}
		switch r {
		case 0x0130:
			builder.WriteString("i\u0307")
		case 0x03A3:
			if isFinalSigma(runes, i) {
				builder.WriteRune(0x03C2)
			} else {
				builder.WriteRune(0x03C3)
			}
		default:
			if mapped, ok := jsLowerMap[r]; ok {
				builder.WriteRune(mapped)
			} else {
				builder.WriteRune(r)
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return builder.String(), nil
}

// isFinalSigma implements the Unicode Final_Sigma condition for U+03A3.
func isFinalSigma(runes []rune, index int) bool {
	preceded := false
	for i := index - 1; i >= 0; i-- {
		if isJSCaseIgnorable(runes[i]) {
			continue
		}
		preceded = isJSCased(runes[i])
		break
	}
	if !preceded {
		return false
	}
	for i := index + 1; i < len(runes); i++ {
		if isJSCaseIgnorable(runes[i]) {
			continue
		}
		return !isJSCased(runes[i])
	}
	return true
}

// tokenizeMemoryText mirrors tokenizeMemoryText in memoryFormat.ts for a
// valid string without lone surrogates. Regex classes match UTF-16 code units,
// so matching runs over the encoded code units keeps supplementary characters
// as two non-matching units, like the un-flagged JS regexes.
func tokenizeMemoryText(value string, maxTokens int) []string {
	tokens, _ := tokenizeMemoryTextContext(context.Background(), value, maxTokens)
	return tokens
}

func tokenizeMemoryTextContext(ctx context.Context, value string, maxTokens int) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	lower, err := toLowerJSContext(ctx, value)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	units := utf16.Encode([]rune(lower))
	seen := make(map[string]struct{})
	out := make([]string, 0, 16)
	add := func(term string) {
		if _, ok := seen[term]; ok {
			return
		}
		seen[term] = struct{}{}
		out = append(out, term)
	}

	for i := 0; i < len(units); {
		if i&0xFFF == 0 {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
		if !isASCIIWordUnit(units[i]) {
			i++
			continue
		}
		start := i
		for i < len(units) && isASCIIWordUnit(units[i]) {
			i++
		}
		if i-start >= 2 {
			add(unitsToString(units[start:i]))
		}
	}

	for i := 0; i < len(units); {
		if i&0xFFF == 0 {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
		if !isCJKUnit(units[i]) {
			i++
			continue
		}
		start := i
		for i < len(units) && isCJKUnit(units[i]) {
			i++
		}
		run := units[start:i]
		if len(run) == 1 {
			add(unitsToString(run))
		}
		for index := 0; index+1 < len(run); index++ {
			if index&0xFFF == 0 {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
			}
			add(unitsToString(run[index : index+2]))
		}
	}

	if maxTokens >= 0 && len(out) > maxTokens {
		out = out[:maxTokens]
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func isASCIIWordUnit(u uint16) bool {
	return u >= 'a' && u <= 'z' || u >= '0' && u <= '9' || u == '_' || u == '$' || u == '.' || u == '/' || u == '-'
}

func isCJKUnit(u uint16) bool {
	return u >= 0x3040 && u <= 0x30FF || u >= 0x3400 && u <= 0x4DBF ||
		u >= 0x4E00 && u <= 0x9FFF || u >= 0xF900 && u <= 0xFAFF
}

func unitsToString(units []uint16) string {
	runes := make([]rune, len(units))
	for i, u := range units {
		runes[i] = rune(u)
	}
	return string(runes)
}

const (
	notificationOpenTag  = "<biny_notification>"
	notificationCloseTag = "</biny_notification>"
)

// publicAssistantMessage mirrors publicAssistantMessage in publicMessage.ts.
func publicAssistantMessage(content string) string {
	cleaned, _ := publicAssistantMessageContext(context.Background(), content)
	return cleaned
}

func publicAssistantMessageContext(ctx context.Context, content string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	content, err := stripReasoningEnvelopeContext(ctx, content)
	if err != nil {
		return "", err
	}
	content, err = removeNotificationBlocksContext(ctx, content)
	if err != nil {
		return "", err
	}
	if index := strings.Index(content, notificationOpenTag); index >= 0 {
		return content[:index], nil
	}
	maxLength := len(notificationOpenTag) - 1
	if n := utf16Length(content); n < maxLength {
		maxLength = n
	}
	for length := maxLength; length > 0; length-- {
		if strings.HasSuffix(content, notificationOpenTag[:length]) {
			return content[:len(content)-length], nil
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return content, nil
}

func removeNotificationBlocks(content string) string {
	cleaned, _ := removeNotificationBlocksContext(context.Background(), content)
	return cleaned
}

func removeNotificationBlocksContext(ctx context.Context, content string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if !strings.Contains(content, notificationOpenTag) {
		return content, nil
	}
	var builder strings.Builder
	rest := content
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		openIndex := strings.Index(rest, notificationOpenTag)
		if openIndex < 0 {
			builder.WriteString(rest)
			return builder.String(), nil
		}
		builder.WriteString(rest[:openIndex])
		afterOpen := rest[openIndex+len(notificationOpenTag):]
		closeIndex := strings.Index(afterOpen, notificationCloseTag)
		if closeIndex < 0 {
			builder.WriteString(rest[openIndex:])
			return builder.String(), nil
		}
		rest = afterOpen[closeIndex+len(notificationCloseTag):]
	}
}

func utf16Length(s string) int {
	length := 0
	for _, r := range s {
		if r > 0xFFFF {
			length += 2
		} else {
			length++
		}
	}
	return length
}

func stripReasoningEnvelope(content string) string {
	cleaned, _ := stripReasoningEnvelopeContext(context.Background(), content)
	return cleaned
}

func stripReasoningEnvelopeContext(ctx context.Context, content string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if content == "" {
		return "", nil
	}
	var output strings.Builder
	thinking := false
	fence := ""
	for lineIndex, sourceLine := range splitLinesWithNewline(content) {
		if lineIndex&0xFFF == 0 {
			if err := ctx.Err(); err != nil {
				return "", err
			}
		}
		line := sourceLine
		fenceMatch := leadingFence(line)
		if !thinking && fenceMatch != "" {
			if fence == "" {
				fence = fenceMatch
			} else if fenceMatch[0] == fence[0] && len(fenceMatch) >= len(fence) &&
				isClosingFenceTail(line[strings.Index(line, fenceMatch)+len(fenceMatch):]) {
				fence = ""
			}
			output.WriteString(line)
			continue
		}
		if fence != "" {
			output.WriteString(line)
			continue
		}
		if !thinking {
			if rest, ok := stripLeadingThinkingOpen(line); ok {
				thinking = true
				line = rest
			}
		}
		if thinking {
			closeIndex, closeLength := findThinkingClose(line)
			if closeIndex < 0 {
				continue
			}
			thinking = false
			line = line[closeIndex+closeLength:]
		} else if isStandaloneThinkingClose(line) {
			break
		}
		fragment := trimJS(line)
		if fragment != "" && !strings.HasSuffix(line, "\n") && isThinkingTagPrefix(fragment) {
			break
		}
		output.WriteString(line)
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return output.String(), nil
}

// splitLinesWithNewline matches /[^\n]*\n|[^\n]+$/gu.
func splitLinesWithNewline(content string) []string {
	lines := make([]string, 0, 8)
	start := 0
	for start < len(content) {
		newline := strings.IndexByte(content[start:], '\n')
		if newline < 0 {
			lines = append(lines, content[start:])
			break
		}
		end := start + newline + 1
		lines = append(lines, content[start:end])
		start = end
	}
	return lines
}

// leadingFence matches /^ {0,3}(`{3,}|~{3,})/u and returns the fence run.
func leadingFence(line string) string {
	index := 0
	for index < len(line) && index < 3 && line[index] == ' ' {
		index++
	}
	if index >= len(line) {
		return ""
	}
	marker := line[index]
	if marker != '`' && marker != '~' {
		return ""
	}
	end := index
	for end < len(line) && line[end] == marker {
		end++
	}
	if end-index < 3 {
		return ""
	}
	return line[index:end]
}

// isClosingFenceTail matches /^[ \t]*(?:\r?\n|\r)?$/u.
func isClosingFenceTail(tail string) bool {
	i := 0
	for i < len(tail) && (tail[i] == ' ' || tail[i] == '\t') {
		i++
	}
	rest := tail[i:]
	switch rest {
	case "", "\r", "\n", "\r\n":
		return true
	default:
		return false
	}
}

// stripLeadingThinkingOpen matches /^\s*<(?:think|thinking)>/u.
func stripLeadingThinkingOpen(line string) (string, bool) {
	index := 0
	for index < len(line) {
		r, size := utf8.DecodeRuneInString(line[index:])
		if !isJSSpace(r) {
			break
		}
		index += size
	}
	for _, tag := range []string{"<thinking>", "<think>"} {
		if strings.HasPrefix(line[index:], tag) {
			return line[index+len(tag):], true
		}
	}
	return line, false
}

// findThinkingClose matches /<\/(?:think|thinking)>/u (first match).
func findThinkingClose(line string) (int, int) {
	best := -1
	bestLength := 0
	for _, tag := range []string{"</thinking>", "</think>"} {
		if index := strings.Index(line, tag); index >= 0 && (best < 0 || index < best || index == best && len(tag) > bestLength) {
			best = index
			bestLength = len(tag)
		}
	}
	return best, bestLength
}

// isStandaloneThinkingClose matches /^\s*<\/(?:think|thinking)>(?:\s|$)/u.
func isStandaloneThinkingClose(line string) bool {
	index := 0
	for index < len(line) {
		r, size := utf8.DecodeRuneInString(line[index:])
		if !isJSSpace(r) {
			break
		}
		index += size
	}
	for _, tag := range []string{"</thinking>", "</think>"} {
		if strings.HasPrefix(line[index:], tag) {
			rest := line[index+len(tag):]
			if rest == "" {
				return true
			}
			r, _ := utf8.DecodeRuneInString(rest)
			return isJSSpace(r)
		}
	}
	return false
}

func isThinkingTagPrefix(fragment string) bool {
	for _, tag := range []string{"<think>", "<thinking>", "</think>", "</thinking>"} {
		if strings.HasPrefix(tag, fragment) {
			return true
		}
	}
	return false
}
