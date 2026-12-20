package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

// ProtocolVersion 与适配器的 bridgeProtocolVersion 一致。
const ProtocolVersion = 2

const (
	handshakeTimeout = 20 * time.Second
	stopTimeout      = 6 * time.Second
	maxRestarts      = 3
	// 稳定运行这么久之后，再次退出重新计数。
	stableAfter = 60 * time.Second
)

// Phase 是适配器进程的状态。
type Phase int

const (
	Starting Phase = iota
	Ready
	Restarting
	Failed
	Stopped
)

// Command 描述如何启动适配器。
type Command struct {
	Node, Entry string
	Env         []string
	Log         io.Writer
}

// Supervisor 拥有适配器进程。意外退出时有限次重启，之后停下等用户重试。
type Supervisor struct {
	command Command
	// onPhase 与 onEvent 在内部 goroutine 上调用，由调用方切回界面线程。
	onPhase func(Phase, error)
	onEvent func(json.RawMessage)

	mu     sync.Mutex
	conn   *Conn
	retry  chan struct{}
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
	pid    int
}

func NewSupervisor(command Command, onPhase func(Phase, error), onEvent func(json.RawMessage)) *Supervisor {
	ctx, cancel := context.WithCancel(context.Background())
	return &Supervisor{command: command, onPhase: onPhase, onEvent: onEvent, retry: make(chan struct{}, 1), ctx: ctx, cancel: cancel, done: make(chan struct{})}
}

// Start 启动监管循环，只能调用一次。
func (s *Supervisor) Start() { go s.run() }

// Retry 在失败后由用户触发重新启动。
func (s *Supervisor) Retry() {
	select {
	case s.retry <- struct{}{}:
	default:
	}
}

// PID 返回当前适配器进程号，未运行时为 0。
func (s *Supervisor) PID() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pid
}

// Call 在当前连接上调用。未就绪时立即返回 ErrDisconnected，不排队，避免恢复后误执行过期操作。
func (s *Supervisor) Call(ctx context.Context, op string, params, out any) error {
	s.mu.Lock()
	conn := s.conn
	s.mu.Unlock()
	if conn == nil {
		return ErrDisconnected
	}
	return conn.Call(ctx, op, params, out)
}

// Stop 让适配器收尾退出并等待。重复调用安全。
func (s *Supervisor) Stop() {
	s.cancel()
	<-s.done
}

func (s *Supervisor) run() {
	defer close(s.done)
	defer s.onPhase(Stopped, nil)
	restarts := 0
	for {
		if restarts == 0 {
			s.onPhase(Starting, nil)
		}
		started := time.Now()
		err := s.session()
		if s.ctx.Err() != nil {
			return
		}
		if time.Since(started) > stableAfter {
			restarts = 0
		}
		restarts++
		var failure *Error
		if restarts > maxRestarts || errors.As(err, &failure) && (failure.Code == "protocol_mismatch" || failure.Code == "profile_busy") {
			s.onPhase(Failed, err)
			select {
			case <-s.retry:
				restarts = 0
				continue
			case <-s.ctx.Done():
				return
			}
		}
		s.onPhase(Restarting, err)
		select {
		case <-time.After(time.Duration(restarts*restarts) * 300 * time.Millisecond):
		case <-s.ctx.Done():
			return
		}
	}
}

// session 运行一个适配器进程直到它退出，返回退出原因。
func (s *Supervisor) session() error {
	cmd := exec.Command(s.command.Node, s.command.Entry)
	cmd.Env = s.command.Env
	// 独立进程组：终端里的 Ctrl-C 不会绕过收尾直接打断它；退出后如有孙进程继承了 stderr，WaitDelay 防止 Wait 无限阻塞。
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = 3 * time.Second
	tail := &tailBuffer{next: s.command.Log}
	cmd.Stderr = tail
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	// 自行管理读端：exec 的 StdoutPipe 会在 Wait 时关闭，可能丢掉末尾的帧。
	reader, writer, err := os.Pipe()
	if err != nil {
		return err
	}
	defer reader.Close()
	cmd.Stdout = writer
	err = cmd.Start()
	_ = writer.Close()
	if err != nil {
		return fmt.Errorf("无法启动后台：%w", err)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	conn := NewConn(reader, stdin, s.onEvent)

	handshake, cancel := context.WithTimeout(s.ctx, handshakeTimeout)
	err = conn.Call(handshake, "hello", map[string]any{"protocol": ProtocolVersion, "client": "mygo-beta"}, nil)
	cancel()
	if err != nil {
		conn.Close()
		exit := waitOrKill(cmd, exited, time.Second)
		var status *exec.ExitError
		if errors.As(exit, &status) && status.ExitCode() == 73 {
			return &Error{Code: "profile_busy", Message: "Biny 正在使用原有数据。请完全退出另一版本后重试。"}
		}
		if errors.Is(err, context.DeadlineExceeded) {
			if message := tail.String(); message != "" {
				return fmt.Errorf("后台启动超时：%s", message)
			}
			return errors.New("后台启动超时，请检查日志后重试。")
		}
		if message := tail.String(); message != "" && errors.Is(err, ErrDisconnected) {
			return errors.New(message)
		}
		return err
	}
	s.mu.Lock()
	s.conn, s.pid = conn, cmd.Process.Pid
	s.mu.Unlock()
	s.onPhase(Ready, nil)

	var hasExit bool
	select {
	case <-conn.Done():
	case err = <-exited:
		hasExit = true
		conn.Close()
	case <-s.ctx.Done():
		conn.Close()
	}
	s.mu.Lock()
	s.conn, s.pid = nil, 0
	s.mu.Unlock()
	if !hasExit {
		err = waitOrKill(cmd, exited, stopTimeout)
	}
	if message := tail.String(); err != nil && message != "" {
		return errors.New(message)
	}
	return err
}

func waitOrKill(cmd *exec.Cmd, exited <-chan error, timeout time.Duration) error {
	select {
	case err := <-exited:
		return err
	case <-time.After(timeout):
		// 启动时设了 Setpgid，杀整组以清理继承了管道的孙进程。
		if cmd.Process != nil && cmd.Process.Pid > 0 {
			if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL); err != nil {
				_ = cmd.Process.Kill()
			}
		} else if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		return <-exited
	}
}

// tailBuffer 转发日志并留住最后一段，用来说明退出原因。
type tailBuffer struct {
	mu   sync.Mutex
	next io.Writer
	last []byte
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.last = append(t.last, p...)
	if len(t.last) > 2000 {
		t.last = t.last[len(t.last)-2000:]
	}
	if t.next != nil {
		_, _ = t.next.Write(p)
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	lines := strings.Split(strings.TrimSpace(strings.ToValidUTF8(string(t.last), "")), "\n")
	// 优先取明确的 [fatal] 原因，否则跳过空行、Node 版本尾行与堆栈帧。
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if msg, ok := strings.CutPrefix(line, "[fatal]"); ok {
			if msg = strings.TrimSpace(msg); msg != "" {
				return msg
			}
		}
	}
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" || strings.HasPrefix(line, "Node.js v") || strings.HasPrefix(line, "at ") {
			continue
		}
		return line
	}
	return ""
}
