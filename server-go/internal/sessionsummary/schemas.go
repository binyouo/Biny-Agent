package sessionsummary

import "github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"

var (
	stopReasonEnum = []string{"stop", "tool-calls", "length", "error", "aborted", "other"}
	errorCodeEnum  = []string{
		"aborted", "timeout", "context_overflow", "http_error",
		"network_error", "protocol_error", "provider_error", "unknown",
	}
	errorPhaseEnum            = []string{"request", "stream"}
	modelOperationEnum        = []string{"agent", "plan", "compaction", "memory", "subagent", "vision"}
	promptEpochReasonEnum     = []string{"initial", "compaction", "rewind", "fork", "provider_changed", "model_changed", "tool_schema_changed"}
	promptShapeStatusEnum     = []string{"full", "skipped_due_to_budget"}
	toolExecutionStateEnum    = []string{"not_started", "running", "admitted", "side_effect_committed", "cancel_requested", "cancelled", "succeeded", "failed", "unknown"}
	outcomeUnknownEnum        = []string{"host_restarted", "host_shutdown", "timeout", "interrupted", "replaced", "cancelled", "paused", "result_persistence_failed", "unsettled_previous_invocation", "operation_identity_ambiguous", "transport_error"}
	retrySafetyEnum           = []string{"safe", "idempotent", "unsafe", "unknown"}
	executionStatusEnum       = []string{"cancelled", "succeeded", "failed", "unknown"}
	checkpointReasonEnum      = []string{"threshold", "overflow", "manual"}
	turnInterruptedEnum       = []string{"interrupted", "paused"}
	turnStatusEnum            = []string{"completed", "incomplete", "blocked", "cancelled", "failed", "aborted"}
	importFormatEnum          = []string{"claude", "chatgpt", "codex"}
	toolOptimizationKind      = []string{"ptc", "rtk"}
	toolOptimizationEstimator = []string{"utf8/3", "rtk"}
	fileChangeOperationEnum   = []string{"create", "update", "delete", "move"}
)

var (
	anySchema            = &schema{kind: kindAny}
	stringSchema         = &schema{kind: kindString}
	nonEmptyStringSchema = &schema{kind: kindNonEmptyString}
	booleanSchema        = &schema{kind: kindBoolean}
	literalTrueSchema    = &schema{kind: kindLiteralTrue}
	literalOneSchema     = &schema{kind: kindLiteralOne}
	finiteNumberSchema   = &schema{kind: kindFiniteNumber}
	nonNegNumberSchema   = &schema{kind: kindNonNegativeFiniteNumber}
	unitIntervalSchema   = &schema{kind: kindUnitIntervalNumber}
	safeIntegerSchema    = &schema{kind: kindSafeInteger}
	nonNegIntegerSchema  = &schema{kind: kindNonNegativeSafeInteger}
	posIntegerSchema     = &schema{kind: kindPositiveSafeInteger}
	recordSchema         = &schema{kind: kindRecord}
)

func enumSchema(values []string) *schema { return &schema{kind: kindEnum, enum: values} }
func literalStringSchema(value string) *schema {
	return &schema{kind: kindLiteralString, literal: value}
}
func arraySchema(item *schema) *schema { return &schema{kind: kindArray, item: item} }
func objectSchemaOf(object *objectSchema) *schema {
	return &schema{kind: kindObject, object: object}
}
func unionSchemaOf(union *unionSchema) *schema {
	return &schema{kind: kindUnion, union: union}
}

var usageSchema = recordSchema

var reasoningBlockSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("text", stringSchema),
	optionalFieldOf("providerOptions", recordSchema),
}})

var attachmentReferenceSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("name", stringSchema),
	fieldOf("mimeType", stringSchema),
	fieldOf("path", stringSchema),
	optionalFieldOf("size", nonNegIntegerSchema),
}})

var modelRequestAttemptSchema = objectSchemaOf(&objectSchema{
	fields: []field{
		fieldOf("attempt", posIntegerSchema),
		fieldOf("durationMs", nonNegNumberSchema),
		optionalFieldOf("status", safeIntegerSchema),
		optionalFieldOf("error", stringSchema),
		fieldOf("willRetry", booleanSchema),
		optionalFieldOf("retryDelayMs", nonNegNumberSchema),
	},
})

var modelRequestContextSchema = objectSchemaOf(&objectSchema{fields: []field{
	optionalFieldOf("sessionId", stringSchema),
	optionalFieldOf("runId", stringSchema),
	optionalFieldOf("turnId", stringSchema),
	optionalFieldOf("step", nonNegIntegerSchema),
	optionalFieldOf("operation", enumSchema(modelOperationEnum)),
	optionalFieldOf("promptEpoch", nonNegIntegerSchema),
	optionalFieldOf("promptEpochReason", enumSchema(promptEpochReasonEnum)),
	optionalFieldOf("promptEpochCreatedAt", stringSchema),
	optionalFieldOf("relatedToolCallIds", arraySchema(stringSchema)),
}})

var modelRequestMetricsSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("requestId", stringSchema),
	fieldOf("provider", stringSchema),
	fieldOf("modelId", stringSchema),
	fieldOf("startedAt", stringSchema),
	fieldOf("durationMs", nonNegNumberSchema),
	optionalFieldOf("timeToFirstEventMs", nonNegNumberSchema),
	optionalFieldOf("timeToFirstOutputMs", nonNegNumberSchema),
	fieldOf("attempts", arraySchema(modelRequestAttemptSchema)),
	optionalFieldOf("status", safeIntegerSchema),
	optionalFieldOf("finishReason", enumSchema(stopReasonEnum)),
	optionalFieldOf("usage", usageSchema),
	optionalFieldOf("error", stringSchema),
	optionalFieldOf("errorCode", enumSchema(errorCodeEnum)),
	optionalFieldOf("errorPhase", enumSchema(errorPhaseEnum)),
	fieldOf("eventCount", nonNegIntegerSchema),
	optionalFieldOf("requestContext", modelRequestContextSchema),
	optionalFieldOf("promptShapeDurationMs", nonNegNumberSchema),
	optionalFieldOf("promptShapeStatus", enumSchema(promptShapeStatusEnum)),
	optionalFieldOf("promptShapeBudgetExceeded", booleanSchema),
}})

var agentTextContentSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("type", literalStringSchema("text")),
	fieldOf("text", stringSchema),
}})

var agentImageContentSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("type", literalStringSchema("image")),
	fieldOf("data", stringSchema),
	fieldOf("mimeType", stringSchema),
}})

var agentReasoningContentSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("type", literalStringSchema("reasoning")),
	fieldOf("text", stringSchema),
	optionalFieldOf("providerMetadata", recordSchema),
}})

var agentToolCallContentSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("type", literalStringSchema("toolCall")),
	fieldOf("id", stringSchema),
	fieldOf("name", stringSchema),
	fieldOf("arguments", recordSchema),
	optionalFieldOf("invalid", booleanSchema),
	optionalFieldOf("viaToolCall", literalTrueSchema),
	optionalFieldOf("geminiArgumentsJson", stringSchema),
	optionalFieldOf("providerMetadata", recordSchema),
}})

var assistantContentUnion = &schema{kind: kindUnion, union: &unionSchema{
	discriminator: "type",
	options: []unionOption{
		{key: "text", object: agentTextContentSchema.object},
		{key: "reasoning", object: agentReasoningContentSchema.object},
		{key: "toolCall", object: agentToolCallContentSchema.object},
	},
}}

var toolResultContentUnion = &schema{kind: kindUnion, union: &unionSchema{
	discriminator: "type",
	options: []unionOption{
		{key: "text", object: agentTextContentSchema.object},
		{key: "image", object: agentImageContentSchema.object},
	},
}}

var persistedAgentMessageSchema = &schema{kind: kindUnion, union: &unionSchema{
	discriminator: "role",
	options: []unionOption{
		{key: "assistant", object: &objectSchema{fields: []field{
			fieldOf("role", literalStringSchema("assistant")),
			fieldOf("content", arraySchema(assistantContentUnion)),
			optionalFieldOf("stopReason", enumSchema(stopReasonEnum)),
			optionalFieldOf("usage", usageSchema),
			optionalFieldOf("errorMessage", stringSchema),
			optionalFieldOf("timestamp", finiteNumberSchema),
		}}},
		{key: "toolResult", object: &objectSchema{fields: []field{
			fieldOf("role", literalStringSchema("toolResult")),
			fieldOf("toolCallId", stringSchema),
			fieldOf("toolName", stringSchema),
			fieldOf("content", arraySchema(toolResultContentUnion)),
			optionalFieldOf("details", anySchema),
			optionalFieldOf("isError", booleanSchema),
			optionalFieldOf("timestamp", finiteNumberSchema),
		}}},
	},
}}

var sessionImportSourceSchema = objectSchemaOf(&objectSchema{fields: []field{
	fieldOf("format", enumSchema(importFormatEnum)),
	optionalFieldOf("conversationId", nonEmptyStringSchema),
	optionalFieldOf("toolCallId", nonEmptyStringSchema),
	fieldOf("record", posIntegerSchema),
	optionalFieldOf("messageId", nonEmptyStringSchema),
	optionalFieldOf("parentMessageId", nonEmptyStringSchema),
}})

