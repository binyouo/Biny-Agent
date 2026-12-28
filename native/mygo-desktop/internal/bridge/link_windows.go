package bridge

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"syscall"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

// link 是与适配器通信的通道。Windows 不能把额外的文件描述符交给子进程，
// 因此两个方向共用一条命名管道。名称随机，只允许当前用户连接，并且只接受一个连接。
type link struct{ listener net.Listener }

func newLink(cmd *exec.Cmd, key []byte) (*link, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	name := `\\.\pipe\biny-bridge-` + rand.Text()
	listener, err := winio.ListenPipe(name, &winio.PipeConfig{
		SecurityDescriptor: "D:P(A;;GA;;;" + user.User.Sid.String() + ")", InputBufferSize: 64 << 10, OutputBufferSize: 64 << 10,
	})
	if err != nil {
		return nil, err
	}
	cmd.Env = append(cmd.Env, "BINY_BRIDGE_PIPE="+name)
	if key != nil {
		// 不能传递额外的 fd，只好用环境变量。适配器读取后立即清掉，不会传给它启动的进程。
		cmd.Env = append(cmd.Env, "BINY_KEY="+base64.StdEncoding.EncodeToString(key))
	}
	// 随包的 Node 是控制台程序，不能弹出黑窗口。
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_NO_WINDOW}
	return &link{listener: listener}, nil
}

// connect 在进程启动后等它连上来。进程先退出或超时都会返回，不会一直等待。
func (l *link) connect(ctx context.Context, exited <-chan struct{}, onEvent func(json.RawMessage)) (*Conn, error) {
	type accepted struct {
		conn net.Conn
		err  error
	}
	result := make(chan accepted, 1)
	go func() {
		conn, err := l.listener.Accept()
		result <- accepted{conn, err}
	}()
	defer l.close()
	var err error
	select {
	case a := <-result:
		if a.err != nil {
			return nil, a.err
		}
		return NewConn(a.conn, a.conn, onEvent), nil
	case <-exited:
		err = ErrDisconnected
	case <-ctx.Done():
		err = ctx.Err()
	}
	go func() {
		if a := <-result; a.conn != nil {
			_ = a.conn.Close()
		}
	}()
	return nil, err
}

func (l *link) close() { _ = l.listener.Close() }

// kill 只结束适配器本身。Runtime Host 也是它的子进程，但要在界面退出后继续运行，不能按进程树清理。
func kill(process *os.Process) { _ = process.Kill() }
