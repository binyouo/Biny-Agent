package workspacescan

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	maxGlobLength       = 1024
	maxGlobAlternatives = 256
	maxGlobstars        = 2
)

// Glob is a validated, compiled workspace glob in the supported subset.
type Glob struct {
	segments       []globSegment
	ignoreCase     bool
	secondGlobstar int
}

type globSegment struct {
	globstar     bool
	alternatives []globAlternative
}

type globAlternative struct {
	literal     bool
	literalText string
	pieces      []globPiece
	allowDot    bool
	kelvin      bool
}

type pieceKind int

const (
	pieceLiteral pieceKind = iota
	pieceStar
	pieceQuestion
	pieceClass
)

type globPiece struct {
	kind        pieceKind
	literalRune rune
	class       *charClass
}

type charClass struct {
	negated bool
	ranges  []charRange
}

type charRange struct {
	low  uint16
	high uint16
}

// CompileGlob validates pattern against the closed glob subset and compiles it.
func CompileGlob(pattern string, ignoreCase bool) (*Glob, error) {
	if utf16Len(pattern) > maxGlobLength {
		return nil, fmt.Errorf("glob is longer than %d UTF-16 code units", maxGlobLength)
	}
	var prev rune
	havePrev := false
	for _, r := range pattern {
		if r == '\\' {
			return nil, fmt.Errorf("backslash is not supported")
		}
		if r < 0x20 || r == 0x7f {
			return nil, fmt.Errorf("control characters are not supported")
		}
		if r == '(' && havePrev && strings.ContainsRune("?*+@!{},", prev) {
			return nil, fmt.Errorf("extended glob syntax is not supported")
		}
		prev = r
		havePrev = true
	}

	rawSegments := strings.Split(pattern, "/")
	globstarCount := 0
	for i, seg := range rawSegments {
		if seg == "**" {
			globstarCount++
			if i > 0 && rawSegments[i-1] == "**" {
				return nil, fmt.Errorf("adjacent ** segments are not supported")
			}
		}
	}
	if globstarCount > maxGlobstars {
		return nil, fmt.Errorf("too many ** segments")
	}

	totalAlternatives := 1
	segments := make([]globSegment, 0, len(rawSegments))
	secondGlobstar := -1
	globstarsSeen := 0
	for _, seg := range rawSegments {
		if seg == "**" {
			globstarsSeen++
			if globstarsSeen == 2 {
				secondGlobstar = len(segments)
			}
			segments = append(segments, globSegment{globstar: true})
			continue
		}
		if seg == "" {
			return nil, fmt.Errorf("empty glob segment")
		}
		if strings.ContainsAny(seg, "*?[]{}") {
			for _, r := range seg {
				if r < 0x20 || r > 0x7e {
					return nil, fmt.Errorf("wildcard segments must be ASCII")
				}
			}
		}
		alternativesText, err := expandSegmentTemplate(seg)
		if err != nil {
			return nil, err
		}
		if len(alternativesText) > maxGlobAlternatives {
			return nil, fmt.Errorf("too many brace alternatives")
		}
		totalAlternatives *= len(alternativesText)
		if totalAlternatives > maxGlobAlternatives {
			return nil, fmt.Errorf("too many brace alternatives")
		}
		matcher := globSegment{alternatives: make([]globAlternative, 0, len(alternativesText))}
		for _, text := range alternativesText {
			if text == "" || text == "." || text == ".." || strings.Contains(text, "**") {
				return nil, fmt.Errorf("invalid expanded glob segment")
			}
			pieces, err := parseExpandedSegment(text)
			if err != nil {
				return nil, err
			}
			if len(pieces) == 0 {
				return nil, fmt.Errorf("empty glob segment")
			}
			alternative := globAlternative{pieces: pieces}
			allLiteral := true
			var builder strings.Builder
			for _, piece := range pieces {
				if piece.kind != pieceLiteral {
					allLiteral = false
					break
				}
				builder.WriteRune(piece.literalRune)
			}
			if allLiteral {
				alternative.literal = true
				alternative.literalText = builder.String()
			} else {
				alternative.allowDot = pieces[0].kind == pieceLiteral && pieces[0].literalRune == '.'
				alternative.kelvin = ignoreCase && kelvinFastPath(text)
			}
			matcher.alternatives = append(matcher.alternatives, alternative)
		}
		segments = append(segments, matcher)
	}
	return &Glob{segments: segments, ignoreCase: ignoreCase, secondGlobstar: secondGlobstar}, nil
}

