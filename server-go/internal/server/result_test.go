package server

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/frame"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

type whiteFrame struct {
	body []byte
	err  error
}

type whiteResponse struct {
	ID     string          `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type whiteClient struct {
	t       *testing.T
	reqW    *io.PipeWriter
	respR   *io.PipeReader
	writeMu sync.Mutex
	frames  chan whiteFrame
	done    chan struct{}
	exitErr error
}

func newWhiteClient(t *testing.T, inject func(*Server)) *whiteClient {
	t.Helper()
	reqR, reqW := io.Pipe()
	respR, respW := io.Pipe()
	srv, err := New(Options{In: reqR, Out: respW, Err: io.Discard})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if inject != nil {
		inject(srv)
	}
	c := &whiteClient{
		t:      t,
		reqW:   reqW,
		respR:  respR,
		frames: make(chan whiteFrame, 64),
		done:   make(chan struct{}),
	}
	go func() {
		c.exitErr = srv.Serve(context.Background())
		respW.Close()
		close(c.done)
	}()
	go func() {
		for {
			body, err := frame.Read(respR)
			c.frames <- whiteFrame{body: body, err: err}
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

func (c *whiteClient) send(message any) {
	c.t.Helper()
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if err := frame.Write(c.reqW, message); err != nil {
		c.t.Fatalf("write request: %v", err)
	}
}

func (c *whiteClient) read(timeout time.Duration) whiteResponse {
	c.t.Helper()
	select {
	case result := <-c.frames:
		if result.err != nil {
			c.t.Fatalf("read frame: %v", result.err)
		}
		var resp whiteResponse
		if err := json.Unmarshal(result.body, &resp); err != nil {
			c.t.Fatalf("decode response %q: %v", result.body, err)
		}
		return resp
	case <-time.After(timeout):
		c.t.Fatal("timed out waiting for response")
		return whiteResponse{}
	}
}

func (c *whiteClient) waitExit(timeout time.Duration) error {
	c.t.Helper()
	select {
	case <-c.done:
		return c.exitErr
	case <-time.After(timeout):
		c.t.Fatal("timed out waiting for server exit")
		return nil
	}
}

func (c *whiteClient) hello() {
	c.t.Helper()
	c.send(map[string]any{
		"id":     "hello",
		"method": "hello",
		"params": map[string]any{"protocolVersion": 1, "clientVersion": "test"},
	})
	resp := c.read(2 * time.Second)
	if !resp.OK {
		c.t.Fatalf("hello failed: %+v", resp.Error)
	}
}

func TestResultNonObjectReturnsInternalWithMethodName(t *testing.T) {
	c := newWhiteClient(t, func(s *Server) {
		s.methods["test.nilPointer"] = method{
			name: "test.nilPointer",
			handle: func(context.Context, protocol.Request) (any, error) {
				var value *pingResult
				return value, nil
			},
		}
		s.methods["test.nilSlice"] = method{
			name: "test.nilSlice",
			handle: func(context.Context, protocol.Request) (any, error) {
				var value []string
				return value, nil
			},
		}
		s.methods["test.number"] = method{
			name: "test.number",
			handle: func(context.Context, protocol.Request) (any, error) {
				return 42, nil
			},
		}
	})
	c.hello()

	for _, methodName := range []string{"test.nilPointer", "test.nilSlice", "test.number"} {
		c.send(map[string]any{"id": "r-" + methodName, "method": methodName})
		resp := c.read(2 * time.Second)
		if resp.ID != "r-"+methodName || resp.OK || resp.Error == nil {
			t.Fatalf("%s response = %+v", methodName, resp)
		}
		if resp.Error.Code != "internal" {
			t.Fatalf("%s code = %q, want internal", methodName, resp.Error.Code)
		}
		if !strings.Contains(resp.Error.Message, methodName) || !strings.Contains(resp.Error.Message, "non-object") {
			t.Fatalf("%s message = %q, want method name and non-object", methodName, resp.Error.Message)
		}
		if len(resp.Result) != 0 {
			t.Fatalf("%s error response contains result: %s", methodName, resp.Result)
		}
	}

	c.send(map[string]any{"id": "ping", "method": "ping"})
	if resp := c.read(2 * time.Second); !resp.OK {
		t.Fatalf("server did not keep serving after non-object results: %+v", resp.Error)
	}
}

func TestResultNormalizesNilCollections(t *testing.T) {
	type inner struct {
		Values []int          `json:"values"`
		Meta   map[string]int `json:"meta"`
	}
	type collections struct {
		Items  []string       `json:"items"`
		Lookup map[string]int `json:"lookup"`
		Inner  inner          `json:"inner"`
	}
	c := newWhiteClient(t, func(s *Server) {
		s.methods["test.collections"] = method{
			name: "test.collections",
			handle: func(context.Context, protocol.Request) (any, error) {
				return collections{Inner: inner{}}, nil
			},
		}
		s.methods["test.nilMap"] = method{
			name: "test.nilMap",
			handle: func(context.Context, protocol.Request) (any, error) {
				var value map[string]any
				return value, nil
			},
		}
	})
	c.hello()

	c.send(map[string]any{"id": "c1", "method": "test.collections"})
	resp := c.read(2 * time.Second)
	if !resp.OK {
		t.Fatalf("collections failed: %+v", resp.Error)
	}
	if strings.Contains(string(resp.Result), "null") {
		t.Fatalf("collections result contains null: %s", resp.Result)
	}
	var decoded map[string]any
	if err := json.Unmarshal(resp.Result, &decoded); err != nil {
		t.Fatal(err)
	}
	if items, ok := decoded["items"].([]any); !ok || len(items) != 0 {
		t.Fatalf("items = %#v, want []", decoded["items"])
	}
	if lookup, ok := decoded["lookup"].(map[string]any); !ok || len(lookup) != 0 {
		t.Fatalf("lookup = %#v, want {}", decoded["lookup"])
	}
	innerMap, ok := decoded["inner"].(map[string]any)
	if !ok {
		t.Fatalf("inner = %#v", decoded["inner"])
	}
	if values, ok := innerMap["values"].([]any); !ok || len(values) != 0 {
		t.Fatalf("inner.values = %#v, want []", innerMap["values"])
	}
	if meta, ok := innerMap["meta"].(map[string]any); !ok || len(meta) != 0 {
		t.Fatalf("inner.meta = %#v, want {}", innerMap["meta"])
	}

	c.send(map[string]any{"id": "m1", "method": "test.nilMap"})
	mapResp := c.read(2 * time.Second)
	if !mapResp.OK || string(mapResp.Result) != `{}` {
		t.Fatalf("nil map response = %+v result=%s", mapResp, mapResp.Result)
	}
}

func TestOversizedResponseReturnsFrameTooLargeAndServerContinues(t *testing.T) {
	c := newWhiteClient(t, func(s *Server) {
		s.methods["test.large"] = method{
			name: "test.large",
			handle: func(context.Context, protocol.Request) (any, error) {
				return struct {
					Data string `json:"data"`
				}{Data: strings.Repeat("a", frame.MaxBytes)}, nil
			},
		}
	})
	c.hello()

	c.send(map[string]any{"id": "large-1", "method": "test.large"})
	resp := c.read(5 * time.Second)
	if resp.ID != "large-1" || resp.OK || resp.Error == nil {
		t.Fatalf("large response = %+v", resp)
	}
	if resp.Error.Code != "frame_too_large" {
		t.Fatalf("large response code = %q, want frame_too_large", resp.Error.Code)
	}
	if len(resp.Result) != 0 {
		t.Fatalf("large error response contains result: %s", resp.Result)
	}

	c.send(map[string]any{"id": "ping-1", "method": "ping"})
	ping := c.read(2 * time.Second)
	if !ping.OK || ping.ID != "ping-1" {
		t.Fatalf("ping after large response = %+v", ping)
	}

	c.send(map[string]any{"id": "sh", "method": "shutdown"})
	if shutdown := c.read(2 * time.Second); !shutdown.OK {
		t.Fatalf("shutdown failed: %+v", shutdown.Error)
	}
	if err := c.waitExit(2 * time.Second); err != nil {
		t.Fatalf("shutdown exit error: %v", err)
	}
}
