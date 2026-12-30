package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/frame"
	"github.com/binyouo/Biny-Agent/server-go/internal/usagescan"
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
	wantMethods := []string{"cancel", "debug.sleep", "hello", "ping", "shutdown", "usage.scan"}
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
	want := []string{"cancel", "hello", "ping", "shutdown", "usage.scan"}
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

type usageFixtureInput struct {
	Text   *string `json:"text"`
	Base64 *string `json:"base64"`
}

type usageFixture struct {
	Name     string            `json:"name"`
	Input    usageFixtureInput `json:"input"`
	Expected json.RawMessage   `json:"expected"`
	GoError  string            `json:"goError"`
}

func usageScanFixtureDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		candidate := filepath.Join(dir, "tests", "fixtures", "go-contract", "usage-scan")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("usage-scan fixture directory not found walking up from %s", filepath.Dir(file))
		}
		dir = parent
	}
}

func loadUsageFixture(t *testing.T, dir, name string) ([]byte, usageFixture) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatalf("read fixture %s: %v", name, err)
	}
	var fixture usageFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode fixture %s: %v", name, err)
	}
	switch {
	case fixture.Input.Text != nil && fixture.Input.Base64 != nil:
		t.Fatalf("%s: fixture has both text and base64", name)
		return nil, fixture
	case fixture.Input.Text != nil:
		return []byte(*fixture.Input.Text), fixture
	case fixture.Input.Base64 != nil:
		input, err := base64.StdEncoding.DecodeString(*fixture.Input.Base64)
		if err != nil {
			t.Fatalf("%s: decode base64 input: %v", name, err)
		}
		return input, fixture
	default:
		t.Fatalf("%s: fixture has neither text nor base64", name)
		return nil, fixture
	}
}

func TestE2EUsageScan(t *testing.T) {
	c := startServer(t)
	hello := decodeResult[struct {
		Methods []string `json:"methods"`
	}](t, c.hello("h1"))
	hasUsageScan := false
	for _, methodName := range hello.Methods {
		if methodName == "usage.scan" {
			hasUsageScan = true
		}
	}
	if !hasUsageScan {
		t.Fatalf("hello methods %v do not include usage.scan", hello.Methods)
	}

	dir := usageScanFixtureDir(t)
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read fixture directory: %v", err)
	}
	compareFixtures := map[string]bool{
		"field-sources-and-order.json": true,
		"invalid-utf8.json":            true,
	}
	goErrorCount := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".json") {
			continue
		}
		input, fixture := loadUsageFixture(t, dir, name)
		id := "usage-" + strings.TrimSuffix(name, ".json")
		c.send(map[string]any{
			"id":     id,
			"method": "usage.scan",
			"params": map[string]any{"contentBase64": base64.StdEncoding.EncodeToString(input)},
		})
		resp := c.read(5 * time.Second)
		if fixture.GoError != "" {
			goErrorCount++
			requireError(t, resp, id, fixture.GoError)
			continue
		}
		if !resp.OK {
			t.Fatalf("%s failed: %+v", name, resp.Error)
		}
		if !compareFixtures[name] {
			continue
		}
		var got any
		if err := json.Unmarshal(resp.Result, &got); err != nil {
			t.Fatalf("%s: decode result %s: %v", name, resp.Result, err)
		}
		var want any
		if err := json.Unmarshal(fixture.Expected, &want); err != nil {
			t.Fatalf("%s: decode expected: %v", name, err)
		}
		if !reflect.DeepEqual(got, want) {
			gotPretty, _ := json.MarshalIndent(got, "", "  ")
			wantPretty, _ := json.MarshalIndent(want, "", "  ")
			t.Fatalf("%s mismatch\n got: %s\nwant: %s", name, gotPretty, wantPretty)
		}
	}
	if goErrorCount == 0 {
		t.Fatal("no fixture with goError was exercised")
	}

	invalidCases := []struct {
		id          string
		params      map[string]any
		wantMessage string
	}{
		{id: "bad-missing", params: map[string]any{}, wantMessage: "required"},
		{id: "bad-type", params: map[string]any{"contentBase64": 123}, wantMessage: "must be a string"},
		{id: "bad-base64", params: map[string]any{"contentBase64": "not base64!!!"}, wantMessage: "not valid base64"},
	}
	for _, test := range invalidCases {
		c.send(map[string]any{"id": test.id, "method": "usage.scan", "params": test.params})
		resp := c.read(3 * time.Second)
		requireError(t, resp, test.id, "invalid_request")
		if !strings.Contains(resp.Error.Message, test.wantMessage) {
			t.Fatalf("%s message = %q, want it to contain %q", test.id, resp.Error.Message, test.wantMessage)
		}
	}

	c.send(map[string]any{"id": "alive", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(3*time.Second)); !pong.Pong {
		t.Fatal("server did not keep serving after invalid usage.scan params")
	}

	c.send(map[string]any{"id": "sh", "method": "shutdown"})
	if resp := c.read(3 * time.Second); !resp.OK {
		t.Fatalf("shutdown failed: %+v", resp.Error)
	}
	if err := c.waitExit(3 * time.Second); err != nil {
		t.Fatalf("exit error: %v", err)
	}
}

