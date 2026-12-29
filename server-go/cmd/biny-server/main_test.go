package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/frame"
)

var testBinary string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "biny-server-e2e-*")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	testBinary = filepath.Join(dir, "biny-server")
	build := exec.Command("go", "build", "-ldflags", "-X main.version=e2e-version", "-o", testBinary, ".")
	if output, err := build.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "build biny-server: %v\n%s", err, output)
		os.RemoveAll(dir)
		os.Exit(1)
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

type procFrame struct {
	body []byte
	err  error
}

type procClient struct {
	t          *testing.T
	cmd        *exec.Cmd
	stdin      io.WriteCloser
	stdoutDone chan struct{}
	frames     chan procFrame
	done       chan struct{}
	exitErr    error
	stderr     bytes.Buffer
}

func startServer(t *testing.T, args ...string) *procClient {
	t.Helper()
	cmd := exec.Command(testBinary, args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	c := &procClient{
		t:          t,
		cmd:        cmd,
		stdin:      stdin,
		stdoutDone: make(chan struct{}),
		frames:     make(chan procFrame, 128),
		done:       make(chan struct{}),
	}
	cmd.Stderr = &c.stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}

	go func() {
		for {
			body, err := frame.Read(stdout)
			c.frames <- procFrame{body: body, err: err}
			if err != nil {
				break
			}
		}
		close(c.stdoutDone)
	}()
	go func() {
		<-c.stdoutDone
		c.exitErr = cmd.Wait()
		close(c.done)
	}()

	t.Cleanup(func() {
		stdin.Close()
		select {
		case <-c.done:
			return
		case <-time.After(2 * time.Second):
		}
		_ = cmd.Process.Kill()
		select {
		case <-c.done:
		case <-time.After(2 * time.Second):
			t.Errorf("server process did not exit after kill")
		}
	})
	return c
}

func (c *procClient) send(message any) {
	c.t.Helper()
	if err := frame.Write(c.stdin, message); err != nil {
		c.t.Fatalf("write request: %v", err)
	}
}

func (c *procClient) writeRaw(data []byte) {
	c.t.Helper()
	if _, err := c.stdin.Write(data); err != nil {
		c.t.Fatalf("write raw: %v", err)
	}
}

func (c *procClient) read(timeout time.Duration) wireResponse {
	c.t.Helper()
	select {
	case result := <-c.frames:
		if result.err != nil {
			c.t.Fatalf("read frame: %v (stderr: %s)", result.err, c.stderr.String())
		}
		var resp wireResponse
		if err := json.Unmarshal(result.body, &resp); err != nil {
			c.t.Fatalf("decode response %q: %v", result.body, err)
		}
		return resp
	case <-time.After(timeout):
		c.t.Fatalf("timed out waiting for response (stderr: %s)", c.stderr.String())
		return wireResponse{}
	}
}

func (c *procClient) hello(id string) wireResponse {
	c.t.Helper()
	c.send(map[string]any{
		"id":     id,
		"method": "hello",
		"params": map[string]any{"protocolVersion": 1, "clientVersion": "e2e-client"},
	})
	resp := c.read(3 * time.Second)
	if !resp.OK {
		c.t.Fatalf("hello failed: %+v", resp.Error)
	}
	return resp
}

func (c *procClient) waitExit(timeout time.Duration) error {
	c.t.Helper()
	select {
	case <-c.done:
		return c.exitErr
	case <-time.After(timeout):
		c.t.Fatalf("timed out waiting for process exit (stderr: %s)", c.stderr.String())
		return nil
	}
}

func (c *procClient) expectEOF(timeout time.Duration) {
	c.t.Helper()
	select {
	case result := <-c.frames:
		if result.err == nil {
			c.t.Fatalf("expected EOF, got frame %q", result.body)
		}
		if !errors.Is(result.err, io.EOF) {
			c.t.Fatalf("expected EOF, got %v", result.err)
		}
	case <-time.After(timeout):
		c.t.Fatal("timed out waiting for stdout EOF")
	}
}

