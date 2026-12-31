package searchproject

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestParseStrictTimestampFixedSamples(t *testing.T) {
	valid := []struct {
		value string
		ms    int64
	}{
		{"1970-01-01T00:00:00.000Z", 0},
		{"1969-12-31T23:59:59.999Z", -1},
		{"0000-01-01T00:00:00.000Z", -62167219200000},
		{"0000-02-29T23:59:59.999Z", -62162035200001},
		{"0004-02-29T01:02:03.004Z", -62035887476996},
		{"1900-02-28T12:34:56.789Z", -2203932303211},
		{"2000-02-29T00:00:00.000Z", 951782400000},
		{"2024-02-29T23:59:59.999Z", 1709251199999},
		{"2025-01-01T00:00:00.000Z", 1735689600000},
		{"2026-10-22T00:00:00.000Z", 1792627200000},
		{"2100-02-28T23:59:59.999Z", 4107542399999},
		{"9999-12-31T23:59:59.999Z", 253402300799999},
	}
	for _, sample := range valid {
		got, ok := parseStrictTimestamp(sample.value)
		if !ok || got != sample.ms {
			t.Fatalf("parseStrictTimestamp(%q) = %d, %v; want %d, true", sample.value, got, ok, sample.ms)
		}
	}

	invalid := []string{
		"", "2025-01-01", "2025-01-01T00:00:00Z", "2025-01-01T00:00:00.00Z",
		"2025-01-01T00:00:00.0000Z", "2025-01-01T00:00:00.000+00:00",
		"2025-01-01 00:00:00.000Z", "2025-01-01t00:00:00.000Z", "2025-01-01T00:00:00.000z",
		" 2025-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000Z ", "2025-01-01T00:00:00.000Z\n",
		"2025-01-01T00:00:00.000Z\t", "\u00a02025-01-01T00:00:00.000Z",
		"\uff12025-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000\u00a0Z",
		"2025-01-01T00:00:00,000Z", "2025-01-01T00:00:00.000+0000",
		"2025-01-01T00:00:00.000ZZ", "x2025-01-01T00:00:00.000Z",
		"0000-00-01T00:00:00.000Z", "0000-13-01T00:00:00.000Z",
		"2025-00-01T00:00:00.000Z", "2025-13-01T00:00:00.000Z",
		"2025-01-00T00:00:00.000Z", "2025-01-32T00:00:00.000Z",
		"2025-02-29T00:00:00.000Z", "1900-02-29T00:00:00.000Z", "2100-02-29T00:00:00.000Z",
		"2025-04-31T00:00:00.000Z", "2025-06-31T00:00:00.000Z", "2025-09-31T00:00:00.000Z", "2025-11-31T00:00:00.000Z",
		"2025-01-01T24:00:00.000Z", "2025-01-01T00:60:00.000Z", "2025-01-01T00:00:60.000Z",
		"2025-1-01T00:00:00.000Z", "2025-01-1T00:00:00.000Z", "2025-01-01T0:00:00.000Z",
		"2025-01-01T00:0:00.000Z", "2025-01-01T00:00:0.000Z", "2025-01-01T00:00:00.0Z",
		"000-01-01T00:00:00.000Z", "10000-01-01T00:00:00.000Z", "+2025-01-01T00:00:00.000Z",
		"-2025-01-01T00:00:00.000Z", "２０２５-01-01T00:00:00.000Z",
	}
	for _, value := range invalid {
		if ms, ok := parseStrictTimestamp(value); ok {
			t.Fatalf("parseStrictTimestamp(%q) = %d, true; want rejection", value, ms)
		}
	}
}

func decodeContextState(t *testing.T, text string) any {
	t.Helper()
	value, ok := parseJSONValue(text)
	if !ok {
		t.Fatalf("invalid JSON: %s", text)
	}
	return value
}

func minimalContextState(extra string) string {
	if extra != "" {
		extra = "," + extra
	}
	return `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0` + extra + `}`
}

