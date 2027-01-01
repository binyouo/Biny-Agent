package sessionmessages

import "context"

type projectedMessage struct {
	kind    string
	single  LineRange
	multi   []LineRange
	omitted []int
}

func agentMessage(event map[string]any) map[string]any {
	message, _ := event["message"].(map[string]any)
	return message
}

func agentRole(event map[string]any) string {
	role, _ := stringField(agentMessage(event), "role")
	return role
}

func agentContent(event map[string]any) []any {
	content, _ := agentMessage(event)["content"].([]any)
	return content
}

func agentHasToolCallPart(event map[string]any) bool {
	for _, item := range agentContent(event) {
		part, ok := item.(map[string]any)
		if ok && part["type"] == "toolCall" {
			return true
		}
	}
	return false
}

func hasImportSource(event map[string]any) bool {
	_, present := event["importSource"]
	return present
}

func orderRecoveredResults(ctx context.Context, events []eventLine) ([]eventLine, error) {
	var recovered []eventLine
	base := make([]eventLine, 0, len(events))
	for _, record := range events {
		if err := checkContext(ctx); err != nil {
			return nil, err
		}
		if eventType(record.event) == "tool_result" && boolField(record.event, "recovered") {
			recovered = append(recovered, record)
		} else {
			base = append(base, record)
		}
	}
	if len(recovered) == 0 {
		return events, nil
	}
	// auditOnly 的已恢复结果不影响任何一步，直接丢掉。
	activeRecovered := make([]eventLine, 0, len(recovered))
	missing := map[string]bool{}
	for _, record := range recovered {
		if boolField(record.event, "auditOnly") {
			continue
		}
		activeRecovered = append(activeRecovered, record)
		if id, hasID := stringField(record.event, "toolCallId"); hasID {
			missing[id] = true
		}
	}
	byID := map[string]int{}
	next := len(base)
	for index := len(base) - 1; index >= 0 && len(missing) > 0; index-- {
		if err := checkContext(ctx); err != nil {
			return nil, err
		}
		event := base[index].event
		kind := eventType(event)
		if kind == "tool_call" {
			if id, hasID := stringField(event, "toolCallId"); hasID && missing[id] {
				delete(missing, id)
				byID[id] = next
			}
		} else if kind == "agent_message" && agentRole(event) == "assistant" {
			for _, item := range agentContent(event) {
				part, ok := item.(map[string]any)
				if !ok || part["type"] != "toolCall" {
					continue
				}
				id, _ := part["id"].(string)
				if missing[id] {
					delete(missing, id)
					byID[id] = next
				}
			}
			next = index
		} else if (kind == "user_message" || kind == "assistant_message") && !boolField(event, "auditOnly") {
			next = index
		}
	}
	insertBefore := map[int][]eventLine{}
	for _, record := range activeRecovered {
		boundary := len(base)
		if id, hasID := stringField(record.event, "toolCallId"); hasID {
			if position, ok := byID[id]; ok {
				boundary = position
			}
		}
		insertBefore[boundary] = append(insertBefore[boundary], record)
	}
	ordered := make([]eventLine, 0, len(events))
	for index := 0; index <= len(base); index++ {
		ordered = append(ordered, insertBefore[index]...)
		if index < len(base) {
			ordered = append(ordered, base[index])
		}
	}
	return ordered, nil
}

func runtimeRunID(event map[string]any) (string, bool) {
	rawRuntime, present := event["runtime"]
	if !present {
		return "", false
	}
	runtime, ok := rawRuntime.(map[string]any)
	if !ok {
		return "", false
	}
	runID, hasRun := stringField(runtime, "runId")
	if !hasRun || runID == "" {
		return "", false
	}
	return runID, true
}

func retainEvents(ctx context.Context, ordered []eventLine, nodes []treeNode, activeIDs map[string]bool) ([]bool, []int, error) {
	kept := make([]bool, len(ordered))
	keptIndices := make([]int, 0, len(ordered))
	if len(nodes) == 0 {
		for index := range ordered {
			if err := checkContext(ctx); err != nil {
				return nil, nil, err
			}
			kept[index] = true
			keptIndices = append(keptIndices, index)
		}
		return kept, keptIndices, nil
	}
	messageTreeIDs := map[string]bool{}
	for _, node := range nodes {
		messageTreeIDs[node.id] = true
	}
	activeRuns := map[string]bool{}
	for _, node := range nodes {
		if !activeIDs[node.id] {
			continue
		}
		if runID, ok := runtimeRunID(ordered[node.eventIndex].event); ok {
			activeRuns[runID] = true
		}
	}
	for index, record := range ordered {
		if err := checkContext(ctx); err != nil {
			return nil, nil, err
		}
		event := record.event
		kind := eventType(event)
		keep := false
		switch kind {
		case "message_version_selected":
			keep = true
		case "user_message", "agent_message":
			if id, hasID := stringField(event, "messageId"); hasID {
				keep = activeIDs[id]
			} else {
				keep = true
			}
		case "assistant_message", "message_metadata":
			if id, hasID := stringField(event, "messageId"); hasID {
				keep = !messageTreeIDs[id] || activeIDs[id]
			} else {
				keep = runtimeAllowed(event, activeRuns)
			}
		default:
			keep = runtimeAllowed(event, activeRuns)
		}
		if keep {
			kept[index] = true
			keptIndices = append(keptIndices, index)
		}
	}
	return kept, keptIndices, nil
}

