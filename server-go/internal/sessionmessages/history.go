package sessionmessages

import (
	"context"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessionfile"
)

type eventLine struct {
	event map[string]any
	line  LineRange
}

func eventType(event map[string]any) string {
	text, _ := event["type"].(string)
	return text
}

func boolField(event map[string]any, key string) bool {
	flag, _ := event[key].(bool)
	return flag
}

func stringField(object map[string]any, key string) (string, bool) {
	value, present := object[key]
	if !present {
		return "", false
	}
	text, ok := value.(string)
	return text, ok
}

func invalidHistory() error {
	return protocol.NewError(CodeUnsupportedInvalidHistory, "invalid session history")
}

func openToolCall() error {
	return protocol.NewError(CodeUnsupportedOpenToolCall, "session has an open tool call")
}

func checkContext(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return sessionfile.ContextError(err)
	}
	return nil
}

// validateHistory enforces README sections 5.2 through 5.5 and returns the
// discarded tool call ids used by the projection.
func validateHistory(ctx context.Context, events []eventLine) (map[string]bool, error) {
	seenRuntimeIDs := map[string]bool{}
	hasPrevious := false
	var previousSequence int64
	hasRuntime := false
	for _, record := range events {
		if err := checkContext(ctx); err != nil {
			return nil, err
		}
		rawRuntime, present := record.event["runtime"]
		if !present {
			continue
		}
		hasRuntime = true
		runtime, ok := rawRuntime.(map[string]any)
		if !ok {
			return nil, invalidHistory()
		}
		eventID, _ := runtime["eventId"].(string)
		if seenRuntimeIDs[eventID] {
			return nil, invalidHistory()
		}
		sequence, ok := sessioncore.ParseSafeInteger(runtime["eventSeq"])
		if !ok {
			return nil, invalidHistory()
		}
		current := int64(sequence)
		if hasPrevious && current != previousSequence+1 {
			return nil, invalidHistory()
		}
		seenRuntimeIDs[eventID] = true
		previousSequence = current
		hasPrevious = true
	}

	for _, record := range events {
		if err := checkContext(ctx); err != nil {
			return nil, err
		}
		kind := eventType(record.event)
		if kind != "tool_call" && kind != "tool_result" {
			continue
		}
		if boolField(record.event, "auditOnly") {
			continue
		}
		id, _ := stringField(record.event, "toolCallId")
		if id == "" {
			return nil, invalidHistory()
		}
	}

	if hasRuntime {
		if err := validateToolPairing(ctx, events); err != nil {
			return nil, err
		}
	}
	return validateToolOutcomes(ctx, events)
}

type pairingEntry struct {
	tool      string
	turnID    string
	hasTurn   bool
	opID      string
	hasOp     bool
	canonical bool
}

func validateToolPairing(ctx context.Context, events []eventLine) error {
	calls := map[string]*pairingEntry{}
	for _, record := range events {
		if err := checkContext(ctx); err != nil {
			return err
		}
		event := record.event
		if eventType(event) != "tool_call" {
			continue
		}
		if _, hasRuntime := event["runtime"]; hasRuntime {
			continue
		}
		id, hasID := stringField(event, "toolCallId")
		if !hasID || id == "" {
			continue
		}
		if _, exists := calls[id]; exists {
			continue
		}
		tool, _ := stringField(event, "tool")
		calls[id] = &pairingEntry{tool: tool}
	}
	runtimeResults := map[string]bool{}
	for _, record := range events {
		if err := checkContext(ctx); err != nil {
			return err
		}
		event := record.event
		rawRuntime, hasRuntime := event["runtime"]
		if !hasRuntime {
			continue
		}
		runtime, ok := rawRuntime.(map[string]any)
		if !ok {
			return invalidHistory()
		}
		switch eventType(event) {
		case "tool_call":
			id, hasID := stringField(event, "toolCallId")
			if !hasID || id == "" {
				continue
			}
			if existing := calls[id]; existing != nil && existing.canonical {
				return invalidHistory()
			}
			tool, _ := stringField(event, "tool")
			turnID, hasTurn := stringField(runtime, "turnId")
			calls[id] = &pairingEntry{tool: tool, turnID: turnID, hasTurn: hasTurn, canonical: true}
		case "tool_execution":
			id, _ := stringField(event, "toolCallId")
			entry := calls[id]
			if entry == nil {
				return invalidHistory()
			}
			tool, _ := stringField(event, "tool")
			if entry.tool != tool {
				return invalidHistory()
			}
			runtimeTurnID, hasRuntimeTurn := stringField(runtime, "turnId")
			if entry.hasTurn && (!hasRuntimeTurn || runtimeTurnID != entry.turnID) {
				return invalidHistory()
			}
			operationID, _ := stringField(event, "operationId")
			if entry.hasOp && entry.opID != operationID {
				return invalidHistory()
			}
			entry.opID = operationID
			entry.hasOp = true
		case "tool_result":
			id, hasID := stringField(event, "toolCallId")
			if !hasID || id == "" {
				continue
			}
			entry := calls[id]
			if entry == nil {
				return invalidHistory()
			}
			tool, _ := stringField(event, "tool")
			if entry.tool != tool {
				return invalidHistory()
			}
			if runtimeResults[id] {
				return invalidHistory()
			}
			if operationID, hasOperation := stringField(event, "operationId"); hasOperation {
				if entry.hasOp && entry.opID != operationID {
					return invalidHistory()
				}
				entry.opID = operationID
				entry.hasOp = true
			}
			runtimeResults[id] = true
		}
	}
	return nil
}

