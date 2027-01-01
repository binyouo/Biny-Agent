package sessionsummary

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

type tsToken struct {
	kind byte
	text string
}

func tokenizeTSSource(source string) []tsToken {
	var tokens []tsToken
	i, n := 0, len(source)
	for i < n {
		c := source[i]
		switch {
		case c == ' ' || c == '\t' || c == '\n' || c == '\r':
			i++
		case c == '/' && i+1 < n && source[i+1] == '/':
			for i < n && source[i] != '\n' {
				i++
			}
		case c == '/' && i+1 < n && source[i+1] == '*':
			i += 2
			for i+1 < n && !(source[i] == '*' && source[i+1] == '/') {
				i++
			}
			i += 2
		case c == '/':
			i++
			inClass := false
			for i < n {
				ch := source[i]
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
		case c == '"' || c == '\'' || c == '`':
			quote := c
			i++
			var builder strings.Builder
			for i < n && source[i] != quote {
				if source[i] == '\\' && i+1 < n {
					i++
					switch source[i] {
					case 'n':
						builder.WriteByte('\n')
					case 'r':
						builder.WriteByte('\r')
					case 't':
						builder.WriteByte('\t')
					case 'u':
						if i+4 < n {
							code, err := strconv.ParseInt(source[i+1:i+5], 16, 32)
							if err == nil {
								builder.WriteRune(rune(code))
								i += 5
								continue
							}
						}
						builder.WriteByte('u')
					default:
						builder.WriteByte(source[i])
					}
					i++
					continue
				}
				builder.WriteByte(source[i])
				i++
			}
			if i < n {
				i++
			}
			tokens = append(tokens, tsToken{kind: 's', text: builder.String()})
		case c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_' || c == '$':
			start := i
			i++
			for i < n && (source[i] >= 'a' && source[i] <= 'z' || source[i] >= 'A' && source[i] <= 'Z' ||
				source[i] >= '0' && source[i] <= '9' || source[i] == '_' || source[i] == '$') {
				i++
			}
			tokens = append(tokens, tsToken{kind: 'i', text: source[start:i]})
		case c >= '0' && c <= '9':
			start := i
			i++
			for i < n && (source[i] >= '0' && source[i] <= '9' || source[i] == '.' || source[i] == '_') {
				i++
			}
			tokens = append(tokens, tsToken{kind: 'n', text: source[start:i]})
		default:
			tokens = append(tokens, tsToken{kind: 'p', text: string(c)})
			i++
		}
	}
	return tokens
}

func extractZodObjectKeys(tokens []tsToken) [][]string {
	var result [][]string
	for i := 0; i+4 < len(tokens); i++ {
		if tokens[i].text != "z" || tokens[i+1].text != "." || tokens[i+2].text != "object" ||
			tokens[i+3].text != "(" || tokens[i+4].text != "{" {
			continue
		}
		result = append(result, extractObjectKeysAt(tokens, i+4))
	}
	return result
}

func extractObjectKeysAt(tokens []tsToken, openBrace int) []string {
	braceDepth, bracketDepth, parenDepth := 0, 0, 0
	var keys []string
	for j := openBrace; j < len(tokens); j++ {
		token := tokens[j]
		if token.kind == 'p' {
			switch token.text {
			case "{":
				braceDepth++
			case "}":
				braceDepth--
			case "[":
				bracketDepth++
			case "]":
				bracketDepth--
			case "(":
				parenDepth++
			case ")":
				parenDepth--
			}
		}
		if braceDepth == 1 && bracketDepth == 0 && parenDepth == 0 &&
			(token.kind == 'i' || token.kind == 's') && j+1 < len(tokens) &&
			tokens[j+1].kind == 'p' && tokens[j+1].text == ":" {
			keys = append(keys, token.text)
		}
		if braceDepth == 0 {
			break
		}
	}
	return keys
}

func extractNamedZodObjectKeys(tokens []tsToken, name string) []string {
	for i := 0; i < len(tokens); i++ {
		if tokens[i].kind != 'i' || tokens[i].text != name {
			continue
		}
		for j := i + 1; j+4 < len(tokens); j++ {
			if tokens[j].text == "z" && tokens[j+1].text == "." && tokens[j+2].text == "object" &&
				tokens[j+3].text == "(" && tokens[j+4].text == "{" {
				return extractObjectKeysAt(tokens, j+4)
			}
			if tokens[j].kind == 'p' && tokens[j].text == ";" {
				break
			}
		}
	}
	return nil
}

func extractZodEnumArrays(tokens []tsToken) [][]string {
	var result [][]string
	for i := 0; i+4 < len(tokens); i++ {
		if tokens[i].kind != 'i' || tokens[i].text != "z" || tokens[i+1].text != "." ||
			tokens[i+2].text != "enum" || tokens[i+3].text != "(" || tokens[i+4].text != "[" {
			continue
		}
		var values []string
		depth := 1
		for j := i + 5; j < len(tokens); j++ {
			token := tokens[j]
			if token.kind == 'p' {
				if token.text == "[" {
					depth++
				} else if token.text == "]" {
					depth--
					if depth == 0 {
						break
					}
				}
			}
			if token.kind == 's' && depth == 1 {
				values = append(values, token.text)
			}
		}
		result = append(result, values)
	}
	return result
}

func extractZodLiterals(tokens []tsToken) []string {
	var result []string
	for i := 0; i+5 < len(tokens); i++ {
		if tokens[i].text != "z" || tokens[i+1].text != "." || tokens[i+2].text != "literal" ||
			tokens[i+3].text != "(" || tokens[i+5].text != ")" {
			continue
		}
		switch tokens[i+4].kind {
		case 's':
			result = append(result, "s:"+tokens[i+4].text)
		case 'i', 'n':
			result = append(result, string(tokens[i+4].kind)+":"+tokens[i+4].text)
		}
	}
	return result
}

type sessionEventOption struct {
	eventType string
	fields    []string
	isExtend  bool
}

func extractSessionEventOptions(tokens []tsToken) []sessionEventOption {
	start := -1
	for i := 0; i < len(tokens); i++ {
		if tokens[i].kind == 'i' && tokens[i].text == "sessionEventSchema" {
			start = i
			break
		}
	}
	if start < 0 {
		return nil
	}
	arrayStart := -1
	for i := start; i+4 < len(tokens); i++ {
		if tokens[i].text == "discriminatedUnion" && tokens[i+1].text == "(" &&
			tokens[i+2].kind == 's' && tokens[i+2].text == "type" && tokens[i+3].text == "," &&
			tokens[i+4].text == "[" {
			arrayStart = i + 4
			break
		}
	}
	if arrayStart < 0 {
		return nil
	}
	var options []sessionEventOption
	elementStart := arrayStart + 1
	brace, bracket, paren := 0, 0, 0
	flush := func(end int) {
		element := tokens[elementStart:end]
		if len(element) == 0 {
			return
		}
		option := sessionEventOption{}
		// Type literal.
		for i := 0; i+5 < len(element); i++ {
			if element[i].text == "type" && element[i+1].text == ":" &&
				element[i+2].text == "z" && element[i+3].text == "." &&
				element[i+4].text == "literal" && element[i+5].text == "(" &&
				i+6 < len(element) && element[i+6].kind == 's' {
				option.eventType = element[i+6].text
				break
			}
		}
		for i := 0; i < len(element); i++ {
			if element[i].text == "contextCheckpointSchema" && i+3 < len(element) &&
				element[i+1].text == "." && element[i+2].text == "extend" &&
				element[i+3].text == "(" && i+4 < len(element) && element[i+4].text == "{" {
				option.isExtend = true
				option.fields = extractObjectKeysAt(element, i+4)
				break
			}
			if element[i].text == "z" && i+4 < len(element) &&
				element[i+1].text == "." && element[i+2].text == "object" &&
				element[i+3].text == "(" && element[i+4].text == "{" {
				option.fields = extractObjectKeysAt(element, i+4)
				break
			}
		}
		options = append(options, option)
	}
	for i := arrayStart + 1; i < len(tokens); i++ {
		token := tokens[i]
		if token.kind == 'p' {
			switch token.text {
			case "{":
				brace++
			case "}":
				brace--
			case "[":
				bracket++
			case "]":
				bracket--
				if bracket < 0 {
					flush(i)
					return options
				}
			case "(":
				paren++
			case ")":
				paren--
			case ",":
				if brace == 0 && bracket == 0 && paren == 0 {
					flush(i)
					elementStart = i + 1
				}
			}
		}
	}
	return options
}

func readRepoSchemaFile(t *testing.T, relative string) string {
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

func goPinnedEventObjects() []*objectSchema {
	return []*objectSchema{
		reasoningBlockSchema.object,
		attachmentReferenceSchema.object,
		modelRequestAttemptSchema.object,
		modelRequestContextSchema.object,
		modelRequestMetricsSchema.object,
		agentTextContentSchema.object,
		agentImageContentSchema.object,
		agentReasoningContentSchema.object,
		agentToolCallContentSchema.object,
		persistedAgentMessageSchema.union.option("assistant"),
		persistedAgentMessageSchema.union.option("toolResult"),
		sessionImportSourceSchema.object,
		sessionEventSchema.union.option("user_message"),
		sessionEventSchema.union.option("assistant_message"),
		sessionEventSchema.union.option("tool_call"),
		sessionEventSchema.union.option("tool_execution"),
		sessionEventSchema.union.option("tool_result"),
		sessionEventSchema.union.option("agent_message"),
		sessionEventSchema.union.option("model_request"),
		sessionEventSchema.union.option("message_version_selected"),
		sessionEventSchema.union.option("message_metadata"),
		sessionEventSchema.union.option("turn_interrupted"),
		sessionEventSchema.union.option("turn_status"),
		sessionEventSchema.union.option("error"),
	}
}

func objectFieldNames(object *objectSchema) []string {
	names := make([]string, len(object.fields))
	for i := range object.fields {
		names[i] = object.fields[i].name
	}
	return names
}

func sha256Text(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func extractBetween(t *testing.T, source, startMarker, endMarker string) string {
	t.Helper()
	start := strings.Index(source, startMarker)
	if start < 0 {
		t.Fatalf("start marker %q not found", startMarker)
	}
	rest := source[start:]
	end := strings.Index(rest, endMarker)
	if end < 0 {
		t.Fatalf("end marker %q not found after %q", endMarker, startMarker)
	}
	return strings.TrimSpace(rest[:end])
}

func TestEventSchemaPin(t *testing.T) {
	// Pins the 13 session event types, their fields, nested schemas, enums and
	// literals to src/session/events.ts, src/tools/file/fileChange.ts,
	// src/session/toolOptimization.ts and src/session/contextSchema.ts. If
	// TypeScript adds a field, enum value, literal or changes a refine/superRefine
	// or fastValidateSessionEvent body, this test fails before Go silently
	// accepts or drops events. It does not parse the summary loop in events.ts
	// or storage/binding code, and hashes fail on formatting changes too.
	eventsSrc := readRepoSchemaFile(t, filepath.Join("src", "session", "events.ts"))
	fileChangeSrc := readRepoSchemaFile(t, filepath.Join("src", "tools", "file", "fileChange.ts"))
	toolOptSrc := readRepoSchemaFile(t, filepath.Join("src", "session", "toolOptimization.ts"))
	contextSrc := readRepoSchemaFile(t, filepath.Join("src", "session", "contextSchema.ts"))

	eventsTokens := tokenizeTSSource(eventsSrc)
	fileChangeTokens := tokenizeTSSource(fileChangeSrc)
	toolOptTokens := tokenizeTSSource(toolOptSrc)
	allEventTokens := append(append(append([]tsToken{}, eventsTokens...), fileChangeTokens...), toolOptTokens...)

	// Event option types and fields.
	options := extractSessionEventOptions(eventsTokens)
	if len(options) != len(sessionEventSchema.union.options) {
		t.Fatalf("TS has %d event options, Go has %d", len(options), len(sessionEventSchema.union.options))
	}
	for i, option := range options {
		goOption := sessionEventSchema.union.options[i]
		if option.eventType != goOption.key {
			t.Fatalf("event option #%d type = %q, Go = %q", i, option.eventType, goOption.key)
		}
		goFields := objectFieldNames(goOption.object)
		if option.isExtend {
			// contextCheckpointSchema.extend({...}) inherits the checkpoint
			// fields pinned by sessioncore's contextSchema.ts test; pin both
			// halves here as well so all 13 event field lists are checked.
			contextCheckpointFields := extractNamedZodObjectKeys(tokenizeTSSource(contextSrc), "contextCheckpointSchema")
			if !reflect.DeepEqual(contextCheckpointFields, sessioncore.ContextCheckpointFieldNames()) {
				t.Fatalf("contextCheckpointSchema fields differ:\n TS: %v\n Go: %v", contextCheckpointFields, sessioncore.ContextCheckpointFieldNames())
			}
			combined := append(append([]string{}, contextCheckpointFields...), option.fields...)
			goCombined := append(append([]string{}, sessioncore.ContextCheckpointFieldNames()...), goFields...)
			if !reflect.DeepEqual(combined, goCombined) || !reflect.DeepEqual(option.fields, goFields) {
				t.Fatalf("%s fields differ:\n TS: %v\n Go: %v", option.eventType, combined, goCombined)
			}
			continue
		}
		if !reflect.DeepEqual(option.fields, goFields) {
			t.Fatalf("%s fields differ:\n TS: %v\n Go: %v", option.eventType, option.fields, goFields)
		}
	}

	// Ordered z.object definitions in events.ts, excluding the importSource
	// wrapper, followed by fileChange and toolOptimization objects.
	eventObjects := extractZodObjectKeys(eventsTokens)
	if len(eventObjects) != 25 {
		t.Fatalf("events.ts has %d z.object definitions, want 25", len(eventObjects))
	}
	goObjects := goPinnedEventObjects()
	for i, goObject := range goObjects {
		if !reflect.DeepEqual(eventObjects[i], objectFieldNames(goObject)) {
			t.Fatalf("events.ts z.object #%d fields differ:\n TS: %v\n Go: %v", i, eventObjects[i], objectFieldNames(goObject))
		}
	}
	if !reflect.DeepEqual(eventObjects[24], []string{eventImportSourceField}) {
		t.Fatalf("importSource wrapper fields = %v, Go field = %q", eventObjects[24], eventImportSourceField)
	}
	fileChangeObjects := extractZodObjectKeys(fileChangeTokens)
	if len(fileChangeObjects) != 2 || !reflect.DeepEqual(fileChangeObjects[0], objectFieldNames(committedFileChangeSchema.object)) {
		t.Fatalf("committedFileChangeSchema fields differ: TS=%v Go=%v", fileChangeObjects, objectFieldNames(committedFileChangeSchema.object))
	}
	toolOptObjects := extractZodObjectKeys(toolOptTokens)
	if len(toolOptObjects) != 1 || !reflect.DeepEqual(toolOptObjects[0], objectFieldNames(toolOptimizationSchema.object)) {
		t.Fatalf("toolOptimizationSchema fields differ: TS=%v Go=%v", toolOptObjects, objectFieldNames(toolOptimizationSchema.object))
	}

	// Enums in source order.
	tsEnums := extractZodEnumArrays(allEventTokens)
	goEnums := [][]string{
		modelOperationEnum, promptEpochReasonEnum, stopReasonEnum, errorCodeEnum,
		errorPhaseEnum, promptShapeStatusEnum, stopReasonEnum, importFormatEnum,
		toolExecutionStateEnum, outcomeUnknownEnum, retrySafetyEnum, executionStatusEnum,
		outcomeUnknownEnum, checkpointReasonEnum, turnInterruptedEnum, turnStatusEnum,
		fileChangeOperationEnum, toolOptimizationKind, toolOptimizationEstimator,
	}
	if !reflect.DeepEqual(tsEnums, goEnums) {
		t.Fatalf("z.enum lists differ:\n TS: %v\n Go: %v", tsEnums, goEnums)
	}

	// Literals in source order across events.ts, fileChange.ts and contextSchema.ts.
	tsLiterals := extractZodLiterals(tokenizeTSSource(eventsSrc + "\n" + fileChangeSrc + "\n" + contextSrc))
	goLiterals := []string{
		"s:text", "s:image", "s:reasoning", "s:toolCall", "i:true", "s:assistant", "s:toolResult",
		"s:user_message", "s:assistant_message", "s:tool_call", "s:tool_execution", "s:tool_result",
		"s:agent_message", "s:context_checkpoint", "s:model_request", "s:message_version_selected",
		"s:message_metadata", "s:turn_interrupted", "s:turn_status", "s:error",
		"i:true", "n:1",
	}
	if !reflect.DeepEqual(tsLiterals, goLiterals) {
		t.Fatalf("z.literal values differ:\n TS: %v\n Go: %v", tsLiterals, goLiterals)
	}

	// Rule bodies that fields/enums alone do not pin.
	eventSchemasHash := sha256Text(extractBetween(t, eventsSrc, "const sessionUsageSchema", "\n\nexport interface SessionSummary"))
	fileChangeHash := sha256Text(extractBetween(t, fileChangeSrc, "export const committedFileChangeSchema", "\n\nexport const fileChangeOutputSchema"))
	toolOptHash := sha256Text(extractBetween(t, toolOptSrc, "export const toolOptimizationSchema", "\nexport type ToolOptimization"))
	contextHash := sha256Text(contextSrc)
	fastPathHash := sha256Text(extractBetween(t, eventsSrc, "function fastValidateSessionEvent(", "\n\nfunction validateSessionEvent"))
	pins := []struct {
		name string
		got  string
		want string
	}{
		{"events schema region", eventSchemasHash, "d04c0475560690ab38eead41c4ad6477f95ef77f73f7bade917675cf84392105"},
		{"committedFileChangeSchema", fileChangeHash, "60fc0e17d33cc7d2473c0154019986a8113edf8e4477c97fa61f1637a978c77e"},
		{"toolOptimizationSchema", toolOptHash, "43546dac943020de58bc51ea3c95d87e3726a5b166bc1292ab3f9e41c6f4f8cb"},
		{"contextSchema.ts", contextHash, "2532b0a8a85eeeeb02562899c45c6bb76490a1d01e3f8e4fb5f80d721d62e768"},
		{"fastValidateSessionEvent", fastPathHash, "5e7809398db9a9f6b326ef3a43120a529425ac504f18e5b59b9048568fbb2ae9"},
	}
	for _, pin := range pins {
		if pin.got != pin.want {
			t.Errorf("%s hash = %s, want %s", pin.name, pin.got, pin.want)
		}
	}
	_ = sessioncore.ContextCheckpointFieldNames
}