var committedFileChangeSchema = objectSchemaOf(&objectSchema{
	fields: []field{
		fieldOf("operation", enumSchema(fileChangeOperationEnum)),
		fieldOf("path", nonEmptyStringSchema),
		optionalFieldOf("destinationPath", nonEmptyStringSchema),
		fieldOf("committed", literalTrueSchema),
		fieldOf("diff", stringSchema),
		optionalFieldOf("bytes", nonNegIntegerSchema),
		optionalFieldOf("edits", nonNegIntegerSchema),
		optionalFieldOf("firstChangedLine", posIntegerSchema),
		optionalFieldOf("server", nonEmptyStringSchema),
	},
	strict: true,
	refine: func(change map[string]any) bool {
		operation, _ := change["operation"].(string)
		_, hasDestination := change["destinationPath"]
		return (operation == "move") == hasDestination
	},
})

var toolOptimizationSchema = objectSchemaOf(&objectSchema{
	fields: []field{
		fieldOf("id", nonEmptyStringSchema),
		fieldOf("kind", enumSchema(toolOptimizationKind)),
		fieldOf("estimator", enumSchema(toolOptimizationEstimator)),
		fieldOf("beforeTokens", nonNegIntegerSchema),
		fieldOf("afterTokens", nonNegIntegerSchema),
		fieldOf("savedTokens", safeIntegerSchema),
		fieldOf("toolCalls", nonNegIntegerSchema),
		optionalFieldOf("command", stringSchema),
		optionalFieldOf("originalCommand", stringSchema),
		optionalFieldOf("durationMs", nonNegIntegerSchema),
	},
	refine: func(value map[string]any) bool {
		before, _ := sessioncore.ParseSafeInteger(value["beforeTokens"])
		after, _ := sessioncore.ParseSafeInteger(value["afterTokens"])
		saved, _ := sessioncore.ParseSafeInteger(value["savedTokens"])
		return saved == before-after
	},
})

var contextCheckpointEventObject = &objectSchema{
	fields: []field{
		fieldOf("type", literalStringSchema("context_checkpoint")),
		fieldOf("reason", enumSchema(checkpointReasonEnum)),
		optionalFieldOf("time", stringSchema),
	},
	refine: func(value map[string]any) bool {
		return sessioncore.ValidateContextCheckpoint(value)
	},
}

