//go:build linux

package readpage

import (
	"fmt"
	"os"
	"strings"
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

// canonicalPathFromHandle reads /proc/self/fd/<fd>, which resolves symlinks
// and reports the on-disk path. Linux has not been run in this environment;
// this path is compiled and vetted only.
func canonicalPathFromHandle(handle *os.File) (string, error) {
	target, err := os.Readlink(fmt.Sprintf("/proc/self/fd/%d", handle.Fd()))
	if err != nil {
		return "", err
	}
	if strings.HasSuffix(target, " (deleted)") {
		return "", fmt.Errorf("descriptor path was deleted")
	}
	return target, nil
}
