//go:build darwin

package readpage

import (
	"fmt"
	"os"
	"syscall"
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
