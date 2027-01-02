package workspacescan

import (
	"context"
	"path/filepath"
	"sync"
	"sync/atomic"
)

// snapshotWorkers bounds concurrent file opens. The work is system calls, not
// computation, so it does not follow the CPU count.
const snapshotWorkers = 8

// SnapshotResult is the workspace.snapshot response payload: a scan plus one
// snapshot per file, in the same order.
type SnapshotResult struct {
	Result
	// Snapshots[i] describes Files[i] as "dev:ino:size:mode:nlink:mtimeNs:ctimeNs".
	// It is null when the file could not be opened as the regular file it was listed as.
	Snapshots []*string `json:"snapshots"`
}

// ScanWithSnapshots runs Scan and then opens every listed file once, without
// following a symbolic link in the last path segment, to record its identity.
func ScanWithSnapshots(ctx context.Context, req Request) (SnapshotResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	result, err := Scan(ctx, req)
	if err != nil {
		return SnapshotResult{}, err
	}
	snapshots := make([]*string, len(result.Files))
	var next atomic.Int64
	var workers sync.WaitGroup
	for range min(snapshotWorkers, len(result.Files)) {
		workers.Go(func() {
			for ctx.Err() == nil {
				index := int(next.Add(1)) - 1
				if index >= len(result.Files) {
					return
				}
				if snapshot, ok := snapshotFile(filepath.Join(req.Root, filepath.FromSlash(result.Files[index]))); ok {
					snapshots[index] = &snapshot
				}
			}
		})
	}
	workers.Wait()
	if err := ctx.Err(); err != nil {
		return SnapshotResult{}, err
	}
	return SnapshotResult{Result: result, Snapshots: snapshots}, nil
}
