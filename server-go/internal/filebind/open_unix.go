//go:build linux || darwin

package filebind

import (
	"os"
	"syscall"
)

// PlatformSupported reports whether the platform has the open flags and stat
// fields the readers rely on.
const PlatformSupported = true

// OpenRegular opens path read-only with O_NOFOLLOW | O_NONBLOCK. The caller
// wraps the error with its own reason code.
func OpenRegular(filePath string) (*os.File, error) {
	return os.OpenFile(filePath, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
}
