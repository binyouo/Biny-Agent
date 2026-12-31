//go:build darwin

package readpage

import (
	"fmt"
	"os"
	"syscall"
	"unsafe"
)

func snapshotFromInfo(info os.FileInfo) (fileSnapshot, error) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return fileSnapshot{}, fmt.Errorf("unexpected stat type %T", info.Sys())
	}
	return fileSnapshot{
		dev:        uint64(uint32(stat.Dev)),
		ino:        stat.Ino,
		size:       stat.Size,
		mode:       uint32(stat.Mode),
		links:      uint64(stat.Nlink),
		modifiedAt: stat.Mtimespec.Nano(),
		changedAt:  stat.Ctimespec.Nano(),
	}, nil
}

// canonicalPathFromHandle uses F_GETPATH on the opened descriptor. Measured on
// macOS APFS: it resolves every symlink component and returns the on-disk
// spelling (case and Unicode normalization). For a file with multiple hard
// links F_GETPATH consults the kernel name cache and may return any link name,
// so callers treat a mismatch as a hint to verify the requested last component
// through the parent directory (which cannot have hard links).
func canonicalPathFromHandle(handle *os.File) (string, error) {
	var buffer [1024]byte
	_, _, errno := syscall.Syscall(
		syscall.SYS_FCNTL,
		handle.Fd(),
		syscall.F_GETPATH,
		uintptr(unsafe.Pointer(&buffer[0])),
	)
	if errno != 0 {
		return "", errno
	}
	for i, b := range buffer {
		if b == 0 {
			return string(buffer[:i]), nil
		}
	}
	return "", fmt.Errorf("F_GETPATH result is not NUL-terminated")
}
