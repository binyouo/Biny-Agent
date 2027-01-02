package sessionmessages

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/binyouo/Biny-Agent/server-go/internal/sessionfile"
)

func user(id, parent string) string { return node("user_message", `"content":"u"`, id, parent) }
func agent(id, parent string, parts ...string) string {
	return node("agent_message", `"message":{"role":"assistant","content":[`+strings.Join(parts, ",")+`]}`, id, parent)
}
func node(kind, body, id, parent string) string {
	line := `{"type":"` + kind + `",` + body
	if id != "" {
		line += `,"messageId":"` + id + `"`
	}
	if parent != "" {
		line += `,"parentMessageId":"` + parent + `"`
	}
	return line + "}"
}
func text() string { return `{"type":"text","text":"t"}` }
func part(id string) string {
	return `{"type":"toolCall","id":"` + id + `","name":"t","arguments":{}}`
}
func call(id string, more ...string) string {
	return `{"type":"tool_call","tool":"t","toolCallId":"` + id + `"` + strings.Join(more, "") + `}`
}
func answer(id string, more ...string) string {
	return `{"type":"tool_result","tool":"t","toolCallId":"` + id + `","result":"ok"` + strings.Join(more, "") + `}`
}
func selected(slot, id string) string {
	return `{"type":"message_version_selected","slotId":"` + slot + `","messageId":"` + id + `"}`
}

const (
	recovered = `,"recovered":true`
	audit     = `,"auditOnly":true`
	imported  = `,"importSource":{"format":"claude","record":1}`
	status    = `{"type":"error","message":""}`
	stopped   = `{"type":"turn_interrupted","reason":"interrupted","content":"x"}`
	flat      = `{"type":"assistant_message","content":"a"}`
)

func skipped(id string) string {
	return `{"type":"tool_result","tool":"t","toolCallId":"` + id + `","executionStatus":"cancelled","result":{"status":"skipped"}}`
}

type ruleCase struct {
	name  string
	lines []string
	want  string
}

func runRuleCases(t *testing.T, cases []ruleCase) {
	t.Helper()
	storage := newTestStorage(t)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := messageSummary(mustRead(t, storage, tc.lines, 0, 200, false)); got != tc.want {
				t.Fatalf("got  %s\nwant %s", got, tc.want)
			}
		})
	}
}

// README section 6 step 2.
func TestActiveBranchShapes(t *testing.T) {
	tree := []string{user("r", ""), agent("a", "r", text()), user("b", "a"), agent("c", "r", text()), user("d", "c")}
	with := func(more ...string) []string { return append(append([]string{}, tree...), more...) }
	runRuleCases(t, []ruleCase{
		{"without selection the last node decides", tree, "user[1];agent[4];user[5];"},
		{"select an inner node keeps its last descendant", with(selected("a", "a")), "user[1];agent[2];user[3];"},
		{"select a leaf", with(selected("b", "b")), "user[1];agent[2];user[3];"},
		{"select the root keeps the last node", with(selected("r", "r")), "user[1];agent[4];user[5];"},
		{"later descendant becomes the deepest", with(selected("b", "b"), selected("a", "a")), "user[1];agent[2];user[3];"},
		{"earlier ancestor stays", with(selected("a", "a"), selected("b", "b")), "user[1];agent[2];user[3];"},
		{"earlier choice on another branch is dropped", with(selected("b", "b"), selected("c", "c")), "user[1];agent[4];user[5];"},
		{"dropped choice does not block an older ancestor", with(selected("r", "r"), selected("d", "d"), selected("a", "a")), "user[1];agent[2];user[3];"},
		{"a slot keeps its last choice and moves to the end", with(selected("a", "a"), selected("c", "c"), selected("a", "a")), "user[1];agent[2];user[3];"},
		{"an unknown choice disables narrowing and falls back to the last node", with(selected("a", "a"), selected("gone", "gone")), "user[1];agent[4];user[5];"},
		{"a foreign slot disables narrowing", with(selected("x", "a"), selected("c", "c")), "user[1];agent[4];user[5];"},
		{"a foreign slot alone still selects", with(selected("x", "a")), "user[1];agent[2];user[3];"},
		{"self parent", []string{user("a", "a"), user("b", "a")}, "user[1];user[2];"},
		{"a tail into a cycle counts the whole cycle", []string{user("a", "b"), user("b", "a"), user("t", "a"), user("o", ""), selected("b", "b")}, "user[1];user[2];user[3];"},
		{"a cycle disables narrowing", []string{user("a", "b"), user("b", "a"), user("o", ""), user("p", ""), selected("p", "p"), selected("o", "o")}, "user[4];"},
		{"unrelated choices narrow to the last one", []string{user("a", ""), user("b", ""), user("d", ""), user("e", ""), user("z", ""), selected("a", "a"), selected("b", "b")}, "user[2];"},
		{"a duplicate id disables narrowing", []string{user("a", ""), user("b", ""), user("d", ""), user("d", ""), user("z", ""), selected("a", "a"), selected("b", "b")}, "user[5];"},
		{"two roots", []string{user("a", ""), user("b", ""), selected("a", "a")}, "user[1];"},
		{"parent written after the child", []string{user("b", "a"), user("a", ""), selected("b", "b")}, "user[1];user[2];"},
		{"audit user messages are not nodes", []string{user("a", ""), `{"type":"user_message","content":"q","messageId":"z","auditOnly":true}`}, "user[1];"},
		{"assistant_message follows its node", []string{user("r", ""), agent("a", "r", text()), user("b", "r"),
			`{"type":"assistant_message","content":"old","messageId":"a"}`, `{"type":"assistant_message","content":"own","messageId":"none"}`}, "user[1];user[3];assistant[5];"},
	})
}

