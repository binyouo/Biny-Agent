package sessioncore

import "math"

// ParseSafeInteger mirrors Number.isSafeInteger for a json.Number value.
func ParseSafeInteger(value any) (float64, bool) {
	parsed, ok := ParseJSONFloat(value)
	if !ok {
		return 0, false
	}
	if parsed != math.Trunc(parsed) || math.Abs(parsed) > 9007199254740991 {
		return 0, false
	}
	return parsed, true
}

// IsSafePositiveInteger reports whether value is a JSON number that is a safe
// integer >= 1.
func IsSafePositiveInteger(value any) bool {
	parsed, ok := ParseSafeInteger(value)
	return ok && parsed >= 1
}

// IsPositiveInteger reports whether value is a JSON number that is a safe
// integer >= 1.
func IsPositiveInteger(value any) bool {
	parsed, ok := ParseSafeInteger(value)
	return ok && parsed >= 1
}

// ValidateRuntime mirrors validateRuntimeEventRecord in runtimeEvent.ts.
func ValidateRuntime(value any) bool {
	candidate, ok := value.(map[string]any)
	if !ok {
		return false
	}
	eventID, ok := candidate["eventId"].(string)
	if !ok || eventID == "" {
		return false
	}
	eventSeq, ok := candidate["eventSeq"]
	if !ok || !IsSafePositiveInteger(eventSeq) {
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

// ValidateImportSource mirrors sessionImportSourceSchema in events.ts.
func ValidateImportSource(value any) bool {
	candidate, ok := value.(map[string]any)
	if !ok {
		return false
	}
	format, ok := candidate["format"].(string)
	if !ok || (format != "claude" && format != "chatgpt" && format != "codex") {
		return false
	}
	if v, present := candidate["record"]; !present || !IsPositiveInteger(v) {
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

// ValidateAttachments mirrors attachmentReferenceSchema in events.ts.
func ValidateAttachments(value any) bool {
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
			parsed, ok := ParseSafeInteger(size)
			if !ok || parsed < 0 {
				return false
			}
		}
	}
	return true
}

// ValidateStringArray reports whether value is a JSON array of strings.
func ValidateStringArray(value any) bool {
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

// ValidateRecord reports whether value is a JSON object.
func ValidateRecord(value any) bool {
	_, ok := value.(map[string]any)
	return ok
}

// ValidateRecordArray reports whether value is a JSON array of objects.
func ValidateRecordArray(value any) bool {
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

// ValidateReasoningBlocks mirrors reasoningBlockSchema in events.ts.
func ValidateReasoningBlocks(value any) bool {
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

// IsQueuedReceipt reports whether a user_message event is an audit-only queued
// delivery receipt that summary skips and search.project drops.
func IsQueuedReceipt(event map[string]any, metadata map[string]any) bool {
	auditOnly, _ := event["auditOnly"].(bool)
	if !auditOnly {
		return false
	}
	delivery, _ := metadata["queuedDelivery"].(string)
	return delivery == "steer" || delivery == "queue"
}
