//go:build !windows

package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"syscall"
)

// link 是与适配器通信的通道。协议帧走标准输入和专用 fd 3，标准输出与标准错误统一写入日志，
// 避免原生库的杂散 stdout 破坏二进制分帧。
type link struct {
	stdin          io.WriteCloser
	reader, writer *os.File
	// secret 是交给子进程的密钥管道，启动后关掉自己这一端。
	secret *os.File
}

func newLink(cmd *exec.Cmd, key []byte) (*link, error) {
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
	var secret *os.File
	if key != nil {
		if secret, err = KeyPipe(key); err != nil {
			_, _ = reader.Close(), writer.Close()
			return nil, err
		}
		cmd.ExtraFiles = append(cmd.ExtraFiles, secret)
		cmd.Env = append(cmd.Env, "BINY_KEY_FD=4")
	}
	// 独立进程组：终端里的 Ctrl-C 不会绕过收尾直接打断它。
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return &link{stdin: stdin, reader: reader, writer: writer, secret: secret}, nil
}

// KeyPipe 返回只能读出一次 key 的管道。密钥不进环境变量和命令行，别的进程看不到。
func KeyPipe(key []byte) (*os.File, error) {
	reader, writer, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	// 密钥远小于管道缓冲区，不会等待读取方。
	_, err = writer.Write(key)
	if err = errors.Join(err, writer.Close()); err != nil {
		_ = reader.Close()
		return nil, err
	}
	return reader, nil
}

// connect 在进程启动后调用。
func (l *link) connect(_ context.Context, _ <-chan struct{}, onEvent func(json.RawMessage)) (*Conn, error) {
	_ = l.writer.Close()
	_ = l.secret.Close()
	return NewConn(l.reader, l.stdin, onEvent), nil
}

func (l *link) close() {
	_ = l.reader.Close()
	_ = l.writer.Close()
	_ = l.secret.Close()
}

// kill 结束整个进程组，清理继承了管道的孙进程。
func kill(process *os.Process) {
	if err := syscall.Kill(-process.Pid, syscall.SIGKILL); err != nil {
		_ = process.Kill()
	}
}
