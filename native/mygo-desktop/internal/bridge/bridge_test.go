package bridge

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/iotest"
	"time"
)

func TestFrameRoundTripAcrossSmallReads(t *testing.T) {
	var buffer bytes.Buffer
	long := strings.Repeat("中文🙂 result ", 20_000)
	for _, text := range []string{"你好", long, "末尾"} {
		if err := WriteFrame(&buffer, map[string]string{"text": text}); err != nil {
			t.Fatal(err)
		}
	}
	// 每次只给一个字节：覆盖 UTF-8 中间断开与多帧相连。
	r := iotest.OneByteReader(&buffer)
	for _, want := range []string{"你好", long, "末尾"} {
		body, err := ReadFrame(r)
		if err != nil {
			t.Fatal(err)
		}
		var got struct{ Text string }
		if err := json.Unmarshal(body, &got); err != nil || got.Text != want {
			t.Fatalf("got %d bytes, err %v", len(got.Text), err)
		}
	}
	if _, err := ReadFrame(r); !errors.Is(err, io.EOF) {
		t.Fatalf("err = %v", err)
	}
}

func TestFrameRejectsBadLengths(t *testing.T) {
	for _, size := range []uint32{0, MaxFrameBytes + 1, 1 << 31} {
		head := binary.BigEndian.AppendUint32(nil, size)
		if _, err := ReadFrame(bytes.NewReader(head)); !errors.Is(err, ErrFrameSize) {
			t.Fatalf("size %d: err = %v", size, err)
		}
	}
	head := binary.BigEndian.AppendUint32(nil, 10)
	if _, err := ReadFrame(bytes.NewReader(append(head, "half"...))); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated: err = %v", err)
	}
}

func TestConnFailsPendingCallsOnDisconnect(t *testing.T) {
	serverIn, clientOut := io.Pipe()
	clientIn, serverOut := io.Pipe()
	go io.Copy(io.Discard, serverIn)
	conn := NewConn(clientIn, clientOut, func(json.RawMessage) {})
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for range 8 {
		wg.Go(func() { errs <- conn.Call(context.Background(), "ping", nil, nil) })
	}
	time.Sleep(20 * time.Millisecond)
	serverOut.Close()
	wg.Wait()
	close(errs)
	for err := range errs {
		if !errors.Is(err, ErrDisconnected) || !OutcomeUnknown(err) {
			t.Fatalf("err = %v", err)
		}
	}
	if err := conn.Call(context.Background(), "ping", nil, nil); !errors.Is(err, ErrDisconnected) {
		t.Fatalf("after close: err = %v", err)
	}
	conn.Close()
	conn.Close()
}

func TestConnCancelledCallIgnoresLateReply(t *testing.T) {
	serverIn, clientOut := io.Pipe()
	clientIn, serverOut := io.Pipe()
	events := make(chan json.RawMessage, 1)
	conn := NewConn(clientIn, clientOut, func(e json.RawMessage) { events <- e })
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		ReadFrame(serverIn)
		cancel()
		time.Sleep(10 * time.Millisecond)
		WriteFrame(serverOut, map[string]any{"type": "response", "id": 1, "result": map[string]any{}})
		WriteFrame(serverOut, map[string]any{"type": "sidebar"})
	}()
	if err := conn.Call(ctx, "ping", nil, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
	select {
	case <-events:
	case <-time.After(2 * time.Second):
		t.Fatal("迟到的回复阻塞了后续事件")
	}
	serverOut.Close()
}

// 用 shell 脚本代替适配器，验证监管循环本身。
func scriptCommand(t *testing.T, script string) Command {
	path := filepath.Join(t.TempDir(), "adapter.sh")
	if err := os.WriteFile(path, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return Command{Node: "/bin/sh", Entry: path, Env: []string{"PATH=/usr/bin:/bin"}}
}

func TestSupervisorGivesUpAfterBoundedRestarts(t *testing.T) {
	phases := make(chan Phase, 32)
	var last error
	var mu sync.Mutex
	s := NewSupervisor(scriptCommand(t, "echo 数据目录不可用 >&2; exit 1\n"), func(p Phase, err error) {
		mu.Lock()
		if err != nil {
			last = err
		}
		mu.Unlock()
		phases <- p
	}, func(json.RawMessage) {})
	s.Start()
	var got []Phase
	deadline := time.After(20 * time.Second)
	for len(got) == 0 || got[len(got)-1] != Failed {
		select {
		case p := <-phases:
			got = append(got, p)
		case <-deadline:
			t.Fatalf("phases = %v", got)
		}
	}
	if len(got) != 1+maxRestarts+1 {
		t.Fatalf("phases = %v", got)
	}
	mu.Lock()
	message := last.Error()
	mu.Unlock()
	if message != "数据目录不可用" {
		t.Fatalf("message = %q", message)
	}
	if err := s.Call(context.Background(), "send", nil, nil); !errors.Is(err, ErrDisconnected) {
		t.Fatalf("err = %v", err)
	}
	s.Stop()
	s.Stop()
}
