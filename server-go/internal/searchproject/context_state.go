package searchproject

import (
	"encoding/json"
	"math"
	"strconv"
	"time"
)

// parseStrictTimestamp accepts exactly YYYY-MM-DDTHH:MM:SS.mmmZ with ASCII
// digits, a real calendar date, and 00-23/00-59/00-59 time fields. It returns
// milliseconds since the Unix epoch, matching Date.parse for this subset.
func parseStrictTimestamp(value string) (int64, bool) {
	if len(value) != 24 {
		return 0, false
	}
	if value[4] != '-' || value[7] != '-' || value[10] != 'T' ||
		value[13] != ':' || value[16] != ':' || value[19] != '.' || value[23] != 'Z' {
		return 0, false
	}
	digitAt := func(index int) (int, bool) {
		c := value[index]
		if c < '0' || c > '9' {
			return 0, false
		}
		return int(c - '0'), true
	}
	readNumber := func(start, length int) (int, bool) {
		number := 0
		for i := 0; i < length; i++ {
			digit, ok := digitAt(start + i)
			if !ok {
				return 0, false
			}
			number = number*10 + digit
		}
		return number, true
	}
	year, ok := readNumber(0, 4)
	if !ok {
		return 0, false
	}
	month, ok := readNumber(5, 2)
	if !ok {
		return 0, false
	}
	day, ok := readNumber(8, 2)
	if !ok {
		return 0, false
	}
	hour, ok := readNumber(11, 2)
	if !ok {
		return 0, false
	}
	minute, ok := readNumber(14, 2)
	if !ok {
		return 0, false
	}
	second, ok := readNumber(17, 2)
	if !ok {
		return 0, false
	}
	millisecond, ok := readNumber(20, 3)
	if !ok {
		return 0, false
	}
	if month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) ||
		hour > 23 || minute > 59 || second > 59 {
		return 0, false
	}
	return time.Date(year, time.Month(month), day, hour, minute, second, millisecond*int(time.Millisecond), time.UTC).UnixMilli(), true
}

func daysInMonth(year, month int) int {
	switch month {
	case 4, 6, 9, 11:
		return 30
	case 2:
		if year%4 == 0 && (year%100 != 0 || year%400 == 0) {
			return 29
		}
		return 28
	default:
		return 31
	}
}

type contextValueKind int

const (
	contextString contextValueKind = iota
	contextBoolean
	contextCount
	contextTokens
	contextHash
	contextTime
	contextEnum
	contextStringArray
	contextCacheHitRate
	contextNonNegativeInteger
	contextLiteralOne
	contextObjectValue
	contextArray
)

type contextField struct {
	name     string
	kind     contextValueKind
	optional bool
	// spread marks contextUsage fields added by the Object.fromEntries spread
	// in contextSchema.ts; the pin test checks them against that list.
	spread   bool
	enum     []string
	object   *contextObject
	item     *contextField
	minItems int
}

type contextObject struct {
	fields []contextField
	// compactionFailure compares the parsed numeric values, not their text.
	retryAfterNotBeforeFailedAt bool
}

func optionalField(name string, kind contextValueKind) contextField {
	return contextField{name: name, kind: kind, optional: true}
}

func requiredField(name string, kind contextValueKind) contextField {
	return contextField{name: name, kind: kind}
}

var (
	evidenceRoleEnum          = []string{"user", "assistant", "toolResult"}
	evidenceKindEnum          = []string{"message", "tool_call", "tool_result", "archive", "checkpoint"}
	usageSourceEnum           = []string{"estimated", "provider"}
	componentDispositionEnum  = []string{"included", "trimmed", "omitted"}
	compactionFailureKindEnum = []string{
		"invalid_structure", "invalid_evidence", "empty_checkpoint", "output_truncated",
		"incomplete_response", "input_budget", "no_savings", "provider_error",
	}
	promptEpochReasonEnum = []string{
		"initial", "compaction", "rewind", "fork", "provider_changed", "model_changed", "tool_schema_changed",
	}
	checkpointFieldsEnum = []string{
		"goal", "constraints", "done", "inProgress", "blocked", "decisions", "errorsAndFixes",
		"userMessages", "nextSteps", "criticalContext", "promises", "waitingOn",
	}
)

