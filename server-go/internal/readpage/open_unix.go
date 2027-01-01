//go:build linux || darwin

package readpage

import (
	"os"
	"syscall"
)

const platformSupported = true

// openRegular mirrors README.txt section 6.1 / safeFileIo.ts:591:
// O_RDONLY | O_NOFOLLOW | O_NONBLOCK. Any open failure, including ELOOP for a
// final symbolic link, is unsupported_file_access.
func openRegular(filePath string) (*os.File, error) {
	handle, err := os.OpenFile(filePath, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, protocolAccessError(err)
	}
	return handle, nil
}
