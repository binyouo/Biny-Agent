package protocol

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestParseRequestValid(t *testing.T) {
	body := []byte(`{"id":"r1","method":"ping","params":{"a":1},"deadlineMs":250}`)
	req, perr := ParseRequest(body)
	if perr != nil {
		t.Fatalf("unexpected error: %v", perr)
	}
	if req.ID != "r1" || req.Method != "ping" {
		t.Fatalf("req = %+v", req)
	}
	if req.DeadlineMs == nil || *req.DeadlineMs != 250 {
		t.Fatalf("deadline = %v", req.DeadlineMs)
	}
	if string(req.Params) != `{"a":1}` {
		t.Fatalf("params = %s", req.Params)
	}

	req, perr = ParseRequest([]byte(`{"id":"r2","method":"shutdown"}`))
	if perr != nil {
		t.Fatalf("default params error: %v", perr)
	}
	if string(req.Params) != `{}` || req.DeadlineMs != nil {
		t.Fatalf("defaults: params=%s deadline=%v", req.Params, req.DeadlineMs)
	}
}

func TestParseRequestRejectsInvalidPayloads(t *testing.T) {
	tests := []struct {
		name     string
		body     string
		wantID   string
		wantCode string
	}{
		{name: "invalid json", body: `{not json`, wantCode: CodeInvalidJSON},
		{name: "empty body", body: ``, wantCode: CodeInvalidJSON},
		{name: "array", body: `[]`, wantCode: CodeInvalidRequest},
		{name: "null", body: `null`, wantCode: CodeInvalidRequest},
		{name: "missing id", body: `{"method":"ping"}`, wantCode: CodeInvalidRequest},
		{name: "empty id", body: `{"id":"","method":"ping"}`, wantCode: CodeInvalidRequest},
		{name: "numeric id", body: `{"id":7,"method":"ping"}`, wantCode: CodeInvalidRequest},
		{name: "null id", body: `{"id":null,"method":"ping"}`, wantCode: CodeInvalidRequest},
		{name: "missing method", body: `{"id":"r1"}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "empty method", body: `{"id":"r1","method":""}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "numeric method", body: `{"id":"r1","method":3}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "array params", body: `{"id":"r1","method":"ping","params":[]}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "string params", body: `{"id":"r1","method":"ping","params":"x"}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "null params", body: `{"id":"r1","method":"ping","params":null}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "zero deadline", body: `{"id":"r1","method":"ping","deadlineMs":0}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "negative deadline", body: `{"id":"r1","method":"ping","deadlineMs":-5}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "float deadline", body: `{"id":"r1","method":"ping","deadlineMs":1.5}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "string deadline", body: `{"id":"r1","method":"ping","deadlineMs":"50"}`, wantID: "r1", wantCode: CodeInvalidRequest},
		{name: "null deadline", body: `{"id":"r1","method":"ping","deadlineMs":null}`, wantID: "r1", wantCode: CodeInvalidRequest},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			req, perr := ParseRequest([]byte(test.body))
			if perr == nil {
				t.Fatalf("expected error, got request %+v", req)
			}
			if perr.Code != test.wantCode {
				t.Fatalf("code = %q, want %q (%s)", perr.Code, test.wantCode, perr.Message)
			}
			if req.ID != test.wantID {
				t.Fatalf("echo id = %q, want %q", req.ID, test.wantID)
			}
		})
	}
}

type nestedLeaf struct {
	Label string `json:"label"`
	Count int    `json:"count"`
}

type nestedPayload struct {
	Name   string                `json:"name"`
	Leaf   nestedLeaf            `json:"leaf"`
	Items  []nestedLeaf          `json:"items"`
	Lookup map[string]nestedLeaf `json:"lookup"`
	Ref    *nestedLeaf           `json:"ref"`
	Flag   bool                  `json:"flag"`
}

func TestResponseMarshalsNestedCustomTypes(t *testing.T) {
	payload := nestedPayload{
		Name:  "root",
		Leaf:  nestedLeaf{Label: "one", Count: 1},
		Items: []nestedLeaf{{Label: "two", Count: 2}},
		Lookup: map[string]nestedLeaf{
			"k": {Label: "three", Count: 3},
		},
		Ref:  &nestedLeaf{Label: "four", Count: 4},
		Flag: true,
	}
	data, err := json.Marshal(NewSuccess("nested", payload))
	if err != nil {
		t.Fatal(err)
	}

	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded["ok"] != true || decoded["id"] != "nested" {
		t.Fatalf("envelope = %s", data)
	}
	if _, hasError := decoded["error"]; hasError {
		t.Fatalf("success response contains error: %s", data)
	}
	result, ok := decoded["result"].(map[string]any)
	if !ok {
		t.Fatalf("result is not an object: %s", data)
	}
	if result["name"] != "root" || result["flag"] != true {
		t.Fatalf("result = %#v", result)
	}
	leaf, ok := result["leaf"].(map[string]any)
	if !ok || leaf["label"] != "one" || leaf["count"] != float64(1) {
		t.Fatalf("nested leaf = %#v", result["leaf"])
	}
	items, ok := result["items"].([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("items = %#v", result["items"])
	}
	item, ok := items[0].(map[string]any)
	if !ok || item["label"] != "two" {
		t.Fatalf("item = %#v", items[0])
	}
	lookup, ok := result["lookup"].(map[string]any)
	if !ok {
		t.Fatalf("lookup = %#v", result["lookup"])
	}
	mapped, ok := lookup["k"].(map[string]any)
	if !ok || mapped["label"] != "three" {
		t.Fatalf("lookup[k] = %#v", lookup["k"])
	}
	ref, ok := result["ref"].(map[string]any)
	if !ok || ref["label"] != "four" {
		t.Fatalf("ref = %#v", result["ref"])
	}
}

func TestResponseShapes(t *testing.T) {
	empty, err := json.Marshal(NewSuccess("s1", struct{}{}))
	if err != nil {
		t.Fatal(err)
	}
	if string(empty) != `{"id":"s1","ok":true,"result":{}}` {
		t.Fatalf("empty success = %s", empty)
	}

	nilResult, err := json.Marshal(NewSuccess("s2", nil))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(nilResult), `"result":{}`) {
		t.Fatalf("nil result = %s", nilResult)
	}

	failure, err := json.Marshal(NewFailure("f1", CodeInvalidRequest, "bad input"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(failure), `"result"`) {
		t.Fatalf("failure contains result: %s", failure)
	}
	var decoded struct {
		ID    string `json:"id"`
		OK    bool   `json:"ok"`
		Error Error  `json:"error"`
	}
	if err := json.Unmarshal(failure, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.ID != "f1" || decoded.OK || decoded.Error.Code != CodeInvalidRequest || decoded.Error.Message != "bad input" {
		t.Fatalf("failure = %+v (%s)", decoded, failure)
	}
}