const fullContextState = `{
  "budget": {
    "maxTokens": 1000, "usedTokens": 12.5, "omitted": ["a"], "autoCompacted": false,
    "source": "provider", "measuredAt": "2024-02-29T23:59:59.999Z", "modelAlias": "m",
    "contextWindowIsFallback": true, "cacheHitRate": 0.5,
    "breakdown": {"messages":1,"mcpTools":0,"systemTools":0,"skills":0,"systemPrompt":0,"other":0},
    "components": [{"id":"c","requestedTokens":1,"usedTokens":0.5,"disposition":"trimmed"}],
    "contextWindow": 1, "effectiveContextWindow": 1, "effectiveContextWindowPercent": 1,
    "contextReserveTokens": 1, "autoCompactTokenLimit": 1, "maxOutputTokens": 1,
    "requestedTokens": 1, "estimatedTokens": 1, "providerInputTokens": 1,
    "reserveTokens": 1, "outputReserveTokens": 1, "reasoningReserveTokens": 1,
    "toolSchemaReserveTokens": 1, "systemPromptReserveTokens": 1, "protocolSafetyMarginTokens": 1,
    "unknownBudgetKey": null
  },
  "compactedMessages": 1,
  "summary": "s",
  "checkpoint": {
    "summary": "c", "firstKeptMessageId": "m", "firstKeptMessageIndex": 0,
    "tokensBefore": 1, "compactedMessages": 0, "createdAt": "2024-02-29T23:59:59.999Z",
    "formatVersion": 1,
    "state": {
      "goal": [], "constraints": [], "done": [], "inProgress": [], "blocked": [],
      "decisions": [], "errorsAndFixes": [], "userMessages": [], "nextSteps": [],
      "criticalContext": []
    },
    "evidence": [{
      "field": "goal", "itemIndex": 0, "unknownClaimKey": 1,
      "references": [{
        "role": "assistant", "kind": "message", "messageId": "m", "messageIndex": 0,
        "toolCallId": "t", "tool": "x", "archivePath": "p", "checkpointCreatedAt": "not a time",
        "unknownEvidenceKey": 1
      }]
    }],
    "parentCreatedAt": "2024-02-29T23:59:59.999Z", "coveredMessageCount": 1, "tokensAfter": 1,
    "summaryProvider": "p", "summaryModel": "m", "summaryPromptVersion": 1
  },
  "lastCompactedAt": "2024-02-29T23:59:59.999Z",
  "usageAnchor": {
    "fixedFingerprint": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "messageFingerprints": ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
    "inputTokens": 1, "measuredAt": "2024-02-29T23:59:59.999Z"
  },
  "compactionFailure": {
    "inputFingerprint": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "kind": "no_savings", "failedAt": 1, "retryAfter": 1
  },
  "promptEpoch": 1, "promptEpochReason": "fork",
  "promptEpochCreatedAt": "2024-02-29T23:59:59.999Z",
  "promptProvider": "p", "promptModel": "m", "toolSchemaHash": "anything",
  "personalization": {"personality":"p","configVersion":1,"instructionsHash":"h"},
  "unknownStateKey": {"ignored": true}
}`

func TestValidateContextStateAcceptsFullAndMinimal(t *testing.T) {
	if !validateContextState(decodeContextState(t, minimalContextState(""))) {
		t.Fatal("minimal contextState rejected")
	}
	if !validateContextState(decodeContextState(t, fullContextState)) {
		t.Fatal("full contextState rejected")
	}
	// Unknown keys are ignored everywhere, including nested objects without passthrough.
	if !validateContextState(decodeContextState(t, `{
		"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,
			"breakdown":{"messages":0,"mcpTools":0,"systemTools":0,"skills":0,"systemPrompt":0,"other":0,"extra":1},
			"components":[{"id":"c","requestedTokens":0,"usedTokens":0,"disposition":"included","extra":1}]},
		"compactedMessages":0,
		"usageAnchor":{"fixedFingerprint":"`+strings.Repeat("a", 64)+`","messageFingerprints":[],"inputTokens":0,"measuredAt":"2024-02-29T23:59:59.999Z","extra":1},
		"compactionFailure":{"inputFingerprint":"`+strings.Repeat("a", 64)+`","kind":"provider_error","failedAt":0,"retryAfter":0,"extra":1},
		"personalization":{"extra":1},
		"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"2024-02-29T23:59:59.999Z","extra":1}
	}`)) {
		t.Fatal("unknown keys rejected")
	}
}

