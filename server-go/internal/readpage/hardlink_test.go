package readpage

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

func TestHardLinkStress(t *testing.T) {
	cases := []struct {
		name  string
		links []string
		iters int
	}{
		{name: "two names", links: []string{"target.txt", "file.txt"}, iters: 250},                // 2*4*250 = 2000
		{name: "three names", links: []string{"target.txt", "file.txt", "third.txt"}, iters: 200}, // 3*4*200 = 2400
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			dir := canonicalTempDir(t)
			target := filepath.Join(dir, "target.txt")
			if err := os.WriteFile(target, []byte("a\nb\nc\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			for _, name := range tc.links {
				if name == "target.txt" {
					continue
				}
				if err := os.Link(target, filepath.Join(dir, name)); err != nil {
					t.Fatal(err)
				}
			}
			want := Result{Content: "a", Lines: 1, HasMore: true}
			const workersPerName = 4
			var total atomic.Int64
			var rejected atomic.Int64
			var wrong atomic.Int64
			errCh := make(chan error, len(tc.links)*workersPerName)
			var wg sync.WaitGroup
			for _, name := range tc.links {
				path := filepath.Join(dir, name)
				for worker := 0; worker < workersPerName; worker++ {
					wg.Add(1)
					go func() {
						defer wg.Done()
						for i := 0; i < tc.iters; i++ {
							result, err := ReadPage(context.Background(), Request{Path: path, StartLine: 1, LineCount: 1})
							total.Add(1)
							if err != nil {
								rejected.Add(1)
								select {
								case errCh <- fmt.Errorf("%s: %w", path, err):
								default:
								}
								continue
							}
							if result != want {
								wrong.Add(1)
								select {
								case errCh <- fmt.Errorf("%s: result %+v, want %+v", path, result, want):
								default:
								}
							}
						}
					}()
				}
			}
			wg.Wait()
			close(errCh)
			if total.Load() < 2000 {
				t.Fatalf("total reads = %d, want >= 2000", total.Load())
			}
			if rejected.Load() != 0 || wrong.Load() != 0 {
				var first error
				for err := range errCh {
					first = err
					break
				}
				t.Fatalf("reads=%d rejected=%d wrong=%d first error: %v", total.Load(), rejected.Load(), wrong.Load(), first)
			}
		})
	}
}

func caseInsensitive(t *testing.T, dir string) bool {
	t.Helper()
	probe := filepath.Join(dir, "Case")
	if err := os.WriteFile(probe, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(probe)
	_, err := os.Stat(filepath.Join(dir, "case"))
	return err == nil
}

func normalizationInsensitive(t *testing.T, dir string) bool {
	t.Helper()
	probe := filepath.Join(dir, "\u00e9")
	if err := os.WriteFile(probe, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(probe)
	_, err := os.Stat(filepath.Join(dir, "e\u0301"))
	return err == nil
}

func TestDirectoryComponentSpelling(t *testing.T) {
	t.Run("directory case differs", func(t *testing.T) {
		dir := canonicalTempDir(t)
		if !caseInsensitive(t, dir) {
			t.Skip("filesystem is case sensitive")
		}
		realDir := filepath.Join(dir, "CaseDir")
		if err := os.Mkdir(realDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(realDir, "file.txt"), []byte("a\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		// The exact spelling is accepted.
		if _, err := ReadPage(context.Background(), Request{Path: filepath.Join(realDir, "file.txt"), StartLine: 1, LineCount: 1}); err != nil {
			t.Fatalf("exact path rejected: %v", err)
		}
		// Same file name, different case in the directory component.
		wrong := filepath.Join(dir, "casedir", "file.txt")
		_, err := ReadPage(context.Background(), Request{Path: wrong, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileBinding {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileBinding, err)
		}
	})

	t.Run("directory normalization differs", func(t *testing.T) {
		dir := canonicalTempDir(t)
		if !normalizationInsensitive(t, dir) {
			t.Skip("filesystem distinguishes normalization forms")
		}
		realDir := filepath.Join(dir, "\u00e9")
		if err := os.Mkdir(realDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(realDir, "file.txt"), []byte("a\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		wrong := filepath.Join(dir, "e\u0301", "file.txt")
		_, err := ReadPage(context.Background(), Request{Path: wrong, StartLine: 1, LineCount: 1})
		if code := codeOf(err); code != CodeUnsupportedFileBinding {
			t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileBinding, err)
		}
	})
}

func TestHardLinkOtherNameChangedDuringRead(t *testing.T) {
	actions := []string{"rename", "delete"}
	for _, action := range actions {
		action := action
		t.Run(action, func(t *testing.T) {
			dir := canonicalTempDir(t)
			target := filepath.Join(dir, "target.txt")
			if err := os.WriteFile(target, []byte("a\nb\nc\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			readPath := filepath.Join(dir, "file.txt")
			if err := os.Link(target, readPath); err != nil {
				t.Fatal(err)
			}
			triggered := false
			hook := func(lineNumber int64) {
				if lineNumber != 1 {
					return
				}
				triggered = true
				var err error
				if action == "rename" {
					err = os.Rename(target, filepath.Join(dir, "renamed.txt"))
				} else {
					err = os.Remove(target)
				}
				if err != nil {
					t.Fatalf("%s other hard link: %v", action, err)
				}
			}
			_, err := readPageChunked(context.Background(), Request{Path: readPath, StartLine: 1, LineCount: 1}, 64*1024, hook)
			if !triggered {
				t.Fatal("hook did not run")
			}
			if code := codeOf(err); code != CodeUnsupportedFileChange {
				t.Fatalf("error code = %q, want %q (err=%v)", code, CodeUnsupportedFileChange, err)
			}
		})
	}
}

func BenchmarkHardLinkFallbackInLargeDirectory(b *testing.B) {
	dir := canonicalTempDir(b)
	for i := 0; i < 10_000; i++ {
		file, err := os.Create(filepath.Join(dir, fmt.Sprintf("entry-%05d", i)))
		if err != nil {
			b.Fatal(err)
		}
		if err := file.Close(); err != nil {
			b.Fatal(err)
		}
	}
	target := filepath.Join(dir, "target.txt")
	if err := os.WriteFile(target, []byte("a\nb\nc\n"), 0o644); err != nil {
		b.Fatal(err)
	}
	alias := filepath.Join(dir, "file.txt")
	if err := os.Link(target, alias); err != nil {
		b.Fatal(err)
	}
	handle, err := openRegular(alias)
	if err != nil {
		b.Fatal(err)
	}
	defer handle.Close()
	snapshot, err := assertFileBinding(alias, handle)
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ok, err := pathMatchesDirectoryEntry(alias, snapshot)
		if err != nil {
			b.Fatal(err)
		}
		if !ok {
			b.Fatal("directory entry did not match")
		}
	}
}