func expandSegmentTemplate(seg string) ([]string, error) {
	alternatives := []string{""}
	for i := 0; i < len(seg); {
		if seg[i] == '}' {
			return nil, fmt.Errorf("unclosed brace")
		}
		if seg[i] != '{' {
			start := i
			for i < len(seg) && seg[i] != '{' && seg[i] != '}' {
				i++
			}
			chunk := seg[start:i]
			for k := range alternatives {
				alternatives[k] += chunk
			}
			continue
		}

		if i > 0 && seg[i-1] == '$' {
			return nil, fmt.Errorf("brace after $ is not supported")
		}
		j := i + 1
		options := make([]string, 0, 2)
		var current strings.Builder
		sawComma := false
		closed := false
		for j < len(seg) {
			ch := seg[j]
			if ch == '{' {
				return nil, fmt.Errorf("nested braces are not supported")
			}
			if ch == '}' {
				options = append(options, current.String())
				closed = true
				j++
				break
			}
			if ch == ',' {
				options = append(options, current.String())
				current.Reset()
				sawComma = true
				j++
				continue
			}
			current.WriteByte(ch)
			j++
		}
		if !closed {
			return nil, fmt.Errorf("unclosed brace")
		}
		if !sawComma {
			return nil, fmt.Errorf("braces need at least one comma")
		}
		if len(alternatives)*len(options) > maxGlobAlternatives {
			return nil, fmt.Errorf("too many brace alternatives")
		}
		next := make([]string, 0, len(alternatives)*len(options))
		for _, prefix := range alternatives {
			for _, option := range options {
				next = append(next, prefix+option)
			}
		}
		alternatives = next
		i = j
	}
	return alternatives, nil
}

func parseExpandedSegment(seg string) ([]globPiece, error) {
	pieces := make([]globPiece, 0, len(seg))
	for i := 0; i < len(seg); {
		switch seg[i] {
		case '*':
			pieces = append(pieces, globPiece{kind: pieceStar})
			i++
		case '?':
			pieces = append(pieces, globPiece{kind: pieceQuestion})
			i++
		case '[':
			piece, next, err := parseClass(seg, i)
			if err != nil {
				return nil, err
			}
			pieces = append(pieces, piece)
			i = next
		case ']', '{', '}':
			return nil, fmt.Errorf("unexpected %q", seg[i])
		case '\\':
			return nil, fmt.Errorf("backslash is not supported")
		default:
			r, size := utf8.DecodeRuneInString(seg[i:])
			if r == utf8.RuneError && size == 1 {
				return nil, fmt.Errorf("invalid UTF-8 in glob")
			}
			if r < 0x20 || r == 0x7f {
				return nil, fmt.Errorf("control characters are not supported")
			}
			pieces = append(pieces, globPiece{kind: pieceLiteral, literalRune: r})
			i += size
		}
	}
	return pieces, nil
}

func isWordByte(c byte) bool {
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_'
}

func parseClass(seg string, start int) (globPiece, int, error) {
	i := start + 1
	negated := false
	if i < len(seg) && (seg[i] == '!' || seg[i] == '^') {
		negated = true
		i++
	}
	ranges := make([]charRange, 0, 4)
	itemCount := 0
	singleLiteral := true
	var literalChar byte
	trailingDash := false
	sawItem := false
	for {
		if i >= len(seg) {
			return globPiece{}, i, fmt.Errorf("unclosed character class")
		}
		if seg[i] == ']' {
			if !sawItem {
				return globPiece{}, i, fmt.Errorf("empty character class")
			}
			i++
			break
		}
		if seg[i] == '-' {
			if !sawItem || i+1 >= len(seg) || seg[i+1] != ']' {
				return globPiece{}, i, fmt.Errorf("invalid dash in character class")
			}
			trailingDash = true
			ranges = append(ranges, charRange{low: '-', high: '-'})
			i++
			continue
		}
		low := seg[i]
		if !isWordByte(low) {
			return globPiece{}, i, fmt.Errorf("invalid character class item")
		}
		i++
		sawItem = true
		itemCount++
		high := low
		hasRange := false
		if i < len(seg) && seg[i] == '-' && i+1 < len(seg) && isWordByte(seg[i+1]) {
			high = seg[i+1]
			if low > high {
				return globPiece{}, i, fmt.Errorf("reversed character class range")
			}
			i += 2
			hasRange = true
		}
		ranges = append(ranges, charRange{low: uint16(low), high: uint16(high)})
		if hasRange && low != high {
			singleLiteral = false
		}
		if itemCount == 1 {
			literalChar = low
		}
	}
	if trailingDash || itemCount != 1 {
		singleLiteral = false
	}
	if negated {
		singleLiteral = false
	}
	if singleLiteral {
		return globPiece{kind: pieceLiteral, literalRune: rune(literalChar)}, i, nil
	}
	return globPiece{kind: pieceClass, class: &charClass{negated: negated, ranges: ranges}}, i, nil
}