func runtimeAllowed(event map[string]any, activeRuns map[string]bool) bool {
	runID, ok := runtimeRunID(event)
	if !ok || len(activeRuns) == 0 {
		return true
	}
	return activeRuns[runID]
}

func findTailBatch(ctx context.Context, ordered []eventLine, kept []bool) (map[int]bool, error) {
	tailBatch := map[int]bool{}
	frontier := -1
	var calls []int
	settle := func() {
		if frontier < 0 || !kept[frontier] {
			return
		}
		event := ordered[frontier].event
		if eventType(event) != "agent_message" || agentRole(event) != "assistant" {
			return
		}
		if !agentHasToolCallPart(event) {
			return
		}
		for _, index := range calls {
			if kept[index] {
				tailBatch[index] = true
			}
		}
	}
	for index, record := range ordered {
		if err := checkContext(ctx); err != nil {
			return nil, err
		}
		event := record.event
		kind := eventType(event)
		if (kind == "user_message" && !boolField(event, "auditOnly")) || kind == "turn_interrupted" {
			settle()
			frontier = -1
			calls = nil
		} else if kind == "agent_message" && agentRole(event) == "assistant" {
			frontier = index
			calls = nil
		} else if frontier >= 0 && kind == "tool_call" && !boolField(event, "auditOnly") && !hasImportSource(event) {
			calls = append(calls, index)
		}
	}
	settle()
	return tailBatch, nil
}

type completedItem struct {
	eventIndex int
	synthetic  bool
	sourceLine LineRange
	toolCallID string
}

func completeCanonicalResults(ctx context.Context, ordered []eventLine, keptIndices []int) ([]completedItem, map[string]bool, map[string]bool, error) {
	canonicalResults := map[string]bool{}
	auditedResults := map[string]int{}
	for _, index := range keptIndices {
		if err := checkContext(ctx); err != nil {
			return nil, nil, nil, err
		}
		event := ordered[index].event
		if eventType(event) == "agent_message" {
			message := agentMessage(event)
			if role, _ := stringField(message, "role"); role == "toolResult" {
				id, _ := stringField(message, "toolCallId")
				canonicalResults[id] = true
			}
		} else if eventType(event) == "tool_result" && !boolField(event, "auditOnly") {
			if id, hasID := stringField(event, "toolCallId"); hasID && id != "" {
				auditedResults[id] = index
			}
		}
	}
	canonicalCalls := map[string]bool{}
	completed := make([]completedItem, 0, len(keptIndices))
	for _, index := range keptIndices {
		if err := checkContext(ctx); err != nil {
			return nil, nil, nil, err
		}
		event := ordered[index].event
		completed = append(completed, completedItem{eventIndex: index})
		if eventType(event) != "agent_message" {
			continue
		}
		message := agentMessage(event)
		role, _ := stringField(message, "role")
		if role != "assistant" {
			continue
		}
		for _, item := range agentContent(event) {
			part, ok := item.(map[string]any)
			if !ok || part["type"] != "toolCall" {
				continue
			}
			id, _ := stringField(part, "id")
			canonicalCalls[id] = true
			if canonicalResults[id] {
				continue
			}
			resultIndex, ok := auditedResults[id]
			if !ok {
				continue
			}
			resultEvent := ordered[resultIndex].event
			tool, _ := stringField(resultEvent, "tool")
			name, _ := stringField(part, "name")
			if tool != name {
				continue
			}
			canonicalResults[id] = true
			completed = append(completed, completedItem{
				synthetic:  true,
				sourceLine: ordered[resultIndex].line,
				toolCallID: id,
			})
		}
	}
	return completed, canonicalCalls, canonicalResults, nil
}

