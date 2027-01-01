//go:build linux || darwin

package sessionmessages

import (
	"os"
	"syscall"
)

func makeFIFO(path string) error {
	return syscall.Mkfifo(path, 0o600)
}

func currentUserIsRoot() bool {
	return os.Geteuid() == 0
}