var contextCheckpointStateObject = contextObject{fields: []contextField{
	requiredField("goal", contextStringArray),
	requiredField("constraints", contextStringArray),
	requiredField("done", contextStringArray),
	requiredField("inProgress", contextStringArray),
	requiredField("blocked", contextStringArray),
	requiredField("decisions", contextStringArray),
	requiredField("errorsAndFixes", contextStringArray),
	requiredField("userMessages", contextStringArray),
	requiredField("nextSteps", contextStringArray),
	requiredField("criticalContext", contextStringArray),
	// .default([]) accepts a missing key; null is still a type error.
	optionalField("promises", contextStringArray),
	optionalField("waitingOn", contextStringArray),
}}

var contextEvidenceObject = contextObject{fields: []contextField{
	{name: "role", kind: contextEnum, optional: true, enum: evidenceRoleEnum},
	{name: "kind", kind: contextEnum, enum: evidenceKindEnum},
	optionalField("messageId", contextString),
	optionalField("messageIndex", contextNonNegativeInteger),
	optionalField("toolCallId", contextString),
	optionalField("tool", contextString),
	optionalField("archivePath", contextString),
	optionalField("checkpointCreatedAt", contextString),
}}

var contextClaimEvidenceObject = contextObject{fields: []contextField{
	{name: "field", kind: contextEnum, enum: checkpointFieldsEnum},
	requiredField("itemIndex", contextNonNegativeInteger),
	{name: "references", kind: contextArray, item: &contextField{kind: contextObjectValue, object: &contextEvidenceObject}, minItems: 1},
}}

var contextCheckpointObject = contextObject{fields: []contextField{
	requiredField("summary", contextString),
	optionalField("firstKeptMessageId", contextString),
	requiredField("firstKeptMessageIndex", contextCount),
	requiredField("tokensBefore", contextCount),
	requiredField("compactedMessages", contextCount),
	requiredField("createdAt", contextTime),
	optionalField("formatVersion", contextLiteralOne),
	{name: "state", kind: contextObjectValue, optional: true, object: &contextCheckpointStateObject},
	{name: "evidence", kind: contextArray, optional: true, item: &contextField{kind: contextObjectValue, object: &contextClaimEvidenceObject}},
	optionalField("parentCreatedAt", contextTime),
	optionalField("coveredMessageCount", contextCount),
	optionalField("tokensAfter", contextCount),
	optionalField("summaryProvider", contextString),
	optionalField("summaryModel", contextString),
	optionalField("summaryPromptVersion", contextCount),
}}

var contextBreakdownObject = contextObject{fields: []contextField{
	requiredField("messages", contextTokens),
	requiredField("mcpTools", contextTokens),
	requiredField("systemTools", contextTokens),
	requiredField("skills", contextTokens),
	requiredField("systemPrompt", contextTokens),
	requiredField("other", contextTokens),
}}

var contextComponentObject = contextObject{fields: []contextField{
	requiredField("id", contextString),
	requiredField("requestedTokens", contextTokens),
	requiredField("usedTokens", contextTokens),
	{name: "disposition", kind: contextEnum, enum: componentDispositionEnum},
}}

var contextUsageSpreadFields = []string{
	"contextWindow", "effectiveContextWindow", "effectiveContextWindowPercent", "contextReserveTokens",
	"autoCompactTokenLimit", "maxOutputTokens", "requestedTokens", "estimatedTokens", "providerInputTokens",
	"reserveTokens", "outputReserveTokens", "reasoningReserveTokens", "toolSchemaReserveTokens",
	"systemPromptReserveTokens", "protocolSafetyMarginTokens",
}