func TestValidateContextStateFieldRules(t *testing.T) {
	hash := strings.Repeat("a", 64)
	now := "2024-02-29T23:59:59.999Z"
	cases := []struct {
		name  string
		value string
		valid bool
	}{
		{"null contextState", `null`, false},
		{"array contextState", `[]`, false},
		{"string contextState", `"x"`, false},
		{"number contextState", `1`, false},
		{"empty object", `{}`, false},
		{"missing budget", `{"compactedMessages":0}`, false},
		{"missing compactedMessages", `{"budget":{"maxTokens":0,"usedTokens":0,"omitted":[],"autoCompacted":false}}`, false},
		{"null budget", `{"budget":null,"compactedMessages":0}`, false},
		{"array budget", `{"budget":[],"compactedMessages":0}`, false},

		{"budget tokens decimal", minimalContextState(`"x":0`) + "", true},
		{"budget maxTokens decimal", `{"budget":{"maxTokens":1.5,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0}`, true},
		{"budget usedTokens negative", `{"budget":{"maxTokens":1,"usedTokens":-0.1,"omitted":[],"autoCompacted":false},"compactedMessages":0}`, false},
		{"budget usedTokens negative zero", `{"budget":{"maxTokens":1,"usedTokens":-0,"omitted":[],"autoCompacted":false},"compactedMessages":0}`, true},
		{"budget usedTokens null", `{"budget":{"maxTokens":1,"usedTokens":null,"omitted":[],"autoCompacted":false},"compactedMessages":0}`, false},
		{"budget omitted null", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":null,"autoCompacted":false},"compactedMessages":0}`, false},
		{"budget omitted item number", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[1],"autoCompacted":false},"compactedMessages":0}`, false},
		{"budget autoCompacted number", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":1},"compactedMessages":0}`, false},
		{"budget source bad", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"source":"Provider"},"compactedMessages":0}`, false},
		{"budget source null", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"source":null},"compactedMessages":0}`, false},
		{"budget measuredAt number", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"measuredAt":1},"compactedMessages":0}`, false},
		{"budget measuredAt strict", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"measuredAt":"` + now + `"},"compactedMessages":0}`, true},
		{"budget cacheHitRate 0", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"cacheHitRate":0},"compactedMessages":0}`, true},
		{"budget cacheHitRate 1", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"cacheHitRate":1},"compactedMessages":0}`, true},
		{"budget cacheHitRate -0", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"cacheHitRate":-0},"compactedMessages":0}`, true},
		{"budget cacheHitRate too high", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"cacheHitRate":1.0001},"compactedMessages":0}`, false},
		{"budget cacheHitRate negative", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"cacheHitRate":-0.1},"compactedMessages":0}`, false},
		{"budget cacheHitRate null", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"cacheHitRate":null},"compactedMessages":0}`, false},
		{"budget breakdown missing field", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"breakdown":{"messages":0,"mcpTools":0,"systemTools":0,"skills":0,"systemPrompt":0}},"compactedMessages":0}`, false},
		{"budget breakdown decimal token", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"breakdown":{"messages":0.5,"mcpTools":0,"systemTools":0,"skills":0,"systemPrompt":0,"other":0}},"compactedMessages":0}`, true},
		{"budget components missing disposition", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"components":[{"id":"c","requestedTokens":0,"usedTokens":0}]},"compactedMessages":0}`, false},
		{"budget components bad disposition", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"components":[{"id":"c","requestedTokens":0,"usedTokens":0,"disposition":"other"}]},"compactedMessages":0}`, false},
		{"budget spread field null", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"contextWindow":null},"compactedMessages":0}`, false},
		{"budget spread field decimal", `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false,"contextWindow":1.5},"compactedMessages":0}`, true},

		{"compactedMessages -0", minimalContextState(`"compactedMessages":-0`), true},
		{"compactedMessages 1.0", minimalContextState(`"compactedMessages":1.0`), true},
		{"compactedMessages max safe", minimalContextState(`"compactedMessages":9007199254740991`), true},
		{"compactedMessages max safe rounded", minimalContextState(`"compactedMessages":9007199254740991.4`), true},
		{"compactedMessages too large", minimalContextState(`"compactedMessages":9007199254740992`), false},
		{"compactedMessages tie too large", minimalContextState(`"compactedMessages":9007199254740991.5`), false},
		{"compactedMessages fraction", minimalContextState(`"compactedMessages":0.5`), false},
		{"compactedMessages negative", minimalContextState(`"compactedMessages":-1`), false},
		{"compactedMessages string", minimalContextState(`"compactedMessages":"0"`), false},
		{"compactedMessages null", minimalContextState(`"compactedMessages":null`), false},
		{"compactedMessages 1e400", minimalContextState(`"compactedMessages":1e400`), false},
		{"compactedMessages 1e-400", minimalContextState(`"compactedMessages":1e-400`), true},
		{"summary number", minimalContextState(`"summary":1`), false},
		{"summary null", minimalContextState(`"summary":null`), false},

		{"checkpoint null", minimalContextState(`"checkpoint":null`), false},
		{"checkpoint missing summary", minimalContextState(`"checkpoint":{"firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `"}`), false},
		{"checkpoint formatVersion 1.0", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","formatVersion":1.0}`), true},
		{"checkpoint formatVersion 2", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","formatVersion":2}`), false},
		{"checkpoint formatVersion string", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","formatVersion":"1"}`), false},
		{"checkpoint state missing goal", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","state":{}}`), false},
		{"checkpoint state promises default", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","state":{"goal":[],"constraints":[],"done":[],"inProgress":[],"blocked":[],"decisions":[],"errorsAndFixes":[],"userMessages":[],"nextSteps":[],"criticalContext":[]}}`), true},
		{"checkpoint state promises null", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","state":{"goal":[],"constraints":[],"done":[],"inProgress":[],"blocked":[],"decisions":[],"errorsAndFixes":[],"userMessages":[],"nextSteps":[],"criticalContext":[],"promises":null}}`), false},
		{"checkpoint state string item", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","state":{"goal":[1],"constraints":[],"done":[],"inProgress":[],"blocked":[],"decisions":[],"errorsAndFixes":[],"userMessages":[],"nextSteps":[],"criticalContext":[]}}`), false},
		{"checkpoint evidence empty references", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[]}]}`), false},
		{"checkpoint evidence bad field", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"other","itemIndex":0,"references":[{"kind":"message"}]}]}`), false},
		{"checkpoint evidence bad kind", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"other"}]}]}`), false},
		{"checkpoint evidence bad role", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"message","role":"tool"}]}]}`), false},
		{"checkpoint evidence max safe messageIndex", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"message","messageIndex":9007199254740991}]}]}`), true},
		{"checkpoint evidence huge messageIndex", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"message","messageIndex":9007199254740992}]}]}`), false},
		{"checkpoint evidence tie huge messageIndex", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"message","messageIndex":9007199254740991.5}]}]}`), false},
		{"checkpoint evidence huge itemIndex", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":9007199254740992,"references":[{"kind":"message"}]}]}`), false},
		{"checkpoint evidence negative messageIndex", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"message","messageIndex":-1}]}]}`), false},
		{"checkpoint evidence fractional itemIndex", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0.5,"references":[{"kind":"message"}]}]}`), false},
		{"checkpoint evidence checkpointCreatedAt not time", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"checkpoint","checkpointCreatedAt":"1"}]}]}`), true},
		{"checkpoint evidence checkpointCreatedAt null", minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"checkpoint","checkpointCreatedAt":null}]}]}`), false},

		{"usageAnchor empty fingerprints", minimalContextState(`"usageAnchor":{"fixedFingerprint":"` + hash + `","messageFingerprints":[],"inputTokens":0,"measuredAt":"` + now + `"}`), true},
		{"usageAnchor uppercase hash", minimalContextState(`"usageAnchor":{"fixedFingerprint":"` + strings.Repeat("A", 64) + `","messageFingerprints":[],"inputTokens":0,"measuredAt":"` + now + `"}`), false},
		{"usageAnchor short hash", minimalContextState(`"usageAnchor":{"fixedFingerprint":"` + strings.Repeat("a", 63) + `","messageFingerprints":[],"inputTokens":0,"measuredAt":"` + now + `"}`), false},
		{"usageAnchor long hash", minimalContextState(`"usageAnchor":{"fixedFingerprint":"` + strings.Repeat("a", 65) + `","messageFingerprints":[],"inputTokens":0,"measuredAt":"` + now + `"}`), false},
		{"usageAnchor fingerprint item bad", minimalContextState(`"usageAnchor":{"fixedFingerprint":"` + hash + `","messageFingerprints":["` + strings.Repeat("g", 64) + `"],"inputTokens":0,"measuredAt":"` + now + `"}`), false},
		{"usageAnchor measuredAt number", minimalContextState(`"usageAnchor":{"fixedFingerprint":"` + hash + `","messageFingerprints":[],"inputTokens":0,"measuredAt":1}`), false},

		{"compactionFailure retry equal", minimalContextState(`"compactionFailure":{"inputFingerprint":"` + hash + `","kind":"input_budget","failedAt":5,"retryAfter":5}`), true},
		{"compactionFailure retry greater", minimalContextState(`"compactionFailure":{"inputFingerprint":"` + hash + `","kind":"provider_error","failedAt":5,"retryAfter":6}`), true},
		{"compactionFailure retry less", minimalContextState(`"compactionFailure":{"inputFingerprint":"` + hash + `","kind":"no_savings","failedAt":5,"retryAfter":4}`), false},
		{"compactionFailure retry less numeric", minimalContextState(`"compactionFailure":{"inputFingerprint":"` + hash + `","kind":"no_savings","failedAt":10,"retryAfter":9.5}`), false},
		{"compactionFailure bad kind", minimalContextState(`"compactionFailure":{"inputFingerprint":"` + hash + `","kind":"other","failedAt":0,"retryAfter":0}`), false},
		{"compactionFailure retry null", minimalContextState(`"compactionFailure":{"inputFingerprint":"` + hash + `","kind":"no_savings","failedAt":0,"retryAfter":null}`), false},

		{"promptEpoch decimal", minimalContextState(`"promptEpoch":0.5`), false},
		{"promptEpoch max safe", minimalContextState(`"promptEpoch":9007199254740991`), true},
		{"promptEpoch too large", minimalContextState(`"promptEpoch":9007199254740992`), false},
		{"promptEpochReason bad", minimalContextState(`"promptEpochReason":"Fork"`), false},
		{"promptEpochReason null", minimalContextState(`"promptEpochReason":null`), false},
		{"promptEpochCreatedAt number", minimalContextState(`"promptEpochCreatedAt":1`), false},
		{"promptProvider number", minimalContextState(`"promptProvider":1`), false},
		{"promptModel null", minimalContextState(`"promptModel":null`), false},
		{"toolSchemaHash number", minimalContextState(`"toolSchemaHash":1`), false},
		{"toolSchemaHash empty", minimalContextState(`"toolSchemaHash":""`), true},

		{"personalization empty", minimalContextState(`"personalization":{}`), true},
		{"personalization null", minimalContextState(`"personalization":null`), false},
		{"personalization array", minimalContextState(`"personalization":[]`), false},
		{"personalization personality null", minimalContextState(`"personalization":{"personality":null}`), false},
		{"personalization configVersion decimal", minimalContextState(`"personalization":{"configVersion":0.5}`), false},
		{"personalization configVersion max safe", minimalContextState(`"personalization":{"configVersion":9007199254740991}`), true},
		{"personalization instructionsHash number", minimalContextState(`"personalization":{"instructionsHash":1}`), false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			got := validateContextState(decodeContextState(t, test.value))
			if got != test.valid {
				t.Fatalf("validateContextState(%s) = %v, want %v", test.value, got, test.valid)
			}
		})
	}

	// Every enum value in contextSchema.ts is accepted.
	for _, role := range evidenceRoleEnum {
		value := minimalContextState(`"checkpoint":{"summary":"s","firstKeptMessageIndex":0,"tokensBefore":0,"compactedMessages":0,"createdAt":"` + now + `","evidence":[{"field":"goal","itemIndex":0,"references":[{"kind":"message","role":"` + role + `"}]}]}`)
		if !validateContextState(decodeContextState(t, value)) {
			t.Fatalf("role %q rejected", role)
		}
	}
	for _, kind := range compactionFailureKindEnum {
		value := minimalContextState(`"compactionFailure":{"inputFingerprint":"` + hash + `","kind":"` + kind + `","failedAt":0,"retryAfter":0}`)
		if !validateContextState(decodeContextState(t, value)) {
			t.Fatalf("compactionFailure kind %q rejected", kind)
		}
	}
	for _, reason := range promptEpochReasonEnum {
		value := minimalContextState(`"promptEpochReason":"` + reason + `"`)
		if !validateContextState(decodeContextState(t, value)) {
			t.Fatalf("promptEpochReason %q rejected", reason)
		}
	}
}

