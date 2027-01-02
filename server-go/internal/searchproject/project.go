package searchproject

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

const (
	// MaxSessionEventLineBytes mirrors maxSessionEventLineBytes in limits.ts.
	MaxSessionEventLineBytes = 16*1024*1024 - 1

	// maxLineNestingDepth keeps every accepted line within encoding/json's
	// 10000-level limit while leaving room for the result wrapper.
	maxLineNestingDepth = 10000 - 4

	// MaxBatchBytes is the largest batch TypeScript sends to Go.
	MaxBatchBytes = 4 * 1024 * 1024
)

// Row is one projected message row.
type Row struct {
	Line      int     `json:"line"`
	MessageID *string `json:"messageId,omitempty"`
	Role      string  `json:"role"`
	Time      *string `json:"time,omitempty"`
	Content   string  `json:"content"`
	Tokens    string  `json:"tokens"`
}

// Result is the search.project response payload.
type Result struct {
	Rows []Row `json:"rows"`
}

// Project projects a batch of LF-terminated session JSONL lines into index
// rows. Bytes after the last LF are not a complete line and are ignored.
func Project(ctx context.Context, content []byte) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	result := Result{Rows: make([]Row, 0)}
	if len(content) > MaxBatchBytes {
		return Result{}, protocol.InvalidRequest(fmt.Sprintf("input batch exceeds %d bytes", MaxBatchBytes))
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	lineNumber := 0
	start := 0
	for {
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		newline := -1
		for i := start; i < len(content); i++ {
			if content[i] == '\n' {
				newline = i
				break
			}
		}
		if newline < 0 {
			return result, nil
		}
		lineNumber++
		lineBytes := content[start:newline]
		start = newline + 1
		if len(lineBytes) > MaxSessionEventLineBytes {
			continue
		}
		row, ok, err := projectLine(ctx, lineBytes, lineNumber)
		if err != nil {
			return Result{}, err
		}
		if ok {
			result.Rows = append(result.Rows, row)
		}
	}
}

var errInvalidEvent = fmt.Errorf("invalid session event")