var contextUsageObject = contextObject{fields: func() []contextField {
	fields := []contextField{
		requiredField("maxTokens", contextTokens),
		requiredField("usedTokens", contextTokens),
		requiredField("omitted", contextStringArray),
		requiredField("autoCompacted", contextBoolean),
		{name: "source", kind: contextEnum, optional: true, enum: usageSourceEnum},
		optionalField("measuredAt", contextTime),
		optionalField("modelAlias", contextString),
		optionalField("contextWindowIsFallback", contextBoolean),
		optionalField("cacheHitRate", contextCacheHitRate),
		{name: "breakdown", kind: contextObjectValue, optional: true, object: &contextBreakdownObject},
		{name: "components", kind: contextArray, optional: true, item: &contextField{kind: contextObjectValue, object: &contextComponentObject}},
	}
	for _, name := range contextUsageSpreadFields {
		field := optionalField(name, contextTokens)
		field.spread = true
		fields = append(fields, field)
	}
	return fields
}()}

var contextUsageAnchorObject = contextObject{fields: []contextField{
	requiredField("fixedFingerprint", contextHash),
	{name: "messageFingerprints", kind: contextArray, item: &contextField{kind: contextHash}},
	requiredField("inputTokens", contextTokens),
	requiredField("measuredAt", contextTime),
}}

var contextCompactionFailureObject = contextObject{
	fields: []contextField{
		requiredField("inputFingerprint", contextHash),
		{name: "kind", kind: contextEnum, enum: compactionFailureKindEnum},
		requiredField("failedAt", contextCount),
		requiredField("retryAfter", contextCount),
	},
	retryAfterNotBeforeFailedAt: true,
}

var contextPersonalizationObject = contextObject{fields: []contextField{
	optionalField("personality", contextString),
	optionalField("configVersion", contextCount),
	optionalField("instructionsHash", contextString),
}}

var contextStateObject = contextObject{fields: []contextField{
	{name: "budget", kind: contextObjectValue, object: &contextUsageObject},
	requiredField("compactedMessages", contextCount),
	optionalField("summary", contextString),
	{name: "checkpoint", kind: contextObjectValue, optional: true, object: &contextCheckpointObject},
	optionalField("lastCompactedAt", contextTime),
	{name: "usageAnchor", kind: contextObjectValue, optional: true, object: &contextUsageAnchorObject},
	{name: "compactionFailure", kind: contextObjectValue, optional: true, object: &contextCompactionFailureObject},
	optionalField("promptEpoch", contextCount),
	{name: "promptEpochReason", kind: contextEnum, optional: true, enum: promptEpochReasonEnum},
	optionalField("promptEpochCreatedAt", contextTime),
	optionalField("promptProvider", contextString),
	optionalField("promptModel", contextString),
	optionalField("toolSchemaHash", contextString),
	{name: "personalization", kind: contextObjectValue, optional: true, object: &contextPersonalizationObject},
}}

// The ordered z.object({...}) definitions in contextSchema.ts, for the pin test.
var contextSchemaObjects = []*contextObject{
	&contextCheckpointStateObject,
	&contextEvidenceObject,
	&contextClaimEvidenceObject,
	&contextCheckpointObject,
	&contextUsageObject,
	&contextBreakdownObject,
	&contextComponentObject,
	&contextStateObject,
	&contextUsageAnchorObject,
	&contextCompactionFailureObject,
	&contextPersonalizationObject,
}

// The ordered z.enum([...]) lists in contextSchema.ts, for the pin test.
var contextSchemaEnums = [][]string{
	evidenceRoleEnum,
	evidenceKindEnum,
	usageSourceEnum,
	componentDispositionEnum,
	compactionFailureKindEnum,
	promptEpochReasonEnum,
}

func parseJSONFloat(value any) (float64, bool) {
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
	return parsed, true
}

func parseContextCount(value any) (float64, bool) {
	parsed, ok := parseJSONFloat(value)
	if !ok {
		return 0, false
	}
	if parsed != math.Trunc(parsed) || parsed < 0 || parsed > 9007199254740991 {
		return 0, false
	}
	return parsed, true
}