func TestProjectContextStateValidationRows(t *testing.T) {
	valid := `{"type":"user_message","content":"hello","contextState":` + minimalContextState("") + `}`
	invalid := []string{
		`{"type":"user_message","content":"hello","contextState":null}`,
		`{"type":"user_message","content":"hello","contextState":{}}`,
		`{"type":"user_message","content":"hello","contextState":1}`,
		`{"type":"user_message","content":"hello","contextState":[]}`,
		`{"type":"user_message","content":"hello","contextState":{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0,"compactionFailure":{"inputFingerprint":"` + strings.Repeat("a", 64) + `","kind":"no_savings","failedAt":2,"retryAfter":1}}}`,
	}
	result, err := Project(context.Background(), lines(valid))
	if err != nil || len(result.Rows) != 1 {
		t.Fatalf("valid contextState: rows=%+v err=%v", result.Rows, err)
	}
	result, err = Project(context.Background(), lines(invalid...))
	if err != nil {
		t.Fatalf("invalid contextState must not be refused: %v", err)
	}
	if len(result.Rows) != 0 {
		t.Fatalf("invalid contextState rows = %+v", result.Rows)
	}
	result, err = Project(context.Background(), lines(append(invalid, valid)...))
	if err != nil || len(result.Rows) != 1 || result.Rows[0].Line != len(invalid)+1 {
		t.Fatalf("mixed contextState rows=%+v err=%v", result.Rows, err)
	}
}

