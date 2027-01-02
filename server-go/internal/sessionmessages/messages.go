// Package sessionmessages computes the source lines for one page of session
// messages. It returns only positions; TypeScript parses and renders the text.
package sessionmessages

import (
	"bytes"
	"context"
	"encoding/json"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessionfile"
)

const (
	// MaxNestingDepth is lower than session.summary's limit because TypeScript
	// stringifies tool results outside the page too, and Node 22 overflows on
	// deeply nested arrays that Node 26 still accepts.
	MaxNestingDepth = 1000
	// MaxEvents mirrors limits.ts maxSessionEvents.
	MaxEvents = 50000
	// MaxPageSources is the contract's page source limit.
	MaxPageSources = 50000
)

// Reason codes this method adds to the ones shared through sessionfile.
const (
	CodeUnsupportedInvalidHistory = "unsupported_invalid_history"
	CodeUnsupportedOpenToolCall   = "unsupported_open_tool_call"
	CodeUnsupportedPageSize       = "unsupported_page_size"
)

// Request is a validated session.messages request.
type Request struct {
	sessionfile.Request
	Offset  int64
	Limit   int64
	FromEnd bool
}

// LineRange is one source line location.
type LineRange struct {
	Line   int64 `json:"line"`
	Offset int64 `json:"offset"`
	Length int64 `json:"length"`
}

// Message is one projected message's source lines and omitted tool-call parts.
type Message struct {
	Kind    string      `json:"kind"`
	Sources []LineRange `json:"sources"`
	Omitted []int       `json:"omitted"`
}

// Result is the page returned by session.messages.
type Result struct {
	Total    int64                    `json:"total"`
	Offset   int64                    `json:"offset"`
	Messages []Message                `json:"messages"`
	File     sessionfile.FileIdentity `json:"file"`
}

// ParseParams validates session.messages params in contract order.
func ParseParams(raw json.RawMessage) (Request, error) {
	var request Request
	base, err := sessionfile.ParseParamsWith(raw, "session.messages", func(fields map[string]json.RawMessage) error {
		offset, err := sessionfile.ParseDecimalParam(fields, "offset", 0, 9007199254740991)
		if err != nil {
			return err
		}
		limit, err := sessionfile.ParseDecimalParam(fields, "limit", 1, 200)
		if err != nil {
			return err
		}
		rawFromEnd, ok := fields["fromEnd"]
		if !ok {
			return protocol.InvalidRequest("params.fromEnd is required")
		}
		trimmed := bytes.TrimSpace(rawFromEnd)
		if !bytes.Equal(trimmed, []byte("true")) && !bytes.Equal(trimmed, []byte("false")) {
			return protocol.InvalidRequest("params.fromEnd must be a boolean")
		}
		request.Offset = offset
		request.Limit = limit
		request.FromEnd = bytes.Equal(trimmed, []byte("true"))
		return nil
	})
	if err != nil {
		return Request{}, err
	}
	request.Request = base
	return request, nil
}

// Handle parses raw params and computes the page.
func Handle(ctx context.Context, rawParams json.RawMessage) (Result, error) {
	request, err := ParseParams(rawParams)
	if err != nil {
		return Result{}, err
	}
	return ReadMessages(ctx, request)
}

// ReadMessages reads and validates the session file, then projects and pages it.
//
// 结果可能放不进一帧：omitted 最多约 16.5 MB（同一个已丢弃的编号在一行里重复约 31 万次，共 8 行），
// 页内重复的来源行还能再加约 2.2 MB。这里不预先估算，编码后由 server 统一以 frame_too_large 拒绝。
func ReadMessages(ctx context.Context, request Request) (Result, error) {
	return readMessagesWithHook(ctx, request, nil)
}

func readMessagesWithHook(ctx context.Context, request Request, hook func(lineNumber int64) error) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	var events []eventLine
	var count int64
	overflow := false
	readResult, err := sessionfile.Read(ctx, request.Request, sessionfile.ReadOptions{
		Method:          "session.messages",
		MaxNestingDepth: MaxNestingDepth,
		OnLine: func(line sessionfile.Line) error {
			if line.Event != nil {
				count++
				if count > MaxEvents {
					// 仍要让 ScanBytes 校验后面的行：行错误先于 invalid_history。
					overflow = true
					events = nil
				} else {
					events = append(events, eventLine{
						event: line.Event,
						line:  LineRange{Line: line.Number, Offset: line.Offset, Length: line.Length},
					})
				}
			}
			if hook != nil {
				return hook(line.Number)
			}
			return nil
		},
	})
	if err != nil {
		return Result{}, err
	}
	if overflow {
		return Result{}, protocol.NewError(CodeUnsupportedInvalidHistory, "session has too many events")
	}
	discarded, err := validateHistory(ctx, events)
	if err != nil {
		return Result{}, err
	}
	projected, err := projectMessages(ctx, events, discarded)
	if err != nil {
		return Result{}, err
	}

	total := int64(len(projected))
	offset := request.Offset
	if request.FromEnd {
		offset = total - request.Limit
		if offset < 0 {
			offset = 0
		}
	}
	start := offset
	if start > total {
		start = total
	}
	end := offset + request.Limit
	if end > total {
		end = total
	}
	if end < start {
		end = start
	}
	var page []projectedMessage
	if start < end {
		page = projected[start:end]
	}

	sourceCount := 0
	for _, message := range page {
		if err := checkContext(ctx); err != nil {
			return Result{}, err
		}
		if message.kind == "toolCalls" {
			sourceCount += len(message.multi)
		} else {
			sourceCount++
		}
		if sourceCount > MaxPageSources {
			return Result{}, protocol.NewError(CodeUnsupportedPageSize, "page sources exceed the maximum")
		}
	}

	messages := make([]Message, 0, len(page))
	for _, message := range page {
		sources := message.multi
		if message.kind != "toolCalls" {
			sources = []LineRange{message.single}
		}
		if sources == nil {
			sources = []LineRange{}
		}
		omitted := message.omitted
		if omitted == nil {
			omitted = []int{}
		}
		messages = append(messages, Message{Kind: message.kind, Sources: sources, Omitted: omitted})
	}
	return Result{Total: total, Offset: offset, Messages: messages, File: readResult.File}, nil
}
