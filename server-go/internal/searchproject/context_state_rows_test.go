package searchproject

import (
	"context"
	"strings"
	"testing"
)

func minimalContextStateForProject(extra string) string {
	if extra != "" {
		extra = "," + extra
	}
	return `{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0` + extra + `}`
}

func TestProjectContextStateValidationRows(t *testing.T) {
	valid := `{"type":"user_message","content":"hello","contextState":` + minimalContextStateForProject("") + `}`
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