func usageNestedLine(totalDepth int, insideUsage bool) []byte {
	if insideUsage {
		// top-level object (1) + usage object (2) + nested arrays.
		arrays := totalDepth - 2
		line := `{"type":"assistant_message","usage":{"x":` +
			strings.Repeat("[", arrays) + "0" + strings.Repeat("]", arrays) + "}}\n"
		return []byte(line)
	}
	// top-level object (1) + nested arrays in another field.
	arrays := totalDepth - 1
	line := `{"type":"assistant_message","usage":{"x":1},"other":` +
		strings.Repeat("[", arrays) + "0" + strings.Repeat("]", arrays) + "}\n"
	return []byte(line)
}

func TestE2EUsageScanNestingBoundary(t *testing.T) {
	c := startServer(t)
	c.hello("h1")

	atLimit := usageNestedLine(usagescan.MaxLineNestingDepth, true)
	c.send(map[string]any{
		"id":     "at-limit",
		"method": "usage.scan",
		"params": map[string]any{"contentBase64": base64.StdEncoding.EncodeToString(atLimit)},
	})
	resp := c.read(5 * time.Second)
	if !resp.OK {
		t.Fatalf("depth %d failed: %+v", usagescan.MaxLineNestingDepth, resp.Error)
	}
	var result struct {
		Contributions []struct {
			Usage []map[string]json.RawMessage `json:"usage"`
		} `json:"contributions"`
		InvalidLines int `json:"invalidLines"`
	}
	if err := json.Unmarshal(resp.Result, &result); err != nil {
		t.Fatalf("decode boundary result: %v", err)
	}
	if len(result.Contributions) != 1 || len(result.Contributions[0].Usage) != 1 || result.InvalidLines != 0 {
		t.Fatalf("boundary result shape = %+v", result)
	}
	rawX, ok := result.Contributions[0].Usage[0]["x"]
	if !ok {
		t.Fatal("boundary usage is missing x")
	}
	wantLen := 2*(usagescan.MaxLineNestingDepth-2) + 1
	if len(rawX) != wantLen {
		t.Fatalf("nested value length = %d, want %d", len(rawX), wantLen)
	}

	overLimit := usageNestedLine(usagescan.MaxLineNestingDepth+1, true)
	c.send(map[string]any{
		"id":     "over-limit",
		"method": "usage.scan",
		"params": map[string]any{"contentBase64": base64.StdEncoding.EncodeToString(overLimit)},
	})
	requireError(t, c.read(5*time.Second), "over-limit", "unsupported_nesting_depth")

	c.send(map[string]any{"id": "sh", "method": "shutdown"})
	if shutdown := c.read(3 * time.Second); !shutdown.OK {
		t.Fatalf("shutdown failed: %+v", shutdown.Error)
	}
	if err := c.waitExit(3 * time.Second); err != nil {
		t.Fatalf("exit error: %v", err)
	}
}

func TestE2EUsageScanNestingBoundarySweep(t *testing.T) {
	c := startServer(t)
	c.hello("h1")

	for _, insideUsage := range []bool{true, false} {
		location := "other"
		if insideUsage {
			location = "usage"
		}
		for depth := 9990; depth <= 10002; depth++ {
			input := usageNestedLine(depth, insideUsage)
			id := fmt.Sprintf("%s-%d", location, depth)
			c.send(map[string]any{
				"id":     id,
				"method": "usage.scan",
				"params": map[string]any{"contentBase64": base64.StdEncoding.EncodeToString(input)},
			})
			resp := c.read(5 * time.Second)
			if depth <= usagescan.MaxLineNestingDepth {
				if !resp.OK {
					t.Fatalf("%s depth %d: got error %+v, want success", location, depth, resp.Error)
				}
			} else {
				requireError(t, resp, id, "unsupported_nesting_depth")
			}
		}
	}

	c.send(map[string]any{"id": "sh", "method": "shutdown"})
	if shutdown := c.read(3 * time.Second); !shutdown.OK {
		t.Fatalf("shutdown failed: %+v", shutdown.Error)
	}
	if err := c.waitExit(3 * time.Second); err != nil {
		t.Fatalf("exit error: %v", err)
	}
}
