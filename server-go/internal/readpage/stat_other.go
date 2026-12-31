//go:build !linux && !darwin

package readpage

import (
	"fmt"
	"os"
)

func snapshotFromInfo(info os.FileInfo) (fileSnapshot, error) {
	return fileSnapshot{}, fmt.Errorf("unsupported platform stat for %v", info.Mode())
}

func canonicalPathFromHandle(*os.File) (string, error) {
	return "", fmt.Errorf("unsupported platform path lookup")
}
