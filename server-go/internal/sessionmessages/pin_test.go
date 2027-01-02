package sessionmessages

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"unicode/utf8"
)

// The list of functions and constants is the contract's
// session-messages/schema/sources.json manifest. The hashes are raw source
// spans, so any edit to these functions (including formatting) fails this test
// before Go silently drifts from the TypeScript projection.
var pinnedMessageSourceHashes = map[string]string{
	"src/session/events.ts parseSessionEventsWithPrefix":     "f8c433f8bfc448c6ac0ba481c5f2e72c8a9a9698956a59fa449381e17c221192",
	"src/session/events.ts readCompleteSessionEvents":        "63d608d96ff3ee87f91243ece1202ab1ccd108937c3e9f0bf4665a3c25c7c5b5",
	"src/session/events.ts validatedHistoryEvents":           "f9ac56f19180d7e57a7474b3ef43dd34baa3855e16d97c34d8eb2eab4f8b2a5b",
	"src/session/inspection.ts pageStart":                    "a6ccba45bd40d87e0ce6d14a1f6809b3ed2289a1329adbcb448a62787cfb888c",
	"src/session/limits.ts maxSessionEventLineBytes":         "52215e654245b439bf960692b990a391885e5e2c0801c08de7af4fecf429bac7",
	"src/session/limits.ts maxSessionEvents":                 "1ff21c46ee518925266b185c39bf8a8b057a0600e7ee7c678620286b226fb3b2",
	"src/session/limits.ts readSessionEventLines":            "537b43e21e31967dddf03930e7654fa56c59100084b2dd547122eadfcc2454f2",
	"src/session/messageTree.ts activeSessionEventsForPath":  "230dd2db234d19df7fb40c123886f4547e8ca31fdc850597f041f9709e3d472b",
	"src/session/messageTree.ts activeSessionMessageIds":     "9c079a9561e12b01fad5891b9325667ed3977a87f24c39ff5d5d79df26ab13a6",
	"src/session/messageTree.ts compatibleSessionSelections": "bd2e0199ff8dc121bd7211ff7384dd010c6b87d94114763e971a357e0cfe1f4b",
	"src/session/messageTree.ts sessionMessageTree":          "317ccd85837c0f2e4b9352f81ca8487d74747aa959ea30a123c098a13adabc43",
	"src/session/replay.ts agentAssistantMessage":            "04020c9af8a894202bfb8e00e1d6d0c836907268684cbd17d573dbc47090f4c2",
	"src/session/replay.ts completeCanonicalStepResults":     "52fc0f3d4ec4d5cda3b8b61dfe394281737a6db6176405795b1da8ddb5a0eda9",
	"src/session/replay.ts flatAssistantMessage":             "bef154b0d5cbe7f19845b357092350b368cefcc31820db21178bbc400826f96a",
	"src/session/replay.ts interruptedToolResults":           "653acd76f44990c348068f18e0f20e82992349717fbc4df764b8473a2636af50",
	"src/session/replay.ts orderRecoveredToolResults":        "d6d40e14afe7a90ab7d8c2fe2c484b8df4b5a16c0925eeaa6fac4631e244fb24",
	"src/session/replay.ts projectSessionConversation":       "f87aa93b741eb7e0e648863ff44cc38c888ef91c3ff4ca9445d4d0fe1713d1cb",
	"src/session/replay.ts replayReasoningParts":             "59cd8c9d6497e2df07c1799c23ae9fb7892d101ded11a81c12afc2834a02f3ee",
	"src/session/replay.ts replaySessionEvents":              "fa3a65f1ee0c4cd4accce57752ef48c86246258bdae55d6ebea4fd5c3fa6a1e4",
	"src/session/replay.ts resultStatus":                     "ad3e9db6070c9ae784a504d6691198f135a4d92e947625ef48d4ac5f3fcf3ed3",
	"src/session/replay.ts uncoveredCanonicalToolCalls":      "4e133025a04b8f064f62425d2b841e8591e906e8dfadfe88f244f3c03b713592",
	"src/session/replay.ts validateCanonicalToolPairing":     "e462c6a33d0ff4933045052e2e1e310223348b64bfc27200a91c1d2d864fea56",
	"src/session/runtimeEvent.ts validateRuntimeEventRecord": "767172799bb4a59ac03513db32a156ad767ece1c4fbd54e7535c4fed24536508",
	"src/session/runtimeEvent.ts validateRuntimeEventStream": "d7cfda2c2b5cc6fc678d20f9fd09640d5c476ddf5c84bc077b595fdc1f6b1b26",
}

type pinToken struct {
	text  string
	start int
	end   int
}

type pinSpan struct {
	start int
	end   int
}

func pinIdentStart(c byte) bool {
	return c == '_' || c == '$' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c >= 0x80
}