func validateContextHash(value any) bool {
	text, ok := value.(string)
	if !ok || len(text) != 64 {
		return false
	}
	for i := 0; i < len(text); i++ {
		c := text[i]
		if (c < 'a' || c > 'f') && (c < '0' || c > '9') {
			return false
		}
	}
	return true
}

func validateContextTime(value any) bool {
	text, ok := value.(string)
	if !ok {
		return false
	}
	_, ok = parseStrictTimestamp(text)
	return ok
}

func validateContextEnum(value any, allowed []string) bool {
	text, ok := value.(string)
	if !ok {
		return false
	}
	for _, candidate := range allowed {
		if text == candidate {
			return true
		}
	}
	return false
}

func validateContextValue(value any, field *contextField) bool {
	switch field.kind {
	case contextString:
		_, ok := value.(string)
		return ok
	case contextBoolean:
		_, ok := value.(bool)
		return ok
	case contextCount:
		_, ok := parseContextCount(value)
		return ok
	case contextTokens:
		parsed, ok := parseJSONFloat(value)
		return ok && parsed >= 0
	case contextHash:
		return validateContextHash(value)
	case contextTime:
		return validateContextTime(value)
	case contextEnum:
		return validateContextEnum(value, field.enum)
	case contextStringArray:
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
	case contextCacheHitRate:
		parsed, ok := parseJSONFloat(value)
		return ok && parsed >= 0 && parsed <= 1
	case contextNonNegativeInteger:
		parsed, ok := parseJSONFloat(value)
		return ok && parsed == math.Trunc(parsed) && parsed >= 0
	case contextLiteralOne:
		parsed, ok := parseJSONFloat(value)
		return ok && parsed == 1
	case contextObjectValue:
		return validateContextObject(value, field.object)
	case contextArray:
		items, ok := value.([]any)
		if !ok || len(items) < field.minItems {
			return false
		}
		for _, item := range items {
			if !validateContextValue(item, field.item) {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func validateContextObject(value any, schema *contextObject) bool {
	object, ok := value.(map[string]any)
	if !ok {
		return false
	}
	for i := range schema.fields {
		field := &schema.fields[i]
		fieldValue, present := object[field.name]
		if !present {
			if field.optional {
				continue
			}
			return false
		}
		if !validateContextValue(fieldValue, field) {
			return false
		}
	}
	if schema.retryAfterNotBeforeFailedAt {
		failedAt, okFailed := parseContextCount(object["failedAt"])
		retryAfter, okRetry := parseContextCount(object["retryAfter"])
		if !okFailed || !okRetry || retryAfter < failedAt {
			return false
		}
	}
	return true
}

func validateContextState(value any) bool {
	return validateContextObject(value, &contextStateObject)
}

// hasUnsupportedContextTimestamp reports whether any of the six timestamp
// positions in contextState holds a string outside parseStrictTimestamp's
// format. Non-string values are left to the schema validation (invalid, no row).
func hasUnsupportedContextTimestamp(contextState any) bool {
	root, ok := contextState.(map[string]any)
	if !ok {
		return false
	}
	badTime := func(object map[string]any, name string) bool {
		value, present := object[name]
		if !present {
			return false
		}
		text, isString := value.(string)
		if !isString {
			return false
		}
		_, valid := parseStrictTimestamp(text)
		return !valid
	}
	if badTime(root, "lastCompactedAt") || badTime(root, "promptEpochCreatedAt") {
		return true
	}
	if budget, ok := root["budget"].(map[string]any); ok && badTime(budget, "measuredAt") {
		return true
	}
	if anchor, ok := root["usageAnchor"].(map[string]any); ok && badTime(anchor, "measuredAt") {
		return true
	}
	if checkpoint, ok := root["checkpoint"].(map[string]any); ok {
		if badTime(checkpoint, "createdAt") || badTime(checkpoint, "parentCreatedAt") {
			return true
		}
	}
	return false
}
