//go:build darwin || linux

package workspacescan

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestScanWithSnapshots(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"a.txt", "b/c.txt", "locked.txt"} {
		file := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(filepath.Join(root, "locked.txt"), 0); err != nil {
		t.Fatal(err)
	}
	got, err := ScanWithSnapshots(context.Background(), Request{Root: root, Limit: 10, RelativeRoot: "."})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Files) != 3 || len(got.Snapshots) != 3 {
		t.Fatalf("got %d files and %d snapshots", len(got.Files), len(got.Snapshots))
	}
	for index, file := range got.Files {
		if wantNull := file == "locked.txt" && os.Getuid() != 0; (got.Snapshots[index] == nil) != wantNull {
			t.Fatalf("%s: snapshot = %v", file, got.Snapshots[index])
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := ScanWithSnapshots(ctx, Request{Root: root, Limit: 10, RelativeRoot: "."}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled scan returned %v", err)
	}
}

func TestSnapshotFileRejectsAnythingButRegularFiles(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "file")
	link := filepath.Join(root, "link")
	pipe := filepath.Join(root, "pipe")
	if err := os.WriteFile(file, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(file, link); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(pipe, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok := snapshotFile(file); !ok {
		t.Fatal("regular file was refused")
	}
	for _, path := range []string{link, pipe, root, filepath.Join(root, "missing")} {
		if snapshot, ok := snapshotFile(path); ok {
			t.Fatalf("%s returned %s", path, snapshot)
		}
	}
}