func TestActiveRuns(t *testing.T) {
	numbered := func(sequence int, run, line string) string {
		owner := ""
		if run != "" {
			owner = `,"runId":"` + run + `"`
		}
		return strings.TrimSuffix(line, "}") + fmt.Sprintf(`,"runtime":{"eventId":"e%d","eventSeq":%d%s}}`, sequence, sequence, owner)
	}
	runRuleCases(t, []ruleCase{
		{"interrupted and flat messages of another run are dropped", []string{
			numbered(1, "r1", user("a", "")), numbered(2, "r1", stopped), numbered(3, "r2", user("b", "")), numbered(4, "r2", stopped), numbered(5, "r1", flat), numbered(6, "r2", flat),
		}, "user[3];interrupted[4];assistant[6];"},
		{"no run on the branch keeps every run", []string{numbered(1, "", user("a", "")), numbered(2, "r2", stopped)}, "user[1];interrupted[2];"},
		{"events without a run are kept", []string{numbered(1, "r1", user("a", "")), numbered(2, "", stopped)}, "user[1];interrupted[2];"},
	})
}

// README section 6 steps 1, 4, 5 and 6.
func TestProjectionRules(t *testing.T) {
	runRuleCases(t, []ruleCase{
		{"recovered results keep file order at one position", []string{call("a"), call("b"), user("", ""), answer("b", recovered), answer("a", recovered)}, "toolCalls[1,2];toolResult[4];toolResult[5];user[3];"},
		{"a recovered result without a call goes last", []string{answer("x", recovered), user("", "")}, "user[2];toolResult[1];"},
		{"the last call decides the position", []string{call("a"), user("", ""), call("a"), user("", ""), answer("a", recovered)}, "toolCalls[1];user[2];toolCalls[3];toolResult[5];user[4];"},
		{"an audit call gives a position", []string{call("a", audit), user("", ""), answer("a", recovered)}, "toolResult[3];user[2];"},
		{"a canonical tool result is no boundary", []string{call("a"), `{"type":"agent_message","message":{"role":"toolResult","toolCallId":"z","toolName":"t","content":[]}}`, answer("a", recovered)}, "toolCalls[1];agent[2];toolResult[3];"},
		{"audit recovered results are dropped", []string{call("a"), user("", ""), answer("a", recovered, audit), answer("a")}, "toolCalls[1];user[2];toolResult[4];"},
		{"recovered false is an ordinary result", []string{call("a"), user("", ""), answer("a", `,"recovered":false`)}, "toolCalls[1];user[2];toolResult[3];"},

		{"audit events do not flush calls", []string{call("a"), `{"type":"user_message","content":"q","auditOnly":true}`, `{"type":"assistant_message","content":"q","auditOnly":true}`, call("z", audit), answer("z", audit), call("b"), answer("a"), answer("b")}, "toolCalls[1,6];toolResult[7];toolResult[8];"},
		{"other events flush calls", []string{call("a"), status, call("b"), answer("a"), answer("b")}, "toolCalls[1];toolCalls[1,3];toolResult[4];toolResult[5];"},
		{"settled calls start over", []string{call("a"), answer("a"), call("b"), answer("b")}, "toolCalls[1];toolResult[2];toolCalls[3];toolResult[4];"},
		{"unsettled calls repeat after a result", []string{call("a"), call("b"), answer("a"), call("c"), answer("b"), answer("c")}, "toolCalls[1,2];toolResult[3];toolCalls[1,2,4];toolResult[5];toolResult[6];"},
		{"user, interrupted and flat assistant clear calls", []string{call("a"), user("", ""), call("b"), stopped, call("c"), flat, call("d"), answer("a"), answer("b"), answer("c"), answer("d")},
			"toolCalls[1];user[2];toolCalls[3];interrupted[4];toolCalls[5];assistant[6];toolCalls[7];toolResult[8];toolResult[9];toolResult[10];toolResult[11];"},
		{"an empty flat assistant still clears calls", []string{call("a"), `{"type":"assistant_message","content":""}`, call("b"), answer("a"), answer("b")}, "toolCalls[1];toolCalls[3];toolResult[4];toolResult[5];"},
		{"calls left at the end are flushed", []string{answer("z"), call("a", imported), skipped("z"), `{"type":"agent_message","message":{"role":"toolResult","toolCallId":"a","toolName":"t","content":[]}}`}, "toolResult[1];toolCalls[2];toolResult[3];agent[4];"},

		{"all parts discarded leaves no message", []string{user("", ""), agent("", "", part("a")), skipped("a")}, "user[1];toolResult[3];"},
		{"an assistant without parts leaves no message but starts a canonical turn", []string{agent("", ""), flat}, ""},
		{"omitted indexes ascend", []string{agent("", "", part("a"), text(), part("b"), part("c"), part("a")), skipped("a"), answer("b"), skipped("c")}, "agent[1] omit=0,3,4;toolResult[2];toolResult[3];toolResult[4];"},
		{"a discarded call and its result are skipped", []string{call("a"), call("b"), skipped("a"), answer("b")}, "toolCalls[2];toolResult[4];"},
		{"only cancelled and skipped together discard", []string{call("a"), `{"type":"tool_result","tool":"t","toolCallId":"a","executionStatus":"failed","result":{"status":"skipped"}}`, call("b"), answer("b", `,"executionStatus":"cancelled"`)}, "toolCalls[1];toolResult[2];toolCalls[3];toolResult[4];"},

		{"canonical calls and results are not repeated", []string{call("a"), answer("a"), agent("", "", part("a")), `{"type":"agent_message","message":{"role":"toolResult","toolCallId":"a","toolName":"t","content":[]}}`}, "agent[3];agent[4];"},
		{"the last audited result is used, in part order", []string{agent("", "", part("b"), part("a")), answer("a"), answer("b"), answer("a")}, "agent[1];toolResult[3];toolResult[4];"},
		{"an audit result is not used", []string{agent("", "", part("a")), answer("a", audit)}, "agent[1];"},
		{"one result for a repeated part", []string{agent("", "", part("a")), agent("", "", part("a")), answer("a")}, "agent[1];toolResult[3];agent[2];"},
		{"calls after text are left out of a canonical turn", []string{agent("", "", text()), call("a"), answer("a")}, "agent[1];"},
		{"interrupted leaves the canonical turn", []string{agent("", "", text()), stopped, flat}, "agent[1];interrupted[2];assistant[3];"},
		{"an imported result is kept in a canonical turn", []string{agent("", "", text()), call("a"), answer("a", imported)}, "agent[1];toolResult[3];"},

		{"the tail batch ends at a user message", []string{agent("", "", part("x")), call("a"), user("", ""), answer("a"), answer("x")}, "agent[1];toolResult[5];toolCalls[2];user[3];toolResult[4];"},
		{"the tail batch ends at an interruption", []string{agent("", "", part("x")), answer("x"), stopped, `{"type":"agent_message","message":{"role":"toolResult","toolCallId":"q","toolName":"t","content":[]}}`, call("a"), answer("a")}, "agent[1];toolResult[2];interrupted[3];agent[4];"},
		{"an audit user message does not end the tail batch", []string{agent("", "", part("x")), answer("x"), `{"type":"user_message","content":"q","auditOnly":true}`, call("a"), answer("a")}, "agent[1];toolResult[2];toolCalls[4];toolResult[5];"},
		{"a later assistant takes over the frontier", []string{agent("", "", part("x")), answer("x"), call("a"), answer("a"), agent("", "", text())}, "agent[1];toolResult[2];agent[5];"},
		{"a tail id is forgotten after a user message", []string{agent("", "", part("x")), call("a"), user("", ""), agent("", "", text()), answer("a"), answer("x")}, "agent[1];toolResult[6];toolCalls[2];user[3];agent[4];"},
	})
}

