//go:build linux

package readpage

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

func snapshotFromInfo(info os.FileInfo) (fileSnapshot, error) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return fileSnapshot{}, fmt.Errorf("unexpected stat type %T", info.Sys())
	}
	return fileSnapshot{
		dev:        uint64(stat.Dev),
		ino:        stat.Ino,
		size:       stat.Size,
		mode:       stat.Mode,
		links:      uint64(stat.Nlink),
		modifiedAt: stat.Mtim.Nano(),
		changedAt:  stat.Ctim.Nano(),
	}, nil
}

// canonicalPath resolves the requested path like system realpath. Reading
// /proc/self/fd/<fd> instead would report " (deleted)" after the opened file
// is replaced by a rename, while realpath(path) still succeeds and the
// identity check against lstat reports unsupported_file_binding.
func canonicalPath(filePath string, _ *os.File) (string, error) {
	return filepath.EvalSymlinks(filePath)
}