func projectLine(ctx context.Context, lineBytes []byte, lineNumber int) (Row, bool, error) {
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	if len(lineBytes) > MaxSessionEventLineBytes {
		return Row{}, false, nil
	}
	decoded, err := decodeUTF8Context(ctx, lineBytes)
	if err != nil {
		return Row{}, false, err
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	text := trimJS(decoded)
	if text == "" {
		return Row{}, false, nil
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	analysis, err := analyzeJSONContext(ctx, text)
	if err != nil {
		return Row{}, false, err
	}
	if !analysis.valid {
		return Row{}, false, nil
	}
	if analysis.loneSurrogate {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedLoneSurrogate,
			fmt.Sprintf("line %d contains an unpaired surrogate escape", lineNumber),
		)
	}
	if analysis.maxDepth > maxLineNestingDepth {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedNestingDepth,
			fmt.Sprintf("line %d exceeds the JSON nesting depth limit of %d", lineNumber, maxLineNestingDepth),
		)
	}
	if analysis.protoKey {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedProtoKey,
			fmt.Sprintf("line %d contains a __proto__ key", lineNumber),
		)
	}
	if analysis.numberNotation {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedNumberNotation,
			fmt.Sprintf("line %d contains an unsupported number notation", lineNumber),
		)
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	value, ok := parseJSONValue(text)
	if !ok {
		return Row{}, false, nil
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	event, ok := value.(map[string]any)
	if !ok {
		return Row{}, false, nil
	}
	eventType, ok := event["type"].(string)
	if !ok || (eventType != "user_message" && eventType != "assistant_message") {
		return Row{}, false, nil
	}
	if contextState, present := event["contextState"]; present && hasUnsupportedContextTimestamp(contextState) {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedTimestampFormat,
			fmt.Sprintf("line %d contains a timestamp outside the supported format", lineNumber),
		)
	}
	if err := validateMessageEvent(event, eventType); err != nil {
		if err == errInvalidEvent {
			return Row{}, false, nil
		}
		return Row{}, false, err
	}
	content, _ := event["content"].(string)
	if eventType == "assistant_message" {
		content, err = publicAssistantMessageContext(ctx, content)
		if err != nil {
			return Row{}, false, err
		}
	}
	if trimJS(content) == "" {
		return Row{}, false, nil
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	tokens, err := tokenizeMemoryTextContext(ctx, content, MaxSessionEventLineBytes)
	if err != nil {
		return Row{}, false, err
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	row := Row{
		Line:    lineNumber,
		Role:    "user",
		Content: content,
		Tokens:  strings.Join(tokens, " "),
	}
	if eventType == "assistant_message" {
		row.Role = "assistant"
	}
	if messageID, ok := event["messageId"].(string); ok {
		row.MessageID = &messageID
	}
	if time, ok := event["time"].(string); ok {
		row.Time = &time
	}
	return row, true, nil
}

func parseJSONValue(text string) (any, bool) {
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

func validateMessageEvent(event map[string]any, eventType string) error {
	if _, ok := event["content"].(string); !ok {
		return errInvalidEvent
	}
	// Common optional fields.
	for _, name := range []string{"messageId", "parentMessageId", "slotId", "time"} {
		if value, present := event[name]; present {
			if _, ok := value.(string); !ok {
				return errInvalidEvent
			}
		}
	}
	if value, present := event["auditOnly"]; present {
		if _, ok := value.(bool); !ok {
			return errInvalidEvent
		}
	}
	if value, present := event["contextState"]; present {
		if !validateContextState(value) {
			return errInvalidEvent
		}
	}
	if value, present := event["metadata"]; present {
		metadata, ok := value.(map[string]any)
		if !ok {
			return errInvalidEvent
		}
		if eventType == "user_message" && isQueuedReceipt(event, metadata) {
			return errInvalidEvent
		}
	}
	if value, present := event["runtime"]; present {
		if !validateRuntime(value) {
			return errInvalidEvent
		}
	}
	if value, present := event["importSource"]; present {
		if !validateImportSource(value) {
			return errInvalidEvent
		}
	}
	if eventType == "user_message" {
		if value, present := event["attachments"]; present {
			if !validateAttachments(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["skills"]; present {
			if !validateStringArray(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["preparationUsage"]; present {
			if !validateRecordArray(value) {
				return errInvalidEvent
			}
		}
	} else {
		if value, present := event["reasoningContent"]; present {
			if _, ok := value.(string); !ok {
				return errInvalidEvent
			}
		}
		for _, name := range []string{"replyToMessageId", "retryOfMessageId"} {
			if value, present := event[name]; present {
				if _, ok := value.(string); !ok {
					return errInvalidEvent
				}
			}
		}
		if value, present := event["reasoningBlocks"]; present {
			if !validateReasoningBlocks(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["usage"]; present {
			if !validateRecord(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["relatedUsage"]; present {
			if !validateRecordArray(value) {
				return errInvalidEvent
			}
		}
	}
	return nil
}

func isQueuedReceipt(event map[string]any, metadata map[string]any) bool {
	auditOnly, _ := event["auditOnly"].(bool)
	if !auditOnly {
		return false
	}
	delivery, _ := metadata["queuedDelivery"].(string)
	return delivery == "steer" || delivery == "queue"
}

func validateRuntime(value any) bool {
	candidate, ok := value.(map[string]any)
	if !ok {
		return false
	}
	eventID, ok := candidate["eventId"].(string)
	if !ok || eventID == "" {
		return false
	}
	eventSeq, ok := candidate["eventSeq"]
	if !ok || !isSafePositiveInteger(eventSeq) {
		return false
	}
	for _, name := range []string{"runId", "turnId"} {
		if v, present := candidate[name]; present {
			s, ok := v.(string)
			if !ok || s == "" {
				return false
			}
		}
	}
	return true
}

func parseSafeInteger(value any) (float64, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	parsed, err := strconv.ParseFloat(number.String(), 64)
	if math.IsNaN(parsed) || math.IsInf(parsed, 0) {
		return 0, false
	}
	if err != nil && parsed != 0 {
		return 0, false
	}
	if parsed != math.Trunc(parsed) || math.Abs(parsed) > 9007199254740991 {
		return 0, false
	}
	return parsed, true
}

func isSafePositiveInteger(value any) bool {
	parsed, ok := parseSafeInteger(value)
	return ok && parsed >= 1
}

func validateImportSource(value any) bool {
	candidate, ok := value.(map[string]any)
	if !ok {
		return false
	}
	format, ok := candidate["format"].(string)
	if !ok || (format != "claude" && format != "chatgpt" && format != "codex") {
		return false
	}
	if v, present := candidate["record"]; !present || !isPositiveInteger(v) {
		return false
	}
	for _, name := range []string{"conversationId", "toolCallId", "messageId", "parentMessageId"} {
		if v, present := candidate[name]; present {
			s, ok := v.(string)
			if !ok || s == "" {
				return false
			}
		}
	}
	return true
}

func isPositiveInteger(value any) bool {
	parsed, ok := parseSafeInteger(value)
	return ok && parsed >= 1
}

func validateAttachments(value any) bool {
	items, ok := value.([]any)
	if !ok {
		return false
	}
	for _, item := range items {
		entry, ok := item.(map[string]any)
		if !ok {
			return false
		}
		for _, name := range []string{"name", "mimeType", "path"} {
			if _, ok := entry[name].(string); !ok {
				return false
			}
		}
		if size, present := entry["size"]; present {
			parsed, ok := parseSafeInteger(size)
			if !ok || parsed < 0 {
				return false
			}
		}
	}
	return true
}

func validateStringArray(value any) bool {
	items, ok := value.([]any)
	if !ok {
		return false
	}
	for _, item := range items {
		if _, ok := item.(string); !ok {
			return false
		}
	}
	return true
}

func validateRecord(value any) bool {
	_, ok := value.(map[string]any)
	return ok
}

func validateRecordArray(value any) bool {
	items, ok := value.([]any)
	if !ok {
		return false
	}
	for _, item := range items {
		if _, ok := item.(map[string]any); !ok {
			return false
		}
	}
	return true
}

func validateReasoningBlocks(value any) bool {
	items, ok := value.([]any)
	if !ok {
		return false
	}
	for _, item := range items {
		block, ok := item.(map[string]any)
		if !ok {
			return false
		}
		if _, ok := block["text"].(string); !ok {
			return false
		}
		if options, present := block["providerOptions"]; present {
			if _, ok := options.(map[string]any); !ok {
				return false
			}
		}
	}
	return true
}