var sessionEventSchema = &schema{kind: kindUnion, union: &unionSchema{
	discriminator: "type",
	options: []unionOption{
		{key: "user_message", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("user_message")),
			optionalFieldOf("metadata", recordSchema),
			fieldOf("content", stringSchema),
			optionalFieldOf("attachments", arraySchema(attachmentReferenceSchema)),
			optionalFieldOf("skills", arraySchema(stringSchema)),
			optionalFieldOf("contextState", anySchema), // validated below via sessioncore
			optionalFieldOf("preparationUsage", arraySchema(usageSchema)),
			optionalFieldOf("messageId", stringSchema),
			optionalFieldOf("parentMessageId", stringSchema),
			optionalFieldOf("slotId", stringSchema),
			optionalFieldOf("auditOnly", booleanSchema),
			optionalFieldOf("time", stringSchema),
		}, refine: func(value map[string]any) bool {
			if contextState, present := value["contextState"]; present {
				if !sessioncore.ValidateContextState(contextState) {
					return false
				}
			}
			return true
		}}},
		{key: "assistant_message", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("assistant_message")),
			optionalFieldOf("metadata", recordSchema),
			fieldOf("content", stringSchema),
			optionalFieldOf("reasoningContent", stringSchema),
			optionalFieldOf("reasoningBlocks", arraySchema(reasoningBlockSchema)),
			optionalFieldOf("usage", usageSchema),
			optionalFieldOf("relatedUsage", arraySchema(usageSchema)),
			optionalFieldOf("contextState", anySchema), // validated below via sessioncore
			optionalFieldOf("messageId", stringSchema),
			optionalFieldOf("parentMessageId", stringSchema),
			optionalFieldOf("slotId", stringSchema),
			optionalFieldOf("replyToMessageId", stringSchema),
			optionalFieldOf("retryOfMessageId", stringSchema),
			optionalFieldOf("auditOnly", booleanSchema),
			optionalFieldOf("time", stringSchema),
		}, refine: func(value map[string]any) bool {
			if contextState, present := value["contextState"]; present {
				if !sessioncore.ValidateContextState(contextState) {
					return false
				}
			}
			return true
		}}},
		{key: "tool_call", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("tool_call")),
			optionalFieldOf("parentToolCallId", stringSchema),
			fieldOf("tool", stringSchema),
			optionalFieldOf("args", anySchema),
			optionalFieldOf("toolCallId", stringSchema),
			optionalFieldOf("sequence", finiteNumberSchema),
			optionalFieldOf("assistantContent", stringSchema),
			optionalFieldOf("reasoningContent", stringSchema),
			optionalFieldOf("reasoningBlocks", arraySchema(reasoningBlockSchema)),
			optionalFieldOf("auditOnly", booleanSchema),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "tool_execution", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("tool_execution")),
			fieldOf("tool", stringSchema),
			fieldOf("toolCallId", stringSchema),
			fieldOf("sequence", finiteNumberSchema),
			fieldOf("operationId", stringSchema),
			fieldOf("state", enumSchema(toolExecutionStateEnum)),
			optionalFieldOf("change", committedFileChangeSchema),
			optionalFieldOf("fileChangeIsResult", booleanSchema),
			optionalFieldOf("evidence", stringSchema),
			optionalFieldOf("outcomeUnknownReason", enumSchema(outcomeUnknownEnum)),
			optionalFieldOf("retrySafety", enumSchema(retrySafetyEnum)),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "tool_result", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("tool_result")),
			optionalFieldOf("optimization", toolOptimizationSchema),
			optionalFieldOf("modelResult", anySchema),
			fieldOf("tool", stringSchema),
			optionalFieldOf("result", anySchema),
			optionalFieldOf("toolCallId", stringSchema),
			optionalFieldOf("sequence", finiteNumberSchema),
			optionalFieldOf("relatedUsage", arraySchema(usageSchema)),
			optionalFieldOf("executionStatus", enumSchema(executionStatusEnum)),
			optionalFieldOf("outcomeUnknownReason", enumSchema(outcomeUnknownEnum)),
			optionalFieldOf("recovered", booleanSchema),
			optionalFieldOf("operationId", stringSchema),
			optionalFieldOf("evidence", stringSchema),
			optionalFieldOf("auditOnly", booleanSchema),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "agent_message", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("agent_message")),
			optionalFieldOf("metadata", recordSchema),
			fieldOf("message", persistedAgentMessageSchema),
			optionalFieldOf("messageId", stringSchema),
			optionalFieldOf("parentMessageId", stringSchema),
			optionalFieldOf("slotId", stringSchema),
			optionalFieldOf("replyToMessageId", stringSchema),
			optionalFieldOf("retryOfMessageId", stringSchema),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "context_checkpoint", object: contextCheckpointEventObject},
		{key: "model_request", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("model_request")),
			fieldOf("metrics", modelRequestMetricsSchema),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "message_version_selected", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("message_version_selected")),
			fieldOf("messageId", stringSchema),
			fieldOf("slotId", stringSchema),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "message_metadata", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("message_metadata")),
			fieldOf("messageId", nonEmptyStringSchema),
			fieldOf("metadata", recordSchema),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "turn_interrupted", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("turn_interrupted")),
			fieldOf("reason", enumSchema(turnInterruptedEnum)),
			fieldOf("content", stringSchema),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "turn_status", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("turn_status")),
			fieldOf("status", enumSchema(turnStatusEnum)),
			fieldOf("stopReason", stringSchema),
			optionalFieldOf("finishReason", stringSchema),
			fieldOf("steps", nonNegIntegerSchema),
			optionalFieldOf("summary", stringSchema),
			optionalFieldOf("resumable", booleanSchema),
			optionalFieldOf("blockedReason", stringSchema),
			optionalFieldOf("requiredAction", stringSchema),
			optionalFieldOf("affectedTodoIds", arraySchema(stringSchema)),
			optionalFieldOf("time", stringSchema),
		}}},
		{key: "error", object: &objectSchema{fields: []field{
			fieldOf("type", literalStringSchema("error")),
			fieldOf("message", stringSchema),
			optionalFieldOf("detail", anySchema),
			optionalFieldOf("relatedUsage", arraySchema(usageSchema)),
			optionalFieldOf("time", stringSchema),
		}}},
	},
}}

var eventImportSourceField = "importSource"

func validateEventRecord(value any) bool {
	if !validateValue(value, sessionEventSchema) {
		return false
	}
	event, ok := value.(map[string]any)
	if !ok {
		return false
	}
	if importSource, present := event[eventImportSourceField]; present {
		if !validateValue(importSource, sessionImportSourceSchema) {
			return false
		}
	}
	if runtime, present := event["runtime"]; present {
		if !sessioncore.ValidateRuntime(runtime) {
			return false
		}
	}
	return true
}