func TestPageSourceBoundary(t *testing.T) {
	storage := newTestStorage(t)
	// 100 toolCalls of 450 to 549 sources are 49950; each user message adds one.
	build := func(users int) []string {
		var lines []string
		for i := 0; i < users; i++ {
			lines = append(lines, user("", ""))
		}
		ids := 0
		next := func() { lines = append(lines, call(fmt.Sprintf("c%d", ids))); ids++ }
		for ids < 449 {
			next()
		}
		for i := 0; i < 100; i++ {
			next()
			lines = append(lines, status)
		}
		for i := 0; i < ids; i++ {
			lines = append(lines, answer(fmt.Sprintf("c%d", i)))
		}
		return lines
	}
	result := mustRead(t, storage, build(50), 0, 150, false)
	sources := 0
	for _, message := range result.Messages {
		sources += len(message.Sources)
	}
	if sources != MaxPageSources || len(result.Messages[50].Sources) != 450 || len(result.Messages[149].Sources) != 549 {
		t.Fatalf("sources = %d", sources)
	}
	_, err := readLines(t, storage, build(51), 0, 151, false)
	expectCode(t, err, CodeUnsupportedPageSize)
}

// README section 4: the first matching reason is reported.
func TestRefusalOrder(t *testing.T) {
	storage := newTestStorage(t)
	gap := []string{`{"type":"error","message":"","runtime":{"eventId":"a","eventSeq":1}}`, `{"type":"error","message":"","runtime":{"eventId":"b","eventSeq":3}}`}
	deep := `{"type":"user_message","content":"x","deep":` + strings.Repeat("[", 1000) + strings.Repeat("]", 1000) + `,"__proto__":1}`
	for _, tc := range []struct {
		name  string
		lines []string
		code  string
	}{
		{"the first bad line wins", []string{deep, `{`}, sessionfile.CodeUnsupportedNestingDepth},
		{"a line error wins over history", append(append([]string{}, gap...), `{`), sessionfile.CodeUnsupportedInvalidEvent},
		{"history wins over an open call", append([]string{call("a")}, gap...), CodeUnsupportedInvalidHistory},
		{"a later ledger error wins over an open call", []string{call("a"), `{"type":"tool_execution","tool":"t","toolCallId":"","sequence":1,"operationId":"o","state":"running"}`}, CodeUnsupportedInvalidHistory},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := readLines(t, storage, tc.lines, 0, 200, false)
			expectCode(t, err, tc.code)
		})
	}
	t.Run("an open call wins over the page size", func(t *testing.T) {
		var lines []string
		for i := 0; i < 600; i++ {
			lines = append(lines, call(fmt.Sprintf("c%d", i)))
			if i >= 400 {
				lines = append(lines, status)
			}
		}
		_, err := readLines(t, storage, lines, 0, 200, false)
		expectCode(t, err, CodeUnsupportedOpenToolCall)
	})
	t.Run("a file change wins over history", func(t *testing.T) {
		request := storage.baseRequest(t, "order.jsonl", linesData(call("a")), 0, 200, false)
		_, err := readMessagesWithHook(context.Background(), request, func(int64) error { return os.Truncate(request.Path, 0) })
		expectCode(t, err, sessionfile.CodeUnsupportedFileChange)
	})
	t.Run("a parameter error wins over the path", func(t *testing.T) {
		request := storage.baseRequest(t, "order.jsonl", nil, 0, 200, false)
		request.Path = "relative"
		_, err := ParseParams(storage.paramsRaw(t, request, 0, 201, false))
		expectCode(t, err, "invalid_request")
		_, err = ParseParams(storage.paramsRaw(t, request, 0, 200, false))
		expectCode(t, err, sessionfile.CodeUnsupportedPath)
	})
}

