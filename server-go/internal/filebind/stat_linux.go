//go:build linux

package filebind

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

func SnapshotFromInfo(info os.FileInfo) (Snapshot, error) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return Snapshot{}, fmt.Errorf("unexpected stat type %T", info.Sys())
	}
	return Snapshot{
		Dev:        uint64(stat.Dev),
		Ino:        stat.Ino,
		Size:       stat.Size,
		Mode:       stat.Mode,
		Links:      uint64(stat.Nlink),
		ModifiedAt: stat.Mtim.Nano(),
		ChangedAt:  stat.Ctim.Nano(),
	}, nil
}

// CanonicalPathForFile resolves the requested path like system realpath.
func CanonicalPathForFile(filePath string, _ *os.File) (string, error) {
	return filepath.EvalSymlinks(filePath)
}

func CanonicalPathForDir(dir string) (string, error) {
	return filepath.EvalSymlinks(dir)
}
