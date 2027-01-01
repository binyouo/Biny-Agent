package sessionsummary

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

const (
	MaxFileBytes          = 128 * 1024 * 1024
	MaxEventLineBytes     = sessioncore.MaxSessionEventLineBytes
	maxLineNestingDepth   = sessioncore.MaxLineNestingDepth
	sessionReadChunkBytes = 64 * 1024
)

// Existing reason codes shared with read.page and search.project.
const (
	CodeUnsupportedPlatform        = "unsupported_platform"
	CodeUnsupportedLoneSurrogate   = "unsupported_lone_surrogate"
	CodeUnsupportedPath            = "unsupported_path"
	CodeUnsupportedFileAccess      = "unsupported_file_access"
	CodeUnsupportedFileBinding     = "unsupported_file_binding"
	CodeUnsupportedFileSize        = "unsupported_file_size"
	CodeUnsupportedFileTail        = "unsupported_file_tail"
	CodeUnsupportedLineLength      = "unsupported_line_length"
	CodeUnsupportedNestingDepth    = "unsupported_nesting_depth"
	CodeUnsupportedProtoKey        = "unsupported_proto_key"
	CodeUnsupportedNumberNotation  = "unsupported_number_notation"
	CodeUnsupportedTimestampFormat = "unsupported_timestamp_format"
	CodeUnsupportedInvalidEvent    = "unsupported_invalid_event"
	CodeUnsupportedFileChange      = "unsupported_file_change"
)

// LineRange is the location of a turn_status line in the raw file.
type LineRange struct {
	Line   int64 `json:"line"`
	Offset int64 `json:"offset"`
	Length int64 `json:"length"`
}

// FileIdentity is the initial fstat snapshot returned with the summary.
type FileIdentity struct {
	Dev     string `json:"dev"`
	Ino     string `json:"ino"`
	Size    string `json:"size"`
	MtimeNs string `json:"mtimeNs"`
	CtimeNs string `json:"ctimeNs"`
}

// Summary is the Go-side result of reading one session file.
type Summary struct {
	HasUserMessage       bool         `json:"hasUserMessage"`
	FirstUserMessage     string       `json:"firstUserMessage"`
	LastAssistantMessage string       `json:"lastAssistantMessage"`
	LastTurnStatus       *LineRange   `json:"lastTurnStatus"`
	EventCount           int64        `json:"eventCount"`
	FirstTime            *string      `json:"firstTime"`
	LastTime             *string      `json:"lastTime"`
	File                 FileIdentity `json:"file"`
}

type parsedSummary struct {
	hasUserMessage       bool
	firstUserMessage     string
	lastAssistantContent string
	lastTurnStatus       *LineRange
	eventCount           int64
	firstTime            *string
	lastTime             *string
}

func lineError(code string, lineNumber int64, detail string) error {
	return protocol.NewError(code, fmt.Sprintf("line %d: %s", lineNumber, detail))
}

type lineHook func(lineNumber int64) error

// summarizeBytes mirrors readSessionSummarySnapshot's line loop. It expects
// data to be the bytes read from the start of the file up to the requested
// size; all lines in an accepted file are LF-terminated.
func summarizeBytes(ctx context.Context, data []byte) (parsedSummary, error) {
	return summarizeBytesWithHook(ctx, data, nil)
}