func TestHistoryDetails(t *testing.T) {
	storage := newTestStorage(t)
	run := func(sequence int, turn string) string {
		if turn != "" {
			turn = `,"turnId":"` + turn + `"`
		}
		return fmt.Sprintf(`,"runtime":{"eventId":"e%d","eventSeq":%d%s}`, sequence, sequence, turn)
	}
	execution := func(operation string, more string) string {
		return `{"type":"tool_execution","tool":"t","toolCallId":"a","sequence":1,"operationId":"` + operation + `","state":"running"` + more + `}`
	}
	op := func(value string) string { return `,"operationId":"` + value + `"` }
	for _, tc := range []struct {
		name  string
		lines []string
		code  string
	}{
		{"numbering may start anywhere", []string{call("a", run(41, "")), answer("a", run(42, ""))}, ""},
		{"repeated number", []string{call("a", run(1, "")), `{"type":"error","message":"","runtime":{"eventId":"x","eventSeq":1}}`, answer("a")}, CodeUnsupportedInvalidHistory},
		{"events without runtime do not break numbering", []string{call("a", run(1, "")), status, answer("a", run(2, ""))}, ""},
		{"audit tool facts need no id", []string{`{"type":"tool_call","tool":"t","auditOnly":true}`, `{"type":"tool_result","tool":"t","result":1,"auditOnly":true}`}, ""},
		{"empty id", []string{call("")}, CodeUnsupportedInvalidHistory},
		{"result without a call", []string{answer("a", run(1, ""))}, CodeUnsupportedInvalidHistory},
		{"result without a call and without runtime", []string{answer("a")}, ""},
		{"audit runtime result still pairs", []string{answer("a", run(1, ""), audit)}, CodeUnsupportedInvalidHistory},
		{"a call without runtime registers even when written later", []string{answer("a", run(1, "")), call("a", audit)}, ""},
		{"the first call without runtime names the tool", []string{call("a"), `{"type":"tool_call","tool":"other","toolCallId":"a"}`, answer("a", run(1, ""))}, ""},
		{"a runtime call replaces the one without", []string{`{"type":"tool_call","tool":"other","toolCallId":"a"}`, call("a", run(1, "")), answer("a", run(2, ""))}, ""},
		{"execution changes the tool", []string{`{"type":"tool_call","tool":"other","toolCallId":"a"}`, execution("o", run(1, "")), answer("a")}, CodeUnsupportedInvalidHistory},
		{"execution without the turn of its call", []string{call("a", run(1, "t1")), execution("o", run(2, "")), answer("a")}, CodeUnsupportedInvalidHistory},
		{"execution with a turn its call lacks", []string{call("a", run(1, "")), execution("o", run(2, "t1")), answer("a")}, ""},
		{"result operation differs", []string{call("a", run(1, "")), execution("o", run(2, "")), answer("a", run(3, ""), op("p"))}, CodeUnsupportedInvalidHistory},
		{"an empty operation counts as a value", []string{call("a", run(1, "")), execution("", run(2, "")), answer("a", run(3, ""), op("p"))}, CodeUnsupportedInvalidHistory},
		{"execution after a result with another operation", []string{call("a", run(1, "")), answer("a", run(2, ""), op("p")), execution("o", run(3, ""))}, CodeUnsupportedInvalidHistory},
		{"result operation is free without runtime", []string{call("a"), execution("o", ""), answer("a", op("p"))}, ""},
		{"executions without runtime change operation", []string{call("a"), execution("o", ""), execution("p", ""), answer("a")}, CodeUnsupportedInvalidHistory},
		{"an audit call opens nothing", []string{call("a", audit)}, ""},
		{"an audit result closes a call", []string{call("a"), answer("a", audit)}, ""},
		{"a result before its call closes nothing", []string{answer("a"), call("a")}, CodeUnsupportedOpenToolCall},
		{"an execution opens a call", []string{execution("o", "")}, CodeUnsupportedOpenToolCall},
		{"a canonical result closes a call", []string{call("a"), `{"type":"agent_message","message":{"role":"toolResult","toolCallId":"a","toolName":"t","content":[]}}`}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := readLines(t, storage, tc.lines, 0, 200, false)
			if tc.code == "" {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				return
			}
			expectCode(t, err, tc.code)
		})
	}
}