func pinIdentPart(c byte) bool {
	return pinIdentStart(c) || (c >= '0' && c <= '9')
}

func pinTokenize(src string) []pinToken {
	var out []pinToken
	i, n := 0, len(src)
	prevText := func() string {
		if len(out) == 0 {
			return ""
		}
		return out[len(out)-1].text
	}
	regexAllowed := func() bool {
		switch prevText() {
		case "", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "~", "^", "<", ">", "=>",
			"return", "throw", "case", "delete", "void", "typeof", "in", "of", "instanceof", "new", "yield", "await", "else", "do":
			return true
		}
		return false
	}
	scanString := func(pos int, quote byte) int {
		pos++
		for pos < n {
			if src[pos] == '\\' {
				pos += 2
				continue
			}
			if src[pos] == quote {
				return pos + 1
			}
			pos++
		}
		return n
	}
	var scanTemplate func(int) int
	scanTemplate = func(pos int) int {
		pos++
		for pos < n {
			c := src[pos]
			if c == '\\' {
				pos += 2
				continue
			}
			if c == '`' {
				return pos + 1
			}
			if c == '$' && pos+1 < n && src[pos+1] == '{' {
				pos += 2
				depth := 1
				for pos < n && depth > 0 {
					ch := src[pos]
					switch {
					case ch == '\'' || ch == '"':
						pos = scanString(pos, ch)
					case ch == '`':
						pos = scanTemplate(pos)
					case ch == '/' && pos+1 < n && src[pos+1] == '/':
						for pos < n && src[pos] != '\n' {
							pos++
						}
					case ch == '/' && pos+1 < n && src[pos+1] == '*':
						pos += 2
						for pos+1 < n && !(src[pos] == '*' && src[pos+1] == '/') {
							pos++
						}
						pos += 2
					case ch == '{':
						depth++
						pos++
					case ch == '}':
						depth--
						pos++
					default:
						pos++
					}
				}
				continue
			}
			pos++
		}
		return n
	}
	for i < n {
		c := src[i]
		switch {
		case c == ' ' || c == '\t' || c == '\n' || c == '\r':
			i++
		case c == '/' && i+1 < n && src[i+1] == '/':
			for i < n && src[i] != '\n' {
				i++
			}
		case c == '/' && i+1 < n && src[i+1] == '*':
			i += 2
			for i+1 < n && !(src[i] == '*' && src[i+1] == '/') {
				i++
			}
			i += 2
		case c == '\'' || c == '"':
			end := scanString(i, c)
			out = append(out, pinToken{src[i:end], i, end})
			i = end
		case c == '`':
			end := scanTemplate(i)
			out = append(out, pinToken{src[i:end], i, end})
			i = end
		case c == '/' && regexAllowed():
			start := i
			i++
			inClass := false
			for i < n {
				ch := src[i]
				if ch == '\\' {
					i += 2
					continue
				}
				if ch == '[' {
					inClass = true
					i++
					continue
				}
				if ch == ']' {
					inClass = false
					i++
					continue
				}
				if ch == '/' && !inClass {
					i++
					break
				}
				i++
			}
			for i < n && pinIdentPart(src[i]) {
				i++
			}
			out = append(out, pinToken{src[start:i], start, i})
		case pinIdentStart(c):
			start := i
			i++
			for i < n && pinIdentPart(src[i]) {
				i++
			}
			out = append(out, pinToken{src[start:i], start, i})
		case c >= '0' && c <= '9':
			start := i
			i++
			for i < n && (pinIdentPart(src[i]) || src[i] == '.') {
				i++
			}
			out = append(out, pinToken{src[start:i], start, i})
		default:
			if i+1 < n && src[i] == '=' && src[i+1] == '>' {
				out = append(out, pinToken{"=>", i, i + 2})
				i += 2
			} else {
				out = append(out, pinToken{string(c), i, i + 1})
				i++
			}
		}
	}
	return out
}

