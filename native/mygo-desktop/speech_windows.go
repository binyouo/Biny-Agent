package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

// speechCommand 用系统自带的语音朗读标准输入，读完退出。按 UTF-8 解码，不受控制台代码页影响。
func speechCommand(ctx context.Context) *exec.Cmd {
	cmd := exec.CommandContext(ctx, filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
		"-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
		"Add-Type -AssemblyName System.Speech; "+
			"$text = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8).ReadToEnd(); "+
			"[System.Speech.Synthesis.SpeechSynthesizer]::new().Speak($text)")
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	return cmd
}
