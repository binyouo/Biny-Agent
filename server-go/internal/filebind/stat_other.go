//go:build !linux && !darwin

package filebind

import (
	"fmt"
	"os"
)

func SnapshotFromInfo(info os.FileInfo) (Snapshot, error) {
	return Snapshot{}, fmt.Errorf("unsupported platform stat for %v", info.Mode())
}

func CanonicalPathForFile(string, *os.File) (string, error) {
	return "", fmt.Errorf("unsupported platform path lookup")
}

func CanonicalPathForDir(string) (string, error) {
	return "", fmt.Errorf("unsupported platform path lookup")
}
