//go:build !windows

package bridge

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"syscall"
)

// link 是与适配器通信的通道。协议帧走标准输入和专用 fd 3，标准输出与标准错误统一写入日志，
// 避免 Electron/Chromium 或原生库的杂散 stdout 破坏二进制分帧。
type link struct {
	stdin          io.WriteCloser
	reader, writer *os.File
}

func newLink(cmd *exec.Cmd) (*link, error) {
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	reader, writer, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	cmd.ExtraFiles = []*os.File{writer}
	cmd.Env = append(cmd.Env, "BINY_BRIDGE_FD=3")
	// 独立进程组：终端里的 Ctrl-C 不会绕过收尾直接打断它。
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return &link{stdin: stdin, reader: reader, writer: writer}, nil
}

// connect 在进程启动后调用。
func (l *link) connect(_ context.Context, _ <-chan struct{}, onEvent func(json.RawMessage)) (*Conn, error) {
	_ = l.writer.Close()
	return NewConn(l.reader, l.stdin, onEvent), nil
}

func (l *link) close() {
	_ = l.reader.Close()
	_ = l.writer.Close()
}

// kill 结束整个进程组，清理继承了管道的孙进程。
func kill(process *os.Process) {
	if err := syscall.Kill(-process.Pid, syscall.SIGKILL); err != nil {
		_ = process.Kill()
	}
}