func pinDeclarations(src string) map[string]pinSpan {
	tokens := pinTokenize(src)
	result := map[string]pinSpan{}
	brace, paren, bracket := 0, 0, 0
	for i := 0; i < len(tokens); i++ {
		t := tokens[i]
		if brace == 0 && paren == 0 && bracket == 0 {
			if t.text == "function" || (t.text == "async" && i+1 < len(tokens) && tokens[i+1].text == "function") {
				fnIdx := i
				if t.text == "async" {
					fnIdx = i + 1
				}
				startIdx := i
				for startIdx > 0 {
					switch tokens[startIdx-1].text {
					case "export", "default", "async", "declare":
						startIdx--
					default:
						goto modifiersDone
					}
				}
			modifiersDone:
				j := fnIdx + 1
				if j < len(tokens) && tokens[j].text == "*" {
					j++
				}
				if j >= len(tokens) {
					continue
				}
				name := tokens[j].text
				localParen, localBracket, localBrace := 0, 0, 0
				k := j + 1
				bodyStart := -1
				for ; k < len(tokens); k++ {
					tt := tokens[k].text
					switch tt {
					case "(":
						localParen++
					case ")":
						localParen--
					case "[":
						localBracket++
					case "]":
						localBracket--
					case "{":
						if localParen == 0 && localBracket == 0 && localBrace == 0 {
							bodyStart = k
						}
						localBrace++
					case "}":
						localBrace--
					case ";":
						if localParen == 0 && localBracket == 0 && localBrace == 0 {
							bodyStart = -2
						}
					}
					if bodyStart == k || bodyStart == -2 {
						break
					}
				}
				var end int
				if bodyStart >= 0 {
					depth := 0
					for m := bodyStart; m < len(tokens); m++ {
						if tokens[m].text == "{" {
							depth++
						} else if tokens[m].text == "}" {
							depth--
							if depth == 0 {
								end = tokens[m].end
								break
							}
						}
					}
				} else if bodyStart == -2 {
					end = tokens[k].end
				} else {
					continue
				}
				if _, exists := result[name]; !exists {
					result[name] = pinSpan{tokens[startIdx].start, end}
				}
			} else if t.text == "const" || t.text == "let" || t.text == "var" {
				if i+1 >= len(tokens) {
					continue
				}
				name := tokens[i+1].text
				if name == "" || !pinIdentStart(name[0]) {
					continue
				}
				startIdx := i
				for startIdx > 0 && (tokens[startIdx-1].text == "export" || tokens[startIdx-1].text == "declare") {
					startIdx--
				}
				localParen, localBracket, localBrace := 0, 0, 0
				end := len(src)
				for k := i + 1; k < len(tokens); k++ {
					tt := tokens[k].text
					switch tt {
					case "(":
						localParen++
					case ")":
						localParen--
					case "[":
						localBracket++
					case "]":
						localBracket--
					case "{":
						localBrace++
					case "}":
						localBrace--
					case ";":
						if localParen == 0 && localBracket == 0 && localBrace == 0 {
							end = tokens[k].end
						}
					}
					if end != len(src) {
						break
					}
				}
				if _, exists := result[name]; !exists {
					result[name] = pinSpan{tokens[startIdx].start, end}
				}
			}
		}
		switch t.text {
		case "{":
			brace++
		case "}":
			brace--
		case "(":
			paren++
		case ")":
			paren--
		case "[":
			bracket++
		case "]":
			bracket--
		}
	}
	return result
}

func readPinFile(t *testing.T, relative string) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, relative)
		if raw, err := os.ReadFile(candidate); err == nil {
			if !utf8.Valid(raw) {
				t.Fatalf("%s is not valid UTF-8", relative)
			}
			return string(raw)
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("%s not found walking up from %s", relative, filepath.Dir(file))
		}
		dir = parent
	}
}

func TestSessionMessagesSourcePin(t *testing.T) {
	manifestRaw := readPinFile(t, filepath.Join("tests", "fixtures", "go-contract", "session-messages", "schema", "sources.json"))
	var manifest map[string]string
	if err := json.Unmarshal([]byte(manifestRaw), &manifest); err != nil {
		t.Fatal(err)
	}
	manifestKeys := make([]string, 0, len(manifest))
	for key := range manifest {
		manifestKeys = append(manifestKeys, key)
	}
	pinnedKeys := make([]string, 0, len(pinnedMessageSourceHashes))
	for key := range pinnedMessageSourceHashes {
		pinnedKeys = append(pinnedKeys, key)
	}
	sort.Strings(manifestKeys)
	sort.Strings(pinnedKeys)
	if strings.Join(manifestKeys, "\n") != strings.Join(pinnedKeys, "\n") {
		t.Fatalf("pinned source list differs from contract manifest:\ncontract=%v\npinned=%v", manifestKeys, pinnedKeys)
	}
	files := map[string]bool{}
	for key := range pinnedMessageSourceHashes {
		files[strings.SplitN(key, " ", 2)[0]] = true
	}
	decls := map[string]map[string]pinSpan{}
	sources := map[string]string{}
	for file := range files {
		source := readPinFile(t, filepath.FromSlash(file))
		sources[file] = source
		decls[file] = pinDeclarations(source)
	}
	for _, key := range pinnedKeys {
		parts := strings.SplitN(key, " ", 2)
		file, name := parts[0], parts[1]
		span, ok := decls[file][name]
		if !ok {
			t.Errorf("%s: declaration not found in %s", key, file)
			continue
		}
		sum := sha256.Sum256([]byte(sources[file][span.start:span.end]))
		if got := hex.EncodeToString(sum[:]); got != pinnedMessageSourceHashes[key] {
			t.Errorf("%s hash = %s, want %s", key, got, pinnedMessageSourceHashes[key])
		}
	}
}