func projectCompleted(
	ctx context.Context,
	ordered []eventLine,
	completed []completedItem,
	discarded map[string]bool,
	tailBatch map[int]bool,
	canonicalCalls map[string]bool,
	canonicalResults map[string]bool,
) ([]projectedMessage, error) {
	var messages []projectedMessage
	var pendingCalls []LineRange
	openCalls := map[string]bool{}
	callsFlushed := false
	canonicalTurn := false
	projectedTailCallIDs := map[string]bool{}

	flushPendingCalls := func() {
		if len(pendingCalls) == 0 || callsFlushed {
			return
		}
		messages = append(messages, projectedMessage{kind: "toolCalls", multi: pendingCalls, omitted: []int{}})
		callsFlushed = true
	}
	resetPendingCalls := func() {
		pendingCalls = nil
		openCalls = map[string]bool{}
		callsFlushed = false
	}
	appendSingle := func(kind string, line LineRange, omitted []int) {
		if omitted == nil {
			omitted = []int{}
		}
		messages = append(messages, projectedMessage{kind: kind, single: line, omitted: omitted})
	}

	for _, item := range completed {
		if err := checkContext(ctx); err != nil {
			return nil, err
		}
		if item.synthetic {
			flushPendingCalls()
			resetPendingCalls()
			appendSingle("toolResult", item.sourceLine, nil)
			canonicalTurn = true
			continue
		}
		event := ordered[item.eventIndex].event
		line := ordered[item.eventIndex].line
		kind := eventType(event)
		switch kind {
		case "user_message", "assistant_message", "tool_call", "tool_result":
			if boolField(event, "auditOnly") {
				continue
			}
		}
		switch kind {
		case "user_message":
			flushPendingCalls()
			resetPendingCalls()
			appendSingle("user", line, nil)
			canonicalTurn = false
			projectedTailCallIDs = map[string]bool{}
		case "turn_interrupted":
			flushPendingCalls()
			resetPendingCalls()
			appendSingle("interrupted", line, nil)
			canonicalTurn = false
			projectedTailCallIDs = map[string]bool{}
		case "agent_message":
			flushPendingCalls()
			resetPendingCalls()
			message := agentMessage(event)
			role, _ := stringField(message, "role")
			if role == "assistant" {
				content := agentContent(event)
				omitted := make([]int, 0)
				remaining := 0
				for index, value := range content {
					part, ok := value.(map[string]any)
					if ok && part["type"] == "toolCall" {
						id, _ := stringField(part, "id")
						if discarded[id] {
							omitted = append(omitted, index)
							continue
						}
					}
					remaining++
				}
				if remaining > 0 {
					appendSingle("agent", line, omitted)
				}
			} else {
				// agent_message 的 toolResult 也按 agent 类型返回，来源是这一行 agent_message。
				appendSingle("agent", line, nil)
			}
			canonicalTurn = true
		case "assistant_message":
			if canonicalTurn {
				continue
			}
			flushPendingCalls()
			resetPendingCalls()
			hasContent := false
			if content, _ := stringField(event, "content"); content != "" {
				hasContent = true
			}
			if !hasContent {
				blocks, _ := event["reasoningBlocks"].([]any)
				for _, value := range blocks {
					block, ok := value.(map[string]any)
					if !ok {
						continue
					}
					text, _ := stringField(block, "text")
					if text == "" {
						continue
					}
					if _, hasOptions := block["providerOptions"]; hasOptions {
						hasContent = true
						break
					}
				}
			}
			if hasContent {
				appendSingle("assistant", line, nil)
			}
		case "tool_call":
			id, _ := stringField(event, "toolCallId")
			if discarded[id] || canonicalCalls[id] {
				continue
			}
			isTail := tailBatch[item.eventIndex]
			if canonicalTurn && !hasImportSource(event) && !isTail {
				openCalls[id] = true
				continue
			}
			if isTail {
				projectedTailCallIDs[id] = true
			}
			if callsFlushed && len(openCalls) == 0 {
				resetPendingCalls()
			}
			pendingCalls = append(pendingCalls, line)
			openCalls[id] = true
			callsFlushed = false
		case "tool_result":
			id, _ := stringField(event, "toolCallId")
			if discarded[id] || canonicalResults[id] {
				continue
			}
			recovered := boolField(event, "recovered")
			if canonicalTurn && !recovered && !hasImportSource(event) && !(id != "" && projectedTailCallIDs[id]) {
				continue
			}
			flushPendingCalls()
			appendSingle("toolResult", line, nil)
			delete(openCalls, id)
		default:
			flushPendingCalls()
		}
	}
	flushPendingCalls()
	return messages, nil
}

func projectMessages(ctx context.Context, events []eventLine, discarded map[string]bool) ([]projectedMessage, error) {
	ordered, err := orderRecoveredResults(ctx, events)
	if err != nil {
		return nil, err
	}
	nodes, activeIDs, err := buildActiveBranch(ctx, ordered)
	if err != nil {
		return nil, err
	}
	kept, keptIndices, err := retainEvents(ctx, ordered, nodes, activeIDs)
	if err != nil {
		return nil, err
	}
	tailBatch, err := findTailBatch(ctx, ordered, kept)
	if err != nil {
		return nil, err
	}
	completed, canonicalCalls, canonicalResults, err := completeCanonicalResults(ctx, ordered, keptIndices)
	if err != nil {
		return nil, err
	}
	return projectCompleted(ctx, ordered, completed, discarded, tailBatch, canonicalCalls, canonicalResults)
}