func kelvinFastPath(segment string) bool {
	if len(segment) == 0 {
		return false
	}
	index := 0
	switch segment[0] {
	case '*':
		index = 1
	case '?':
		for index < len(segment) && segment[index] == '?' {
			index++
		}
	default:
		return false
	}
	for ; index < len(segment); index++ {
		switch segment[index] {
		case '+', '@', '!', '?', '*', '[', '(':
			return false
		}
	}
	return true
}

func utf16Len(s string) int {
	count := 0
	for _, r := range s {
		if r > 0xFFFF {
			count += 2
		} else {
			count++
		}
	}
	return count
}

// Match reports whether relPath (slash separated) matches the glob.
func (g *Glob) Match(relPath string) bool {
	pathSegments := strings.Split(relPath, "/")
	prev := make([]bool, len(pathSegments)+1)
	prev[0] = true
	for pi := range g.segments {
		cur := make([]bool, len(pathSegments)+1)
		segment := &g.segments[pi]
		if segment.globstar {
			last := pi == len(g.segments)-1
			if !last {
				cur[0] = prev[0]
				for j := 1; j <= len(pathSegments); j++ {
					allowed := !strings.HasPrefix(pathSegments[j-1], ".")
					cur[j] = prev[j] || (cur[j-1] && allowed)
				}
			} else {
				for j := 1; j <= len(pathSegments); j++ {
					allowed := !strings.HasPrefix(pathSegments[j-1], ".")
					cur[j] = (prev[j-1] || cur[j-1]) && allowed
				}
			}
		} else {
			for j := 1; j <= len(pathSegments); j++ {
				pathSegment := pathSegments[j-1]
				// With two ** segments, no path name from the second ** onward
				// may start with a dot, even if the glob spells out the dot.
				if g.secondGlobstar >= 0 && pi > g.secondGlobstar && strings.HasPrefix(pathSegment, ".") {
					continue
				}
				cur[j] = prev[j-1] && segment.match(pathSegment, g.ignoreCase)
			}
		}
		prev = cur
	}
	return prev[len(pathSegments)]
}

func (s *globSegment) match(pathSegment string, ignoreCase bool) bool {
	for i := range s.alternatives {
		alternative := &s.alternatives[i]
		if alternative.literal {
			if pathSegment == alternative.literalText {
				return true
			}
			continue
		}
		if strings.HasPrefix(pathSegment, ".") && !alternative.allowDot {
			continue
		}
		if matchPieces(alternative, utf16Units(pathSegment), ignoreCase) {
			return true
		}
	}
	return false
}

func matchPieces(alternative *globAlternative, units []uint16, ignoreCase bool) bool {
	pieces := alternative.pieces
	pi, si := 0, 0
	starP, starS := -1, -1
	for si < len(units) {
		if pi < len(pieces) && pieces[pi].kind == pieceStar {
			starP = pi
			starS = si
			pi++
			continue
		}
		if pi < len(pieces) && matchPiece(pieces[pi], units[si], ignoreCase, alternative.kelvin) {
			pi++
			si++
			continue
		}
		if starP >= 0 {
			pi = starP + 1
			starS++
			si = starS
			continue
		}
		return false
	}
	for pi < len(pieces) && pieces[pi].kind == pieceStar {
		pi++
	}
	return pi == len(pieces)
}

func matchPiece(piece globPiece, unit uint16, ignoreCase, kelvin bool) bool {
	switch piece.kind {
	case pieceLiteral:
		lit := uint16(piece.literalRune)
		if ignoreCase {
			if kelvin && unit == 0x212A && (lit == 'k' || lit == 'K') {
				return true
			}
			return foldASCII(lit) == foldASCII(unit)
		}
		return lit == unit
	case pieceQuestion:
		return true
	case pieceClass:
		inSet := classContains(piece.class, unit)
		if !inSet && ignoreCase {
			if unit >= 'A' && unit <= 'Z' {
				inSet = classContains(piece.class, unit+('a'-'A'))
			} else if unit >= 'a' && unit <= 'z' {
				inSet = classContains(piece.class, unit-('a'-'A'))
			}
		}
		if piece.class.negated {
			return !inSet
		}
		return inSet
	default:
		return false
	}
}

func classContains(class *charClass, unit uint16) bool {
	for _, r := range class.ranges {
		if unit >= r.low && unit <= r.high {
			return true
		}
	}
	return false
}

func foldASCII(unit uint16) uint16 {
	if unit >= 'A' && unit <= 'Z' {
		return unit + ('a' - 'A')
	}
	return unit
}
