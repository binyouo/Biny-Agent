package workspacescan

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func BenchmarkScan(b *testing.B) {
	const (
		directories = 200
		filesPerDir = 100
		totalFiles  = directories * filesPerDir
	)
	root := b.TempDir()
	for d := 0; d < directories; d++ {
		dir := filepath.Join(root, fmt.Sprintf("dir-%03d", d))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			b.Fatal(err)
		}
		for f := 0; f < filesPerDir; f++ {
			file, err := os.OpenFile(filepath.Join(dir, fmt.Sprintf("file-%03d.txt", f)), os.O_CREATE|os.O_WRONLY, 0o644)
			if err != nil {
				b.Fatal(err)
			}
			if err := file.Close(); err != nil {
				b.Fatal(err)
			}
		}
	}

	req := Request{
		Root:         root,
		Limit:        totalFiles,
		RelativeRoot: ".",
	}
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		result, err := Scan(ctx, req)
		if err != nil {
			b.Fatal(err)
		}
		if len(result.Files) != totalFiles {
			b.Fatalf("got %d files, want %d", len(result.Files), totalFiles)
		}
	}
}
