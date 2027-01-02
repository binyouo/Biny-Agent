//go:build darwin

package filebind

import (
	"fmt"
	"os"
	"syscall"
	"unsafe"
)

func SnapshotFromInfo(info os.FileInfo) (Snapshot, error) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return Snapshot{}, fmt.Errorf("unexpected stat type %T", info.Sys())
	}
	return Snapshot{
		Dev:        uint64(uint32(stat.Dev)),
		Ino:        stat.Ino,
		Size:       stat.Size,
		Mode:       uint32(stat.Mode),
		Links:      uint64(stat.Nlink),
		ModifiedAt: stat.Mtimespec.Nano(),
		ChangedAt:  stat.Ctimespec.Nano(),
	}, nil
}

func fgetpath(handle *os.File) (string, error) {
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

// CanonicalPathForFile uses F_GETPATH on the opened descriptor.
func CanonicalPathForFile(_ string, handle *os.File) (string, error) {
	return fgetpath(handle)
}

// CanonicalPathForDir uses F_GETPATH on the opened directory.
func CanonicalPathForDir(dir string) (string, error) {
	handle, err := os.Open(dir)
	if err != nil {
		return "", err
	}
	defer handle.Close()
	return fgetpath(handle)
}