type tsToken struct {
	kind byte
	text string
}

func tokenizeContextSchemaSource(source string) []tsToken {
	var tokens []tsToken
	i := 0
	n := len(source)
	for i < n {
		c := source[i]
		switch {
		case c == ' ' || c == '\t' || c == '\r' || c == '\n':
			i++
		case c == '/' && i+1 < n && source[i+1] == '/':
			for i < n && source[i] != '\n' {
				i++
			}
		case c == '/' && i+1 < n && source[i+1] == '*':
			i += 2
			for i+1 < n && !(source[i] == '*' && source[i+1] == '/') {
				i++
			}
			i += 2
		case c == '/':
			// Regex literal: the file only uses these for field patterns.
			i++
			inClass := false
			for i < n {
				ch := source[i]
				if ch == '\\' {
					i += 2
					continue
				}
				if ch == '[' {
					inClass = true
					i++
					continue
				}
				if ch == ']' {
					inClass = false
					i++
					continue
				}
				if ch == '/' && !inClass {
					i++
					break
				}
				i++
			}
		case c == '"' || c == '\'' || c == '`':
			quote := c
			i++
			var builder strings.Builder
			for i < n && source[i] != quote {
				if source[i] == '\\' && i+1 < n {
					i++
					switch source[i] {
					case 'n':
						builder.WriteByte('\n')
					case 'r':
						builder.WriteByte('\r')
					case 't':
						builder.WriteByte('\t')
					case 'u':
						if i+4 < n {
							code, err := strconv.ParseInt(source[i+1:i+5], 16, 32)
							if err == nil {
								builder.WriteRune(rune(code))
								i += 5
								continue
							}
						}
						builder.WriteByte('u')
					default:
						builder.WriteByte(source[i])
					}
					i++
					continue
				}
				builder.WriteByte(source[i])
				i++
			}
			if i < n {
				i++
			}
			tokens = append(tokens, tsToken{kind: 's', text: builder.String()})
		case c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_' || c == '$':
			start := i
			i++
			for i < n && (source[i] >= 'a' && source[i] <= 'z' || source[i] >= 'A' && source[i] <= 'Z' ||
				source[i] >= '0' && source[i] <= '9' || source[i] == '_' || source[i] == '$') {
				i++
			}
			tokens = append(tokens, tsToken{kind: 'i', text: source[start:i]})
		case c >= '0' && c <= '9':
			start := i
			i++
			for i < n && (source[i] >= '0' && source[i] <= '9' || source[i] == '.' || source[i] == '_') {
				i++
			}
			tokens = append(tokens, tsToken{kind: 'n', text: source[start:i]})
		default:
			tokens = append(tokens, tsToken{kind: 'p', text: string(c)})
			i++
		}
	}
	return tokens
}

