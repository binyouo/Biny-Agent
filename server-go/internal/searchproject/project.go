package searchproject

import (
	"context"
	"fmt"
	"strings"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

const (
	// MaxSessionEventLineBytes mirrors maxSessionEventLineBytes in limits.ts.
	MaxSessionEventLineBytes = sessioncore.MaxSessionEventLineBytes

	// maxLineNestingDepth keeps every accepted line within encoding/json's
	// 10000-level limit while leaving room for the result wrapper.
	maxLineNestingDepth = sessioncore.MaxLineNestingDepth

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
	decoded, err := sessioncore.DecodeUTF8Context(ctx, lineBytes)
	if err != nil {
		return Row{}, false, err
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	text := sessioncore.TrimJS(decoded)
	if text == "" {
		return Row{}, false, nil
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	analysis, err := sessioncore.AnalyzeJSONContext(ctx, text)
	if err != nil {
		return Row{}, false, err
	}
	if !analysis.Valid {
		return Row{}, false, nil
	}
	if analysis.LoneSurrogate {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedLoneSurrogate,
			fmt.Sprintf("line %d contains an unpaired surrogate escape", lineNumber),
		)
	}
	if analysis.MaxDepth > maxLineNestingDepth {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedNestingDepth,
			fmt.Sprintf("line %d exceeds the JSON nesting depth limit of %d", lineNumber, maxLineNestingDepth),
		)
	}
	if analysis.ProtoKey {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedProtoKey,
			fmt.Sprintf("line %d contains a __proto__ key", lineNumber),
		)
	}
	if analysis.NumberNotation {
		return Row{}, false, protocol.NewError(
			protocol.CodeUnsupportedNumberNotation,
			fmt.Sprintf("line %d contains an unsupported number notation", lineNumber),
		)
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	value, ok := sessioncore.ParseJSONValue(text)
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
	if contextState, present := event["contextState"]; present && sessioncore.HasUnsupportedContextTimestamp(contextState) {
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
		content, err = sessioncore.PublicAssistantMessageContext(ctx, content)
		if err != nil {
			return Row{}, false, err
		}
	}
	if sessioncore.TrimJS(content) == "" {
		return Row{}, false, nil
	}
	if err := ctx.Err(); err != nil {
		return Row{}, false, err
	}
	tokens, err := sessioncore.TokenizeMemoryTextContext(ctx, content, MaxSessionEventLineBytes)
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
		if !sessioncore.ValidateContextState(value) {
			return errInvalidEvent
		}
	}
	if value, present := event["metadata"]; present {
		metadata, ok := value.(map[string]any)
		if !ok {
			return errInvalidEvent
		}
		if eventType == "user_message" && sessioncore.IsQueuedReceipt(event, metadata) {
			return errInvalidEvent
		}
	}
	if value, present := event["runtime"]; present {
		if !sessioncore.ValidateRuntime(value) {
			return errInvalidEvent
		}
	}
	if value, present := event["importSource"]; present {
		if !sessioncore.ValidateImportSource(value) {
			return errInvalidEvent
		}
	}
	if eventType == "user_message" {
		if value, present := event["attachments"]; present {
			if !sessioncore.ValidateAttachments(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["skills"]; present {
			if !sessioncore.ValidateStringArray(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["preparationUsage"]; present {
			if !sessioncore.ValidateRecordArray(value) {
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
			if !sessioncore.ValidateReasoningBlocks(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["usage"]; present {
			if !sessioncore.ValidateRecord(value) {
				return errInvalidEvent
			}
		}
		if value, present := event["relatedUsage"]; present {
			if !sessioncore.ValidateRecordArray(value) {
				return errInvalidEvent
			}
		}
	}
	return nil
}
