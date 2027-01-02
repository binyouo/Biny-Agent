package server_test

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/frame"
	"github.com/binyouo/Biny-Agent/server-go/internal/server"
)

type testClient struct {
	t       *testing.T
	reqW    *io.PipeWriter
	respR   *io.PipeReader
	writeMu sync.Mutex
	frames  chan testFrame
	done    chan struct{}
	exitErr error
}

type testFrame struct {
	body []byte
	err  error
}

type wireResponse struct {
	ID     string          `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  *wireError      `json:"error"`
}

type wireError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func newTestClient(t *testing.T, opts server.Options) *testClient {
	t.Helper()
	reqR, reqW := io.Pipe()
	respR, respW := io.Pipe()
	opts.In = reqR
	opts.Out = respW
	if opts.Err == nil {
		opts.Err = io.Discard
	}
	srv, err := server.New(opts)
	if err != nil {
		t.Fatalf("server.New: %v", err)
	}

	c := &testClient{
		t:      t,
		reqW:   reqW,
		respR:  respR,
		frames: make(chan testFrame, 128),
		done:   make(chan struct{}),
	}
	go func() {
		c.exitErr = srv.Serve(t.Context())
		respW.Close()
		close(c.done)
	}()
	go func() {
		for {
			body, err := frame.Read(respR)
			c.frames <- testFrame{body: body, err: err}
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() {
		reqW.Close()
		respR.Close()
		select {
		case <-c.done:
		case <-time.After(3 * time.Second):
			t.Errorf("server did not exit during cleanup")
		}
	})
	return c
}

func (c *testClient) writeRaw(data []byte) {
	c.t.Helper()
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if _, err := c.reqW.Write(data); err != nil {
		c.t.Fatalf("write raw: %v", err)
	}
}

func (c *testClient) send(message any) {
	c.t.Helper()
	data, err := frame.Encode(message)
	if err != nil {
		c.t.Fatalf("encode request: %v", err)
	}
	c.writeRaw(data)
}

func (c *testClient) sendBody(body []byte) {
	c.t.Helper()
	data := make([]byte, 4+len(body))
	binary.BigEndian.PutUint32(data[:4], uint32(len(body)))
	copy(data[4:], body)
	c.writeRaw(data)
}

func (c *testClient) sendJSON(body string) {
	c.t.Helper()
	c.sendBody([]byte(body))
}

func (c *testClient) read(timeout time.Duration) wireResponse {
	c.t.Helper()
	select {
	case result := <-c.frames:
		if result.err != nil {
			c.t.Fatalf("read frame: %v", result.err)
		}
		var resp wireResponse
		if err := json.Unmarshal(result.body, &resp); err != nil {
			c.t.Fatalf("decode response %q: %v", result.body, err)
		}
		return resp
	case <-time.After(timeout):
		c.t.Fatal("timed out waiting for response")
		return wireResponse{}
	}
}

func (c *testClient) hello(id string) wireResponse {
	c.t.Helper()
	c.send(map[string]any{
		"id":     id,
		"method": "hello",
		"params": map[string]any{"protocolVersion": 1, "clientVersion": "test-client"},
	})
	resp := c.read(2 * time.Second)
	if !resp.OK {
		c.t.Fatalf("hello failed: %+v", resp.Error)
	}
	return resp
}

func (c *testClient) waitExit(timeout time.Duration) error {
	c.t.Helper()
	select {
	case <-c.done:
		return c.exitErr
	case <-time.After(timeout):
		c.t.Fatal("timed out waiting for server exit")
		return nil
	}
}

func (c *testClient) expectEOF(timeout time.Duration) {
	c.t.Helper()
	select {
	case result := <-c.frames:
		if result.err == nil {
			c.t.Fatalf("expected EOF, got frame %q", result.body)
		}
		if !errors.Is(result.err, io.EOF) && !errors.Is(result.err, io.ErrClosedPipe) {
			c.t.Fatalf("expected EOF, got %v", result.err)
		}
	case <-time.After(timeout):
		c.t.Fatal("timed out waiting for stdout EOF")
	}
}

func requireError(t *testing.T, resp wireResponse, id, code string) {
	t.Helper()
	if resp.ID != id {
		t.Fatalf("id = %q, want %q", resp.ID, id)
	}
	if resp.OK {
		t.Fatalf("response unexpectedly succeeded: %+v", resp)
	}
	if resp.Error == nil {
		t.Fatalf("response has no error: %+v", resp)
	}
	if resp.Error.Code != code {
		t.Fatalf("error code = %q, want %q (%s)", resp.Error.Code, code, resp.Error.Message)
	}
	if len(resp.Result) != 0 {
		t.Fatalf("error response contains result: %s", resp.Result)
	}
}

func decodeResult[T any](t *testing.T, resp wireResponse) T {
	t.Helper()
	if !resp.OK {
		t.Fatalf("response failed: %+v", resp.Error)
	}
	var out T
	if err := json.Unmarshal(resp.Result, &out); err != nil {
		t.Fatalf("decode result %s: %v", resp.Result, err)
	}
	return out
}

func TestHandshakeSuccessAndShutdown(t *testing.T) {
	c := newTestClient(t, server.Options{Version: "1.2.3"})
	hello := c.hello("h1")
	result := decodeResult[struct {
		ProtocolVersion int            `json:"protocolVersion"`
		ServerVersion   string         `json:"serverVersion"`
		Methods         []string       `json:"methods"`
		Revisions       map[string]int `json:"revisions"`
	}](t, hello)
	if result.ProtocolVersion != 1 || result.ServerVersion != "1.2.3" {
		t.Fatalf("hello result = %+v", result)
	}
	wantMethods := []string{"cancel", "hello", "ping", "read.page", "search.project", "session.messages", "session.summary", "shutdown", "usage.scan", "workspace.scan", "workspace.snapshot"}
	if fmt.Sprint(result.Methods) != fmt.Sprint(wantMethods) {
		t.Fatalf("methods = %v, want %v", result.Methods, wantMethods)
	}
	if len(result.Revisions) != 7 || result.Revisions["usage.scan"] != 1 || result.Revisions["workspace.scan"] != 1 || result.Revisions["workspace.snapshot"] != 1 || result.Revisions["search.project"] != 2 || result.Revisions["read.page"] != 1 || result.Revisions["session.summary"] != 1 || result.Revisions["session.messages"] != 1 {
		t.Fatalf("revisions = %v, want usage.scan:1 workspace.scan:1 workspace.snapshot:1 search.project:2 read.page:1 session.summary:1 session.messages:1", result.Revisions)
	}
	for _, builtinName := range []string{"hello", "ping", "cancel", "shutdown", "debug.sleep"} {
		if _, listed := result.Revisions[builtinName]; listed {
			t.Fatalf("builtin %q must not appear in revisions: %v", builtinName, result.Revisions)
		}
	}

	c.send(map[string]any{"id": "p1", "method": "ping"})
	ping := c.read(2 * time.Second)
	pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, ping)
	if !pong.Pong {
		t.Fatalf("pong = %v", pong)
	}

	c.send(map[string]any{"id": "sh1", "method": "shutdown"})
	shutdown := c.read(2 * time.Second)
	if !shutdown.OK || string(shutdown.Result) != `{}` {
		t.Fatalf("shutdown response = %+v result=%s", shutdown, shutdown.Result)
	}
	if err := c.waitExit(2 * time.Second); err != nil {
		t.Fatalf("shutdown exit error: %v", err)
	}
	c.expectEOF(time.Second)
}

func TestDebugMethodsGatedByFlag(t *testing.T) {
	enabled := newTestClient(t, server.Options{EnableDebugMethods: true})
	hello := enabled.hello("h1")
	result := decodeResult[struct {
		Methods []string `json:"methods"`
	}](t, hello)
	want := []string{"cancel", "debug.sleep", "hello", "ping", "read.page", "search.project", "session.messages", "session.summary", "shutdown", "usage.scan", "workspace.scan", "workspace.snapshot"}
	if fmt.Sprint(result.Methods) != fmt.Sprint(want) {
		t.Fatalf("methods = %v, want %v", result.Methods, want)
	}
	enabled.send(map[string]any{"id": "d1", "method": "debug.sleep", "params": map[string]any{"ms": 0}})
	slept := decodeResult[struct {
		SleptMs int64 `json:"sleptMs"`
	}](t, enabled.read(2*time.Second))
	if slept.SleptMs != 0 {
		t.Fatalf("slept = %+v", slept)
	}

	disabled := newTestClient(t, server.Options{})
	hello = disabled.hello("h1")
	result = decodeResult[struct {
		Methods []string `json:"methods"`
	}](t, hello)
	want = []string{"cancel", "hello", "ping", "read.page", "search.project", "session.messages", "session.summary", "shutdown", "usage.scan", "workspace.scan", "workspace.snapshot"}
	if fmt.Sprint(result.Methods) != fmt.Sprint(want) {
		t.Fatalf("methods = %v, want %v", result.Methods, want)
	}
	disabled.send(map[string]any{"id": "d1", "method": "debug.sleep", "params": map[string]any{"ms": 0}})
	requireError(t, disabled.read(2*time.Second), "d1", "method_not_found")
}

func TestHandshakeVersionMismatchExitsNonZero(t *testing.T) {
	c := newTestClient(t, server.Options{})
	c.send(map[string]any{
		"id":     "h1",
		"method": "hello",
		"params": map[string]any{"protocolVersion": 2, "clientVersion": "test-client"},
	})
	resp := c.read(2 * time.Second)
	requireError(t, resp, "h1", "protocol_version_mismatch")
	err := c.waitExit(2 * time.Second)
	if !errors.Is(err, server.ErrProtocolVersionMismatch) {
		t.Fatalf("exit err = %v, want ErrProtocolVersionMismatch", err)
	}
}

func TestHandshakeRequiredAndDuplicateHello(t *testing.T) {
	c := newTestClient(t, server.Options{})
	c.send(map[string]any{"id": "p1", "method": "ping"})
	requireError(t, c.read(2*time.Second), "p1", "handshake_required")

	c.send(map[string]any{"id": "u1", "method": "no.such"})
	requireError(t, c.read(2*time.Second), "u1", "handshake_required")

	c.sendJSON(`{"id":"h0","method":"hello","params":{"protocolVersion":1}}`)
	requireError(t, c.read(2*time.Second), "h0", "invalid_request")

	c.hello("h1")
	c.send(map[string]any{"id": "h2", "method": "hello", "params": map[string]any{"protocolVersion": 1, "clientVersion": "x"}})
	requireError(t, c.read(2*time.Second), "h2", "invalid_request")

	c.send(map[string]any{"id": "p2", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(2*time.Second)); !pong.Pong {
		t.Fatal("ping after handshake failed")
	}
}

func TestUnknownMethod(t *testing.T) {
	c := newTestClient(t, server.Options{})
	c.hello("h1")
	c.send(map[string]any{"id": "u1", "method": "usage.unknown"})
	requireError(t, c.read(2*time.Second), "u1", "method_not_found")
}

func TestInvalidJSONAndInvalidRequest(t *testing.T) {
	c := newTestClient(t, server.Options{})

	c.sendBody([]byte(`{not json`))
	requireError(t, c.read(2*time.Second), "", "invalid_json")

	c.sendJSON(`[]`)
	requireError(t, c.read(2*time.Second), "", "invalid_request")

	c.sendJSON(`{"method":"ping"}`)
	requireError(t, c.read(2*time.Second), "", "invalid_request")

	c.sendJSON(`{"id":"r1"}`)
	requireError(t, c.read(2*time.Second), "r1", "invalid_request")

	c.sendJSON(`{"id":9,"method":"ping"}`)
	requireError(t, c.read(2*time.Second), "", "invalid_request")

	c.sendJSON(`{"id":"r2","method":"ping","params":[]}`)
	requireError(t, c.read(2*time.Second), "r2", "invalid_request")

	c.sendJSON(`{"id":"r3","method":"ping","deadlineMs":0}`)
	requireError(t, c.read(2*time.Second), "r3", "invalid_request")

	c.hello("h1")

	c.send(map[string]any{"id": "p1", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(2*time.Second)); !pong.Pong {
		t.Fatal("server stopped serving after invalid requests")
	}
}

func TestCancelInflightDebugSleep(t *testing.T) {
	c := newTestClient(t, server.Options{EnableDebugMethods: true})
	c.hello("h1")

	c.send(map[string]any{"id": "sleep-1", "method": "debug.sleep", "params": map[string]any{"ms": 5000}})
	c.send(map[string]any{"id": "cancel-1", "method": "cancel", "params": map[string]any{"targetId": "sleep-1"}})

	start := time.Now()
	responses := map[string]wireResponse{}
	for range 2 {
		resp := c.read(2 * time.Second)
		responses[resp.ID] = resp
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("cancel took %s", elapsed)
	}

	requireError(t, responses["sleep-1"], "sleep-1", "cancelled")
	cancelled := decodeResult[struct {
		Cancelled bool `json:"cancelled"`
	}](t, responses["cancel-1"])
	if !cancelled.Cancelled {
		t.Fatal("cancel result = false")
	}

	c.send(map[string]any{"id": "cancel-2", "method": "cancel", "params": map[string]any{"targetId": "missing"}})
	unknown := decodeResult[struct {
		Cancelled bool `json:"cancelled"`
	}](t, c.read(2*time.Second))
	if unknown.Cancelled {
		t.Fatal("cancel of unknown id returned true")
	}

	c.send(map[string]any{"id": "cancel-3", "method": "cancel", "params": map[string]any{"targetId": "sleep-1"}})
	finished := decodeResult[struct {
		Cancelled bool `json:"cancelled"`
	}](t, c.read(2*time.Second))
	if finished.Cancelled {
		t.Fatal("cancel of finished id returned true")
	}

	c.send(map[string]any{"id": "cancel-4", "method": "cancel", "params": map[string]any{}})
	requireError(t, c.read(2*time.Second), "cancel-4", "invalid_request")
}

func TestDeadlineExceeded(t *testing.T) {
	c := newTestClient(t, server.Options{EnableDebugMethods: true})
	c.hello("h1")

	start := time.Now()
	c.send(map[string]any{
		"id":         "slow",
		"method":     "debug.sleep",
		"params":     map[string]any{"ms": 5000},
		"deadlineMs": 50,
	})
	resp := c.read(2 * time.Second)
	requireError(t, resp, "slow", "deadline_exceeded")
	elapsed := time.Since(start)
	if elapsed < 30*time.Millisecond || elapsed > time.Second {
		t.Fatalf("deadline elapsed = %s", elapsed)
	}

	c.send(map[string]any{
		"id":         "quick",
		"method":     "ping",
		"deadlineMs": 1000,
	})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(2*time.Second)); !pong.Pong {
		t.Fatal("ping with deadline failed")
	}
}

func TestConcurrentRequestsOutOfOrderAndSerializedFrames(t *testing.T) {
	c := newTestClient(t, server.Options{EnableDebugMethods: true})
	c.hello("h1")

	c.send(map[string]any{"id": "slow", "method": "debug.sleep", "params": map[string]any{"ms": 300}})
	c.send(map[string]any{"id": "fast", "method": "debug.sleep", "params": map[string]any{"ms": 10}})

	first := c.read(2 * time.Second)
	if first.ID != "fast" {
		t.Fatalf("first response id = %q, want fast (out-of-order response)", first.ID)
	}
	second := c.read(2 * time.Second)
	if second.ID != "slow" {
		t.Fatalf("second response id = %q, want slow", second.ID)
	}

	const count = 64
	for i := range count {
		c.send(map[string]any{"id": fmt.Sprintf("ping-%d", i), "method": "ping"})
	}
	seen := make(map[string]bool, count)
	for range count {
		resp := c.read(2 * time.Second)
		if !resp.OK {
			t.Fatalf("ping %s failed: %+v", resp.ID, resp.Error)
		}
		pong := decodeResult[struct {
			Pong bool `json:"pong"`
		}](t, resp)
		if !pong.Pong {
			t.Fatalf("ping %s pong = false", resp.ID)
		}
		if seen[resp.ID] {
			t.Fatalf("duplicate response id %q", resp.ID)
		}
		seen[resp.ID] = true
	}
	if len(seen) != count {
		t.Fatalf("got %d unique responses, want %d", len(seen), count)
	}
}

func TestStdinEOFExitsZeroAndCancelsInflight(t *testing.T) {
	c := newTestClient(t, server.Options{EnableDebugMethods: true})
	c.hello("h1")

	c.send(map[string]any{"id": "sleep", "method": "debug.sleep", "params": map[string]any{"ms": 10000}})
	c.send(map[string]any{"id": "sync", "method": "ping"})
	c.read(2 * time.Second)

	start := time.Now()
	c.reqW.Close()
	err := c.waitExit(time.Second)
	if err != nil {
		t.Fatalf("EOF exit error: %v", err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("EOF exit took %s", elapsed)
	}
}

func TestFrameTooLargeRespondsThenExits(t *testing.T) {
	c := newTestClient(t, server.Options{})
	header := binary.BigEndian.AppendUint32(nil, frame.MaxBytes+1)
	c.writeRaw(header)

	resp := c.read(2 * time.Second)
	requireError(t, resp, "", "frame_too_large")
	err := c.waitExit(2 * time.Second)
	if !errors.Is(err, server.ErrFrameTooLarge) {
		t.Fatalf("exit err = %v, want ErrFrameTooLarge", err)
	}
}

func TestShutdownCancelsInflightAndExitsZero(t *testing.T) {
	c := newTestClient(t, server.Options{EnableDebugMethods: true})
	c.hello("h1")
	c.send(map[string]any{"id": "sleep", "method": "debug.sleep", "params": map[string]any{"ms": 10000}})
	c.send(map[string]any{"id": "sh", "method": "shutdown"})

	resp := c.read(2 * time.Second)
	if resp.ID != "sh" || !resp.OK || string(resp.Result) != `{}` {
		t.Fatalf("shutdown response = %+v result=%s", resp, resp.Result)
	}
	start := time.Now()
	if err := c.waitExit(time.Second); err != nil {
		t.Fatalf("shutdown exit error: %v", err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("shutdown took %s", elapsed)
	}
}

func TestDuplicateInflightIDRejected(t *testing.T) {
	c := newTestClient(t, server.Options{EnableDebugMethods: true})
	c.hello("h1")

	c.send(map[string]any{"id": "dup", "method": "debug.sleep", "params": map[string]any{"ms": 5000}})
	c.send(map[string]any{"id": "dup", "method": "ping"})

	rejected := c.read(2 * time.Second)
	requireError(t, rejected, "", "invalid_request")
	if rejected.Error == nil || !strings.Contains(rejected.Error.Message, "already in flight") {
		t.Fatalf("duplicate rejection message = %+v", rejected.Error)
	}

	c.send(map[string]any{"id": "cancel-dup", "method": "cancel", "params": map[string]any{"targetId": "dup"}})
	responses := map[string]wireResponse{}
	for range 2 {
		resp := c.read(2 * time.Second)
		responses[resp.ID] = resp
	}
	requireError(t, responses["dup"], "dup", "cancelled")
	cancelled := decodeResult[struct {
		Cancelled bool `json:"cancelled"`
	}](t, responses["cancel-dup"])
	if !cancelled.Cancelled {
		t.Fatal("original in-flight request was not cancellable after duplicate id")
	}

	c.send(map[string]any{"id": "after", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(2*time.Second)); !pong.Pong {
		t.Fatal("server did not keep serving after duplicate id rejection")
	}
}

func TestDuplicateInflightIDDoesNotDelayEOF(t *testing.T) {
	c := newTestClient(t, server.Options{EnableDebugMethods: true})
	c.hello("h1")
	c.send(map[string]any{"id": "dup", "method": "debug.sleep", "params": map[string]any{"ms": 10000}})
	c.send(map[string]any{"id": "dup", "method": "ping"})
	requireError(t, c.read(2*time.Second), "", "invalid_request")

	start := time.Now()
	c.reqW.Close()
	if err := c.waitExit(time.Second); err != nil {
		t.Fatalf("EOF exit error: %v", err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("EOF exit after duplicate id took %s", elapsed)
	}
}

func TestUsageScanDeadlineExceeded(t *testing.T) {
	c := newTestClient(t, server.Options{})
	c.hello("h1")

	line := []byte(`{"type":"tool_result","result":"` + strings.Repeat("x", 120) + "\"}\n")
	var content bytes.Buffer
	for content.Len() < 4<<20 {
		content.Write(line)
	}
	c.send(map[string]any{
		"id":         "scan-slow",
		"method":     "usage.scan",
		"params":     map[string]any{"contentBase64": base64.StdEncoding.EncodeToString(content.Bytes())},
		"deadlineMs": 1,
	})
	requireError(t, c.read(3*time.Second), "scan-slow", "deadline_exceeded")

	c.send(map[string]any{"id": "alive", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(2*time.Second)); !pong.Pong {
		t.Fatal("server did not keep serving after usage.scan deadline")
	}
}

func TestSearchProjectInvalidParams(t *testing.T) {
	c := newTestClient(t, server.Options{})
	c.hello("h1")

	c.send(map[string]any{"id": "sp-missing", "method": "search.project", "params": map[string]any{}})
	resp := c.read(2 * time.Second)
	requireError(t, resp, "sp-missing", "invalid_request")
	if !strings.Contains(resp.Error.Message, "required") {
		t.Fatalf("missing message = %q", resp.Error.Message)
	}

	c.send(map[string]any{"id": "sp-null", "method": "search.project", "params": map[string]any{"contentBase64": nil}})
	resp = c.read(2 * time.Second)
	requireError(t, resp, "sp-null", "invalid_request")
	if !strings.Contains(resp.Error.Message, "string") {
		t.Fatalf("null message = %q", resp.Error.Message)
	}

	c.send(map[string]any{"id": "sp-number", "method": "search.project", "params": map[string]any{"contentBase64": 1}})
	resp = c.read(2 * time.Second)
	requireError(t, resp, "sp-number", "invalid_request")
	if !strings.Contains(resp.Error.Message, "string") {
		t.Fatalf("number message = %q", resp.Error.Message)
	}

	c.send(map[string]any{"id": "sp-base64", "method": "search.project", "params": map[string]any{"contentBase64": "!!!"}})
	resp = c.read(2 * time.Second)
	requireError(t, resp, "sp-base64", "invalid_request")
	if !strings.Contains(resp.Error.Message, "base64") {
		t.Fatalf("base64 message = %q", resp.Error.Message)
	}

	oversized := bytes.Repeat([]byte("\n"), 4*1024*1024+1)
	c.send(map[string]any{"id": "sp-too-large-batch", "method": "search.project", "params": map[string]any{"contentBase64": base64.StdEncoding.EncodeToString(oversized)}})
	resp = c.read(2 * time.Second)
	requireError(t, resp, "sp-too-large-batch", "invalid_request")

	c.send(map[string]any{"id": "ping", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(2*time.Second)); !pong.Pong {
		t.Fatal("server did not keep serving after invalid search.project params")
	}
}

func TestSearchProjectOversizedResultReturnsFrameTooLarge(t *testing.T) {
	c := newTestClient(t, server.Options{})
	c.hello("h1")

	// 2.7 MiB of '<' is under the 4 MiB input limit, but JSON encoding expands
	// each '<' to \u003c, pushing the response past the 16 MiB frame limit.
	line := `{"type":"user_message","content":"` + strings.Repeat("<", 2_831_155) + `"}` + "\n"
	c.send(map[string]any{
		"id":     "sp-large",
		"method": "search.project",
		"params": map[string]any{"contentBase64": base64.StdEncoding.EncodeToString([]byte(line))},
	})
	resp := c.read(10 * time.Second)
	requireError(t, resp, "sp-large", "frame_too_large")

	c.send(map[string]any{"id": "ping", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(2*time.Second)); !pong.Pong {
		t.Fatal("server did not keep serving after oversized search.project result")
	}
}
