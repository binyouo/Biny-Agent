//go:build linux || darwin

package readpage

import "syscall"

func makeFIFO(path string) error {
	return syscall.Mkfifo(path, 0o600)
}