func summarizeBytesWithHook(ctx context.Context, data []byte, hook lineHook) (parsedSummary, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	var result parsedSummary
	start := 0
	var lineNumber int64
	for start < len(data) {
		if err := ctx.Err(); err != nil {
			return parsedSummary{}, contextError(err)
		}
		newlineOffset := bytes.IndexByte(data[start:], '\n')
		if newlineOffset < 0 {
			return parsedSummary{}, protocol.NewError(CodeUnsupportedFileTail, "file does not end with LF")
		}
		newline := start + newlineOffset
		lineNumber++
		lineBytes := data[start:newline]
		lineStart := int64(start)
		start = newline + 1
		if len(lineBytes) == 0 {
			if hook != nil {
				if err := hook(lineNumber); err != nil {
					return parsedSummary{}, err
				}
			}
			continue
		}
		if len(lineBytes) > MaxEventLineBytes {
			return parsedSummary{}, lineError(CodeUnsupportedLineLength, lineNumber, "line exceeds the maximum size")
		}
		if err := ctx.Err(); err != nil {
			return parsedSummary{}, contextError(err)
		}
		text, err := sessioncore.DecodeUTF8Context(ctx, lineBytes)
		if err != nil {
			return parsedSummary{}, contextError(err)
		}
		if len(text) > MaxEventLineBytes {
			return parsedSummary{}, lineError(CodeUnsupportedLineLength, lineNumber, "decoded line exceeds the maximum size")
		}
		if !utf8.Valid(lineBytes) {
			return parsedSummary{}, lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid UTF-8")
		}
		if err := ctx.Err(); err != nil {
			return parsedSummary{}, contextError(err)
		}
		analysis, err := sessioncore.AnalyzeJSONContext(ctx, text)
		if err != nil {
			return parsedSummary{}, contextError(err)
		}
		if !analysis.Valid {
			return parsedSummary{}, lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid JSON")
		}
		if analysis.LoneSurrogate {
			return parsedSummary{}, lineError(CodeUnsupportedLoneSurrogate, lineNumber, "unpaired surrogate escape")
		}
		if analysis.MaxDepth > maxLineNestingDepth {
			return parsedSummary{}, lineError(CodeUnsupportedNestingDepth, lineNumber, "nesting depth exceeds limit")
		}
		if analysis.ProtoKey {
			return parsedSummary{}, lineError(CodeUnsupportedProtoKey, lineNumber, "__proto__ key")
		}
		if analysis.NumberNotation {
			return parsedSummary{}, lineError(CodeUnsupportedNumberNotation, lineNumber, "unsupported number notation")
		}
		if err := ctx.Err(); err != nil {
			return parsedSummary{}, contextError(err)
		}
		value, ok := sessioncore.ParseJSONValue(text)
		if !ok {
			return parsedSummary{}, lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid JSON")
		}
		event, ok := value.(map[string]any)
		if ok && hasUnsupportedEventTimestamp(event) {
			return parsedSummary{}, lineError(CodeUnsupportedTimestampFormat, lineNumber, "timestamp outside the supported format")
		}
		if !ok || !validateEventRecord(event) {
			return parsedSummary{}, lineError(CodeUnsupportedInvalidEvent, lineNumber, "invalid session event")
		}
		if err := ctx.Err(); err != nil {
			return parsedSummary{}, contextError(err)
		}

		result.eventCount++
		if timeValue, present := event["time"]; present {
			timeText, _ := timeValue.(string)
			if result.firstTime == nil {
				first := timeText
				result.firstTime = &first
			}
			last := timeText
			result.lastTime = &last
		}
		eventType, _ := event["type"].(string)
		if !result.hasUserMessage && eventType == "user_message" {
			metadata, _ := event["metadata"].(map[string]any)
			if !sessioncore.IsQueuedReceipt(event, metadata) {
				content, _ := event["content"].(string)
				result.hasUserMessage = true
				result.firstUserMessage = PublicUserMessage(content)
			}
		}
		if eventType == "assistant_message" {
			if content, _ := event["content"].(string); content != "" {
				result.lastAssistantContent = content
			}
		}
		if eventType == "turn_status" {
			result.lastTurnStatus = &LineRange{
				Line:   lineNumber,
				Offset: lineStart,
				Length: int64(len(lineBytes)),
			}
		}
		if hook != nil {
			if err := hook(lineNumber); err != nil {
				return parsedSummary{}, err
			}
		}
	}
	return result, nil
}

func hasUnsupportedEventTimestamp(event map[string]any) bool {
	eventType, _ := event["type"].(string)
	switch eventType {
	case "user_message", "assistant_message":
		if contextState, present := event["contextState"]; present {
			return sessioncore.HasUnsupportedContextTimestamp(contextState)
		}
		return false
	case "context_checkpoint":
		for _, name := range []string{"createdAt", "parentCreatedAt"} {
			value, present := event[name]
			if !present {
				continue
			}
			text, isString := value.(string)
			if !isString {
				continue
			}
			if _, ok := sessioncore.ParseStrictTimestamp(text); !ok {
				return true
			}
		}
	}
	return false
}

func contextError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return protocol.NewError(protocol.CodeDeadlineExceeded, "request deadline exceeded")
	}
	return protocol.NewError(protocol.CodeCancelled, "request cancelled")
}