func extractZodObjectKeys(tokens []tsToken) [][]string {
	var result [][]string
	for i := 0; i+4 < len(tokens); i++ {
		if tokens[i].text != "z" || tokens[i+1].text != "." || tokens[i+2].text != "object" ||
			tokens[i+3].text != "(" || tokens[i+4].text != "{" {
			continue
		}
		braceDepth, bracketDepth, parenDepth := 0, 0, 0
		var keys []string
		for j := i + 4; j < len(tokens); j++ {
			token := tokens[j]
			if token.kind == 'p' {
				switch token.text {
				case "{":
					braceDepth++
				case "}":
					braceDepth--
				case "[":
					bracketDepth++
				case "]":
					bracketDepth--
				case "(":
					parenDepth++
				case ")":
					parenDepth--
				}
			}
			if braceDepth == 1 && bracketDepth == 0 && parenDepth == 0 &&
				(token.kind == 'i' || token.kind == 's') && j+1 < len(tokens) &&
				tokens[j+1].kind == 'p' && tokens[j+1].text == ":" {
				keys = append(keys, token.text)
			}
			if braceDepth == 0 {
				break
			}
		}
		result = append(result, keys)
	}
	return result
}

func extractFromEntriesFields(tokens []tsToken) []string {
	for i := 0; i+2 < len(tokens); i++ {
		if tokens[i].kind != 'i' || tokens[i].text != "fromEntries" ||
			tokens[i+1].text != "(" || tokens[i+2].text != "[" {
			continue
		}
		var names []string
		depth := 1
		for j := i + 3; j < len(tokens); j++ {
			token := tokens[j]
			if token.kind == 'p' {
				if token.text == "[" {
					depth++
				} else if token.text == "]" {
					depth--
					if depth == 0 {
						return names
					}
				}
			}
			if token.kind == 's' && depth == 1 {
				names = append(names, token.text)
			}
		}
		return names
	}
	return nil
}

