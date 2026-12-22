//go:build !windows

package main

import (
	"context"
	"os/exec"
)

// speechCommand 用系统自带的语音朗读标准输入，读完退出。
func speechCommand(ctx context.Context) *exec.Cmd { return exec.CommandContext(ctx, "/usr/bin/say") }
