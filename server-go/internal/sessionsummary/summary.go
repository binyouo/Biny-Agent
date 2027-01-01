package sessionsummary

import (
	"context"
	"encoding/json"

	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessionfile"
)

// LineRange is the location of a turn_status line in the raw file.
type LineRange struct {
	Line   int64 `json:"line"`
	Offset int64 `json:"offset"`
	Length int64 `json:"length"`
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

type lineHook func(lineNumber int64) error

// summaryCollector accumulates the summary fields from scanned lines and calls
// the optional per-line hook after each line, preserving the original order.
type summaryCollector struct {
	parsed parsedSummary
	hook   lineHook
}

func (c *summaryCollector) onLine(line sessionfile.Line) error {
	if line.Event == nil {
		if c.hook != nil {
			return c.hook(line.Number)
		}
		return nil
	}
	event := line.Event
	c.parsed.eventCount++
	if timeValue, present := event["time"]; present {
		timeText, _ := timeValue.(string)
		if c.parsed.firstTime == nil {
			first := timeText
			c.parsed.firstTime = &first
		}
		last := timeText
		c.parsed.lastTime = &last
	}
	eventType, _ := event["type"].(string)
	if !c.parsed.hasUserMessage && eventType == "user_message" {
		metadata, _ := event["metadata"].(map[string]any)
		if !sessioncore.IsQueuedReceipt(event, metadata) {
			content, _ := event["content"].(string)
			c.parsed.hasUserMessage = true
			c.parsed.firstUserMessage = PublicUserMessage(content)
		}
	}
	if eventType == "assistant_message" {
		if content, _ := event["content"].(string); content != "" {
			c.parsed.lastAssistantContent = content
		}
	}
	if eventType == "turn_status" {
		c.parsed.lastTurnStatus = &LineRange{
			Line:   line.Number,
			Offset: line.Offset,
			Length: line.Length,
		}
	}
	if c.hook != nil {
		return c.hook(line.Number)
	}
	return nil
}

// summarizeBytes mirrors readSessionSummarySnapshot's line loop. It expects
// data to be the bytes read from the start of the file up to the requested
// size; all lines in an accepted file are LF-terminated.
func summarizeBytes(ctx context.Context, data []byte) (parsedSummary, error) {
	return summarizeBytesWithHook(ctx, data, nil)
}

func summarizeBytesWithHook(ctx context.Context, data []byte, hook lineHook) (parsedSummary, error) {
	collector := &summaryCollector{hook: hook}
	if err := sessionfile.ScanBytes(ctx, data, sessionfile.ReadOptions{}, collector.onLine); err != nil {
		return parsedSummary{}, err
	}
	return collector.parsed, nil
}

// Handle parses raw params and computes the session summary.
func Handle(ctx context.Context, rawParams json.RawMessage) (Summary, error) {
	request, err := ParseParams(rawParams)
	if err != nil {
		return Summary{}, err
	}
	return ReadSummary(ctx, request)
}

func ReadSummary(ctx context.Context, request Request) (Summary, error) {
	return readSummaryWithHook(ctx, request, nil)
}

func readSummaryWithHook(ctx context.Context, request Request, hook lineHook) (Summary, error) {
	collector := &summaryCollector{hook: hook}
	result, err := sessionfile.Read(ctx, request, sessionfile.ReadOptions{
		Method: "session.summary",
		OnLine: collector.onLine,
	})
	if err != nil {
		return Summary{}, err
	}
	parsed := collector.parsed
	return Summary{
		HasUserMessage:       parsed.hasUserMessage,
		FirstUserMessage:     parsed.firstUserMessage,
		LastAssistantMessage: sessioncorePublicAssistant(parsed.lastAssistantContent),
		LastTurnStatus:       parsed.lastTurnStatus,
		EventCount:           parsed.eventCount,
		FirstTime:            parsed.firstTime,
		LastTime:             parsed.lastTime,
		File:                 result.File,
	}, nil
}

func sessioncorePublicAssistant(content string) string {
	return sessioncore.PublicAssistantMessage(content)
}