func extractZodEnumArrays(tokens []tsToken) [][]string {
	var result [][]string
	for i := 0; i+4 < len(tokens); i++ {
		if tokens[i].kind != 'i' || tokens[i].text != "z" || tokens[i+1].text != "." ||
			tokens[i+2].text != "enum" || tokens[i+3].text != "(" || tokens[i+4].text != "[" {
			continue
		}
		var values []string
		depth := 1
		for j := i + 5; j < len(tokens); j++ {
			token := tokens[j]
			if token.kind == 'p' {
				if token.text == "[" {
					depth++
				} else if token.text == "]" {
					depth--
					if depth == 0 {
						break
					}
				}
			}
			if token.kind == 's' && depth == 1 {
				values = append(values, token.text)
			}
		}
		result = append(result, values)
	}
	return result
}

func extractConstStringArray(tokens []tsToken, name string) []string {
	for i := 0; i+3 < len(tokens); i++ {
		if tokens[i].kind == 'i' && tokens[i].text == name &&
			tokens[i+1].text == "=" && tokens[i+2].text == "[" {
			var values []string
			depth := 1
			for j := i + 3; j < len(tokens); j++ {
				token := tokens[j]
				if token.kind == 'p' {
					if token.text == "[" {
						depth++
					} else if token.text == "]" {
						depth--
						if depth == 0 {
							return values
						}
					}
				}
				if token.kind == 's' && depth == 1 {
					values = append(values, token.text)
				}
			}
			return values
		}
	}
	return nil
}

