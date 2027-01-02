package sessioncore

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"unicode/utf16"
	"unicode/utf8"
)

func TestUnicodeTableMatchesHelpers(t *testing.T) {
	dir := searchProjectionFixtureDir(t)
	raw, err := os.ReadFile(filepath.Join(dir, "unicode", "table.json"))
	if err != nil {
		t.Fatalf("read unicode table: %v", err)
	}
	if !utf8.Valid(raw) {
		t.Fatal("unicode table is not valid UTF-8")
	}
	analysis := AnalyzeJSON(string(raw))
	if !analysis.Valid || analysis.LoneSurrogate {
		t.Fatalf("unicode table JSON invalid=%v loneSurrogate=%v", analysis.Valid, analysis.LoneSurrogate)
	}
	var table struct {
		TrimWhitespace            []int               `json:"trimWhitespace"`
		RegexWhitespace           []int               `json:"regexWhitespace"`
		LowerCase                 [][]json.RawMessage `json:"lowerCase"`
		ContextDependentLowerCase []int               `json:"contextDependentLowerCase"`
		FinalSigmaSamples         [][]json.RawMessage `json:"finalSigmaSamples"`
		TokenKinds                [][]json.RawMessage `json:"tokenKinds"`
	}
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatalf("decode unicode table: %v", err)
	}

	trimSet := make(map[rune]bool, len(table.TrimWhitespace))
	for _, cp := range table.TrimWhitespace {
		trimSet[rune(cp)] = true
	}
	regexSet := make(map[rune]bool, len(table.RegexWhitespace))
	for _, cp := range table.RegexWhitespace {
		regexSet[rune(cp)] = true
	}
	for cp := rune(0); cp <= 0x10FFFF; cp++ {
		if cp >= 0xD800 && cp <= 0xDFFF {
			continue
		}
		if IsJSSpace(cp) != trimSet[cp] {
			t.Fatalf("trim U+%04X: got %v, want %v", cp, IsJSSpace(cp), trimSet[cp])
		}
		if IsJSSpace(cp) != regexSet[cp] {
			t.Fatalf("regex \\s U+%04X: got %v, want %v", cp, IsJSSpace(cp), regexSet[cp])
		}
	}

	lowerMap := make(map[rune][]rune, len(table.LowerCase))
	for _, entry := range table.LowerCase {
		var cp int
		var lower []int
		if err := json.Unmarshal(entry[0], &cp); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(entry[1], &lower); err != nil {
			t.Fatal(err)
		}
		runes := make([]rune, len(lower))
		for i, value := range lower {
			runes[i] = rune(value)
		}
		lowerMap[rune(cp)] = runes
	}
	for cp := rune(0); cp <= 0x10FFFF; cp++ {
		if cp >= 0xD800 && cp <= 0xDFFF {
			continue
		}
		want, ok := lowerMap[cp]
		if !ok {
			want = []rune{cp}
		}
		got := []rune(ToLowerJS(string(cp)))
		if string(got) != string(want) {
			t.Fatalf("toLowerCase U+%04X: got %U, want %U", cp, got, want)
		}
	}

	if len(table.ContextDependentLowerCase) != 1 || table.ContextDependentLowerCase[0] != 0x03A3 {
		t.Fatalf("contextDependentLowerCase = %v, want [931]", table.ContextDependentLowerCase)
	}
	for i, entry := range table.FinalSigmaSamples {
		var before, after, lower []int
		if err := json.Unmarshal(entry[0], &before); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(entry[1], &after); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(entry[2], &lower); err != nil {
			t.Fatal(err)
		}
		beforeRunes := make([]rune, len(before))
		for j, value := range before {
			beforeRunes[j] = rune(value)
		}
		afterRunes := make([]rune, len(after))
		for j, value := range after {
			afterRunes[j] = rune(value)
		}
		input := string(beforeRunes) + "\u03a3" + string(afterRunes)
		got := ToLowerJS(input)
		gotRunes := []rune(got)
		if len(gotRunes) != len(lower) {
			t.Fatalf("finalSigmaSamples[%d]: got %U, want %v", i, gotRunes, lower)
		}
		for j, value := range lower {
			if gotRunes[j] != rune(value) {
				t.Fatalf("finalSigmaSamples[%d]: got %U, want %v", i, gotRunes, lower)
			}
		}
	}

	type kindRange struct {
		lo, hi rune
		kind   string
	}
	ranges := make([]kindRange, 0, len(table.TokenKinds))
	for _, entry := range table.TokenKinds {
		var lo, hi int
		var kind string
		if err := json.Unmarshal(entry[0], &lo); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(entry[1], &hi); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(entry[2], &kind); err != nil {
			t.Fatal(err)
		}
		ranges = append(ranges, kindRange{lo: rune(lo), hi: rune(hi), kind: kind})
	}
	rangeIndex := 0
	for cp := rune(0); cp <= 0x10FFFF; cp++ {
		if cp >= 0xD800 && cp <= 0xDFFF {
			continue
		}
		for rangeIndex < len(ranges) && ranges[rangeIndex].hi < cp {
			rangeIndex++
		}
		listed := rangeIndex < len(ranges) && ranges[rangeIndex].lo <= cp && cp <= ranges[rangeIndex].hi
		lower := ToLowerJS(string(cp))
		units := utf16.Encode([]rune(lower))
		got := make([]byte, len(units))
		for i, unit := range units {
			switch {
			case isASCIIWordUnit(unit):
				got[i] = 'a'
			case isCJKUnit(unit):
				got[i] = 'c'
			default:
				got[i] = '-'
			}
		}
		if listed {
			if string(got) != ranges[rangeIndex].kind {
				t.Fatalf("tokenKinds U+%04X: got %q, want %q", cp, got, ranges[rangeIndex].kind)
			}
		} else if len(bytes.Trim(got, "-")) != 0 {
			t.Fatalf("tokenKinds U+%04X: got %q, want all separators", cp, got)
		}
	}
}

func searchProjectionFixtureDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, "tests", "fixtures", "go-contract", "search-projection")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("search-projection fixture directory not found walking up from %s", filepath.Dir(file))
		}
		dir = parent
	}
}