type wireResponse struct {
	ID     string          `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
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

func requireError(t *testing.T, resp wireResponse, id, code string) {
	t.Helper()
	if resp.ID != id || resp.OK || resp.Error == nil || resp.Error.Code != code {
		t.Fatalf("response = %+v, want id=%q code=%q", resp, id, code)
	}
}

func TestE2EProtocolLifecycle(t *testing.T) {
	c := startServer(t, "--enable-debug-methods")

	hello := decodeResult[struct {
		ProtocolVersion int      `json:"protocolVersion"`
		ServerVersion   string   `json:"serverVersion"`
		Methods         []string `json:"methods"`
	}](t, c.hello("h1"))
	if hello.ProtocolVersion != 1 || hello.ServerVersion != "e2e-version" {
		t.Fatalf("hello = %+v", hello)
	}
	wantMethods := []string{"cancel", "debug.sleep", "hello", "ping", "shutdown"}
	if fmt.Sprint(hello.Methods) != fmt.Sprint(wantMethods) {
		t.Fatalf("methods = %v, want %v", hello.Methods, wantMethods)
	}

	c.send(map[string]any{"id": "p1", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(3*time.Second)); !pong.Pong {
		t.Fatal("ping returned false")
	}

	c.send(map[string]any{"id": "sleep", "method": "debug.sleep", "params": map[string]any{"ms": 10000}})
	c.send(map[string]any{"id": "cancel", "method": "cancel", "params": map[string]any{"targetId": "sleep"}})
	responses := map[string]wireResponse{}
	for range 2 {
		resp := c.read(3 * time.Second)
		responses[resp.ID] = resp
	}
	requireError(t, responses["sleep"], "sleep", "cancelled")
	cancelled := decodeResult[struct {
		Cancelled bool `json:"cancelled"`
	}](t, responses["cancel"])
	if !cancelled.Cancelled {
		t.Fatal("cancel returned false")
	}

	c.send(map[string]any{
		"id":         "deadline",
		"method":     "debug.sleep",
		"params":     map[string]any{"ms": 5000},
		"deadlineMs": 50,
	})
	requireError(t, c.read(3*time.Second), "deadline", "deadline_exceeded")

	c.send(map[string]any{"id": "sh", "method": "shutdown"})
	shutdown := c.read(3 * time.Second)
	if !shutdown.OK || string(shutdown.Result) != `{}` {
		t.Fatalf("shutdown = %+v result=%s", shutdown, shutdown.Result)
	}
	if err := c.waitExit(3 * time.Second); err != nil {
		t.Fatalf("clean shutdown exit error: %v (stderr: %s)", err, c.stderr.String())
	}
	c.expectEOF(time.Second)
}

func TestE2EDebugMethodsDisabled(t *testing.T) {
	c := startServer(t)
	hello := decodeResult[struct {
		Methods []string `json:"methods"`
	}](t, c.hello("h1"))
	want := []string{"cancel", "hello", "ping", "shutdown"}
	if fmt.Sprint(hello.Methods) != fmt.Sprint(want) {
		t.Fatalf("methods = %v, want %v", hello.Methods, want)
	}
	c.send(map[string]any{"id": "d1", "method": "debug.sleep", "params": map[string]any{"ms": 0}})
	requireError(t, c.read(3*time.Second), "d1", "method_not_found")

	c.send(map[string]any{"id": "sh", "method": "shutdown"})
	if resp := c.read(3 * time.Second); !resp.OK {
		t.Fatalf("shutdown failed: %+v", resp.Error)
	}
	if err := c.waitExit(3 * time.Second); err != nil {
		t.Fatalf("exit error: %v", err)
	}
}

func TestE2EHandshakeVersionMismatchExitsNonZero(t *testing.T) {
	c := startServer(t)
	c.send(map[string]any{
		"id":     "h1",
		"method": "hello",
		"params": map[string]any{"protocolVersion": 2, "clientVersion": "e2e-client"},
	})
	requireError(t, c.read(3*time.Second), "h1", "protocol_version_mismatch")

	err := c.waitExit(3 * time.Second)
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() == 0 {
		t.Fatalf("exit error = %v, want non-zero exit code", err)
	}
}

func TestE2EFrameTooLargeExitsNonZero(t *testing.T) {
	c := startServer(t)
	c.writeRaw(binary.BigEndian.AppendUint32(nil, frame.MaxBytes+1))
	requireError(t, c.read(3*time.Second), "", "frame_too_large")

	err := c.waitExit(3 * time.Second)
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() == 0 {
		t.Fatalf("exit error = %v, want non-zero exit code", err)
	}
}

func TestE2EStdinEOFExitsZero(t *testing.T) {
	c := startServer(t, "--enable-debug-methods")
	c.hello("h1")
	c.send(map[string]any{"id": "sleep", "method": "debug.sleep", "params": map[string]any{"ms": 10000}})
	c.send(map[string]any{"id": "sync", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(3*time.Second)); !pong.Pong {
		t.Fatal("ping returned false")
	}

	start := time.Now()
	c.stdin.Close()
	if err := c.waitExit(2 * time.Second); err != nil {
		t.Fatalf("EOF exit error: %v (stderr: %s)", err, c.stderr.String())
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("EOF exit took %s", elapsed)
	}
}
