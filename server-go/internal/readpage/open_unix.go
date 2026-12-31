//go:build linux || darwin

package readpage

import (
	"errors"
	"os"
	"syscall"
)

// openRegular mirrors safeFileIo.ts:591 fs.open(filePath,
// O_RDONLY | O_NOFOLLOW | O_NONBLOCK). O_NONBLOCK keeps a FIFO from blocking
// the open; the binding check below then refuses it as non-regular.
func openRegular(filePath string) (*os.File, error) {
	handle, err := os.OpenFile(filePath, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		// safeFileIo.ts:592-593 isSymbolicLinkError: ELOOP or EMLINK.
		if errors.Is(err, syscall.ELOOP) || errors.Is(err, syscall.EMLINK) {
			return nil, wrapError(KindSymbolicLink, err)
		}
		return nil, wrapError(KindOpenFailed, err)
	}
	return handle, nil
}
