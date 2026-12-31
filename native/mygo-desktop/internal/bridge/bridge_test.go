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
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/iotest"
	"testing/synctest"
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
	conn := NewConn(clientIn, clientOut, func(json.RawMessage) {})
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for range 8 {
		wg.Go(func() { errs <- conn.Call(context.Background(), "ping", nil, nil) })
	}
	for range 8 {
		if _, err := ReadFrame(serverIn); err != nil {
			t.Fatal(err)
		}
	}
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
// 后台发来的窗口请求自带字符串编号，不能因此断开连接。
func TestConnKeepsReadingAfterEventWithStringID(t *testing.T) {
	_, clientOut := io.Pipe()
	clientIn, serverOut := io.Pipe()
	events := make(chan json.RawMessage, 2)
	conn := NewConn(clientIn, clientOut, func(e json.RawMessage) { events <- e })
	defer conn.Close()
	go func() {
		WriteFrame(serverOut, map[string]any{"type": "window.request", "id": "5b0c", "action": "native"})
		WriteFrame(serverOut, map[string]any{"type": "sidebar"})
	}()
	for range 2 {
		select {
		case <-events:
		case <-time.After(2 * time.Second):
			t.Fatal("收到字符串编号的事件后连接断开")
		}
	}
}

func scriptCommand(t *testing.T, script string) Command {
	if runtime.GOOS == "windows" {
		t.Skip("用 shell 脚本模拟适配器")
	}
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

// 启动超时要等 90 秒，比“稳定运行”的一分钟还长。它不能清空重启次数，否则界面永远停在“正在重新连接”。
func TestSupervisorCountsOnlyTimeAfterReady(t *testing.T) {
	for _, test := range []struct {
		name  string
		ready bool
		want  []Phase
	}{
		{"启动超时", false, []Phase{Starting, Restarting, Restarting, Restarting, Failed}},
		{"稳定运行后退出", true, []Phase{Starting, Restarting, Restarting, Restarting, Restarting, Restarting, Restarting}},
	} {
		t.Run(test.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var phases []Phase
				s := NewSupervisor(Command{}, func(p Phase, _ error) { phases = append(phases, p) }, func(json.RawMessage) {})
				go s.run(func() error {
					if test.ready {
						s.readyAt = time.Now()
					}
					select {
					case <-time.After(handshakeTimeout):
					case <-s.ctx.Done():
					}
					return errors.New("后台启动超时，请检查日志后重试。")
				})
				// 前六次之间的等待都不到 3 秒。
				time.Sleep(6*handshakeTimeout + 30*time.Second)
				synctest.Wait()
				if !slices.Equal(phases, test.want) {
					t.Errorf("phases = %v，应为 %v", phases, test.want)
				}
				s.Stop()
			})
		})
	}
}

// 只取帧头，让写入方确定卡在正文上。
func TestCloseInterruptsBlockedWrite(t *testing.T) {
	in, out := io.Pipe()
	defer in.Close()
	reader, server := io.Pipe()
	defer server.Close()
	conn := NewConn(reader, out, func(json.RawMessage) {})
	result := make(chan error, 1)
	go func() { result <- conn.Call(context.Background(), "send", nil, nil) }()
	if _, err := io.ReadFull(in, make([]byte, 4)); err != nil {
		t.Fatal(err)
	}
	closed := make(chan struct{})
	go func() { conn.Close(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("关闭连接在等待写入完成")
	}
	select {
	case err := <-result:
		if !errors.Is(err, ErrDisconnected) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("写入中的请求未返回")
	}
}

func TestCancelDuringWriteAndWaitingToWrite(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		in, out := io.Pipe()
		defer in.Close()
		reader, server := io.Pipe()
		defer server.Close()
		conn := NewConn(reader, out, func(json.RawMessage) {})
		defer conn.Close()
		for i := range 2 {
			ctx, cancel := context.WithCancel(context.Background())
			result := make(chan error, 1)
			go func() { result <- conn.Call(ctx, "draft.save", nil, nil) }()
			// 第一个请求卡在管道，第二个请求等写入方接收。
			synctest.Wait()
			cancel()
			select {
			case err := <-result:
				if !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
			case <-time.After(time.Second):
				t.Fatalf("请求 %d 取消后仍在等待写入", i)
			}
		}
	})
}

func TestSupervisorClosesWhileKeyPromptIsOpen(t *testing.T) {
	asked, answer := make(chan struct{}), make(chan struct{})
	defer close(answer)
	s := NewSupervisor(Command{Key: func() ([]byte, error) {
		close(asked)
		<-answer
		return nil, errors.New("没有授权")
	}}, func(Phase, error) {}, func(json.RawMessage) {})
	s.Start()
	<-asked
	closed := make(chan struct{})
	go func() { s.Stop(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("等待钥匙串授权时无法退出")
	}
}

func TestTailBufferSkipsNodeVersionAndStackFrames(t *testing.T) {
	var b tailBuffer
	_, _ = b.Write([]byte("Error: EACCES permission denied\n    at Object.openSync (node:fs:581:18)\nNode.js v22.14.0\n"))
	if got := b.String(); got != "Error: EACCES permission denied" {
		t.Fatalf("应跳过堆栈和 Node 版本行，得到 %q", got)
	}
	var f tailBuffer
	_, _ = f.Write([]byte("[fatal] 缺少必需凭据\n    at main.js:12\nNode.js v22.14.0\n"))
	if got := f.String(); got != "缺少必需凭据" {
		t.Fatalf("应优先取 [fatal] 原因，得到 %q", got)
	}
	var w tailBuffer
	_, _ = w.Write([]byte("数据目录不可用\n(node:7924) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n(Use `node --trace-warnings ...` to show where the warning was created)\n[startup] 程序已加载，用时 812 ms\n"))
	if got := w.String(); got != "数据目录不可用" {
		t.Fatalf("应跳过 Node 警告和启动计时，得到 %q", got)
	}
}

func TestSupervisorIsolatesStdoutFromBridgeFrames(t *testing.T) {
	var logs bytes.Buffer
	var logMu sync.Mutex
	cmd := scriptCommand(t, `
echo "noisy stdout before hello"
python3 -c '
import json, os, struct, sys
fd = int(os.environ["BINY_BRIDGE_FD"])
raw = sys.stdin.buffer.read(4)
n = struct.unpack(">I", raw)[0]
req = json.loads(sys.stdin.buffer.read(n))
sys.stdout.write("noisy stdout after hello\n")
sys.stdout.flush()
body = json.dumps({"type": "response", "id": req["id"], "result": {"ok": True}}).encode("utf-8")
os.write(fd, struct.pack(">I", len(body)) + body)
sys.stdin.buffer.read()
'
`)
	cmd.Log = &lockedWriter{mu: &logMu, buf: &logs}
	ready := make(chan struct{}, 1)
	s := NewSupervisor(cmd, func(p Phase, _ error) {
		if p == Ready {
			select {
			case ready <- struct{}{}:
			default:
			}
		}
	}, func(json.RawMessage) {})
	s.Start()
	defer s.Stop()
	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		logMu.Lock()
		out := logs.String()
		logMu.Unlock()
		t.Fatalf("标准输出杂讯不应阻断 fd 3 协议握手，日志：\n%s", out)
	}
	logMu.Lock()
	out := logs.String()
	logMu.Unlock()
	if !strings.Contains(out, "noisy stdout before hello") {
		t.Fatalf("杂散 stdout 应被重定向到日志，实际：\n%s", out)
	}
}

type lockedWriter struct {
	mu  *sync.Mutex
	buf *bytes.Buffer
}

func (w *lockedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.Write(p)
}
