//go:build !darwin && !linux

package workspacescan

// snapshotFile is not implemented here; the caller checks these files itself.
func snapshotFile(string) (string, bool) { return "", false }