func readRepoSchemaFile(t *testing.T, relative string) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, relative)
		if raw, err := os.ReadFile(candidate); err == nil {
			if !utf8.Valid(raw) {
				t.Fatalf("%s is not valid UTF-8", relative)
			}
			return string(raw)
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("%s not found walking up from %s", relative, filepath.Dir(file))
		}
		dir = parent
	}
}

func TestContextStateSchemaPin(t *testing.T) {
	// This test pins every contextState field and enum Go knows to
	// src/session/contextSchema.ts and metadata.ts. If TypeScript adds a field
	// or enum value, this test must fail before Go silently drops rows.
	contextSchemaSource := readRepoSchemaFile(t, filepath.Join("src", "session", "contextSchema.ts"))
	metadataSource := readRepoSchemaFile(t, filepath.Join("src", "session", "metadata.ts"))
	contextTokens := tokenizeContextSchemaSource(contextSchemaSource)
	metadataTokens := tokenizeContextSchemaSource(metadataSource)

	tsObjects := extractZodObjectKeys(contextTokens)
	if len(tsObjects) != len(contextSchemaObjects) {
		t.Fatalf("contextSchema.ts has %d z.object definitions, Go pins %d", len(tsObjects), len(contextSchemaObjects))
	}
	for index, schema := range contextSchemaObjects {
		var goFields []string
		for _, field := range schema.fields {
			if !field.spread {
				goFields = append(goFields, field.name)
			}
		}
		if !reflect.DeepEqual(tsObjects[index], goFields) {
			t.Fatalf("z.object #%d fields differ:\n TS: %v\n Go: %v", index, tsObjects[index], goFields)
		}
	}
	if spread := extractFromEntriesFields(contextTokens); !reflect.DeepEqual(spread, contextUsageSpreadFields) {
		t.Fatalf("contextUsage spread fields differ:\n TS: %v\n Go: %v", spread, contextUsageSpreadFields)
	}
	if enums := extractZodEnumArrays(contextTokens); !reflect.DeepEqual(enums, contextSchemaEnums) {
		t.Fatalf("z.enum lists differ:\n TS: %v\n Go: %v", enums, contextSchemaEnums)
	}
	if fields := extractConstStringArray(metadataTokens, "sessionContextCheckpointFields"); !reflect.DeepEqual(fields, checkpointFieldsEnum) {
		t.Fatalf("sessionContextCheckpointFields differ:\n TS: %v\n Go: %v", fields, checkpointFieldsEnum)
	}
}
