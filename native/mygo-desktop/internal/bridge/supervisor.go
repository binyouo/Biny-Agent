package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// ProtocolVersion 与适配器的 bridgeProtocolVersion 一致。
const ProtocolVersion = 2

const (
	// 安装后第一次启动时，系统要扫描几千个文件，慢的电脑上会超过半分钟。提前结束只会从头再来；进程退出会单独发现，不用等到超时。
	handshakeTimeout = 90 * time.Second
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
	// Key 取出交给适配器的数据密钥，可能要等用户在钥匙串里授权。隔离模式不设置。
	Key func() ([]byte, error)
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
	// readyAt 是这次运行就绪的时刻，没有就绪时为零值，只在监管循环里读写。
	readyAt time.Time
}

func NewSupervisor(command Command, onPhase func(Phase, error), onEvent func(json.RawMessage)) *Supervisor {
	ctx, cancel := context.WithCancel(context.Background())
	return &Supervisor{command: command, onPhase: onPhase, onEvent: onEvent, retry: make(chan struct{}, 1), ctx: ctx, cancel: cancel, done: make(chan struct{})}
}

// Start 启动监管循环，只能调用一次。
func (s *Supervisor) Start() { go s.run(s.session) }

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

func (s *Supervisor) logf(format string, args ...any) {
	if s.command.Log == nil {
		return
	}
	fmt.Fprintf(s.command.Log, "[supervisor %s] %s\n", time.Now().Format("15:04:05.000"), fmt.Sprintf(format, args...))
}

// run 反复执行 session。测试用替身代替真实进程。
func (s *Supervisor) run(session func() error) {
	defer close(s.done)
	defer s.onPhase(Stopped, nil)
	restarts := 0
	for {
		if restarts == 0 {
			s.onPhase(Starting, nil)
		}
		s.readyAt = time.Time{}
		err := session()
		if s.ctx.Err() != nil {
			return
		}
		// 只算就绪之后的时间。启动超时本身就要等 90 秒，不能当成稳定运行过，否则会一直重启下去。
		if !s.readyAt.IsZero() && time.Since(s.readyAt) > stableAfter {
			restarts = 0
		}
		restarts++
		var failure *Error
		if restarts > maxRestarts || errors.As(err, &failure) && (failure.Code == "protocol_mismatch" || failure.Code == "key_unavailable" || failure.Code == "profile_busy") {
			s.logf("后台进入失败态 (restarts=%d): %v", restarts, err)
			s.onPhase(Failed, err)
			select {
			case <-s.retry:
				restarts = 0
				continue
			case <-s.ctx.Done():
				return
			}
		}
		s.logf("后台断开，准备第 %d 次重连: %v", restarts, err)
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
	var key []byte
	if s.command.Key != nil {
		// 钥匙串授权没有时限，用户这时退出应用，不能等他先回答。
		type answer struct {
			key []byte
			err error
		}
		got := make(chan answer, 1)
		go func() {
			key, err := s.command.Key()
			got <- answer{key, err}
		}()
		select {
		case <-s.ctx.Done():
			return s.ctx.Err()
		case a := <-got:
			if a.err != nil {
				return &Error{Code: "key_unavailable", Message: a.err.Error()}
			}
			key = a.key
		}
	}
	cmd := exec.Command(s.command.Node, s.command.Entry)
	cmd.Env = append([]string(nil), s.command.Env...)
	// 退出后如有孙进程继承了输出管道，WaitDelay 防止 Wait 无限阻塞。
	cmd.WaitDelay = 3 * time.Second
	tail := &tailBuffer{next: s.command.Log}
	cmd.Stdout = tail
	cmd.Stderr = tail
	link, err := newLink(cmd, key)
	if err != nil {
		return err
	}
	defer link.close()
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("无法启动后台：%w", err)
	}
	exited, gone := make(chan error, 1), make(chan struct{})
	go func() {
		exited <- cmd.Wait()
		close(gone)
	}()

	started := time.Now()
	handshake, cancel := context.WithTimeout(s.ctx, handshakeTimeout)
	conn, err := link.connect(handshake, gone, s.onEvent)
	if err == nil {
		// 后台启动时就要向界面查询显示器、创建网页，握手完成前也能回复。
		s.mu.Lock()
		s.conn, s.pid = conn, cmd.Process.Pid
		s.mu.Unlock()
		err = conn.Call(handshake, "hello", map[string]any{"protocol": ProtocolVersion, "client": "mygo"}, nil)
	}
	cancel()
	if err != nil {
		s.mu.Lock()
		s.conn, s.pid = nil, 0
		s.mu.Unlock()
		var connErr error
		if conn != nil {
			connErr = conn.Err()
			conn.Close()
		}
		exit := waitOrKill(cmd, exited, time.Second)
		s.logf("握手失败 (pid=%d, 用时 %s, 已连接=%t): err=%v connErr=%v exit=%v", cmd.Process.Pid, time.Since(started).Round(time.Millisecond), conn != nil, err, connErr, exit)
		var status *exec.ExitError
		if errors.As(exit, &status) && status.ExitCode() == 73 {
			return &Error{Code: "profile_busy", Message: "Biny 正在使用原有数据。请完全退出另一版本后重试。"}
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return errors.New("后台启动超时，请检查日志后重试。")
		}
		if message := tail.String(); message != "" && errors.Is(err, ErrDisconnected) {
			return errors.New(message)
		}
		if connErr != nil && errors.Is(err, ErrDisconnected) {
			return connErr
		}
		return err
	}
	s.readyAt = time.Now()
	s.logf("后台已就绪 (pid=%d, 用时 %s)", cmd.Process.Pid, time.Since(started).Round(time.Millisecond))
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
	connErr := conn.Err()
	s.mu.Lock()
	s.conn, s.pid = nil, 0
	s.mu.Unlock()
	if !hasExit {
		err = waitOrKill(cmd, exited, stopTimeout)
	}
	if s.ctx.Err() == nil {
		s.logf("会话结束 (pid=%d, hasExit=%t): connErr=%v exitErr=%v", cmd.Process.Pid, hasExit, connErr, err)
	}
	if err == nil && connErr != nil {
		err = connErr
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
		kill(cmd.Process)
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
	// 优先取明确的 [fatal] 原因，否则跳过空行、启动计时、堆栈帧、Node 的版本尾行和警告。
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
		if line == "" || strings.HasPrefix(line, "Node.js v") || strings.HasPrefix(line, "at ") || strings.HasPrefix(line, "(node:") ||
			strings.HasPrefix(line, "(Use `node ") || strings.HasPrefix(line, "[startup]") {
			continue
		}
		return line
	}
	return ""
}