type ledgerEntry struct {
	hasResult     bool
	lifecycleSeen bool
	hasOp         bool
	opID          string
	hasChange     bool
	discarded     bool
}

func validateToolOutcomes(ctx context.Context, events []eventLine) (map[string]bool, error) {
	ledger := map[string]*ledgerEntry{}
	ensure := func(id string) *ledgerEntry {
		if entry := ledger[id]; entry != nil {
			return entry
		}
		entry := &ledgerEntry{}
		ledger[id] = entry
		return entry
	}
	for _, record := range events {
		if err := checkContext(ctx); err != nil {
			return nil, err
		}
		event := record.event
		switch eventType(event) {
		case "agent_message":
			message, ok := event["message"].(map[string]any)
			if !ok {
				return nil, invalidHistory()
			}
			role, _ := stringField(message, "role")
			if role == "assistant" {
				content, _ := message["content"].([]any)
				for _, item := range content {
					part, ok := item.(map[string]any)
					if !ok || part["type"] != "toolCall" {
						continue
					}
					id, _ := stringField(part, "id")
					if id == "" {
						return nil, invalidHistory()
					}
					ensure(id)
				}
			} else {
				id, _ := stringField(message, "toolCallId")
				if entry := ledger[id]; entry != nil {
					entry.hasResult = true
				}
			}
		case "tool_call":
			if boolField(event, "auditOnly") {
				continue
			}
			id, _ := stringField(event, "toolCallId")
			ensure(id)
		case "tool_execution":
			id, _ := stringField(event, "toolCallId")
			if id == "" {
				return nil, invalidHistory()
			}
			if _, hasChange := event["change"]; hasChange {
				entry := ledger[id]
				if entry == nil {
					return nil, invalidHistory()
				}
				state, _ := stringField(event, "state")
				if state != "side_effect_committed" || entry.hasChange {
					return nil, invalidHistory()
				}
				entry.hasChange = true
			}
			entry := ledger[id]
			if entry == nil {
				entry = ensure(id)
			}
			operationID, _ := stringField(event, "operationId")
			if entry.lifecycleSeen && (!entry.hasOp || entry.opID != operationID) {
				return nil, invalidHistory()
			}
			entry.opID = operationID
			entry.hasOp = true
			entry.lifecycleSeen = true
		case "tool_result":
			id, _ := stringField(event, "toolCallId")
			if id == "" {
				continue
			}
			entry := ledger[id]
			if entry == nil {
				continue
			}
			entry.hasResult = true
			status, _ := stringField(event, "executionStatus")
			if status == "cancelled" {
				if result, ok := event["result"].(map[string]any); ok {
					if resultStatus, ok := stringField(result, "status"); ok && resultStatus == "skipped" {
						entry.discarded = true
						entry.lifecycleSeen = true
					}
				}
			}
		}
	}
	discarded := map[string]bool{}
	for id, entry := range ledger {
		if !entry.hasResult {
			return nil, openToolCall()
		}
		if entry.discarded {
			discarded[id] = true
		}
	}
	return discarded, nil
}
