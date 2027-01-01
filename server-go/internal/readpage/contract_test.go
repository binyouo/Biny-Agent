package readpage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/readpage/readpagetest"
)

func fixtureDir(t *testing.T) string {
	t.Helper()
	return filepath.Join("..", "..", "..", "tests", "fixtures", "go-contract", "read-page")
}

func loadFixtures(t *testing.T) []readpagetest.Case {
	t.Helper()
	cases, err := readpagetest.LoadDir(fixtureDir(t))
	if err != nil {
		t.Fatalf("load read-page fixtures: %v", err)
	}
	return cases
}

func TestContract(t *testing.T) {
	cases := loadFixtures(t)
	probeBase := canonicalTempDir(t)
	total, refused, tsErrors, changes := 0, 0, 0, 0
	for _, contract := range cases {
		total++
		if contract.GoError != "" {
			refused++
		}
		if contract.Expected.Error != nil {
			tsErrors++
		}
		if contract.Change != nil {
			changes++
		}
		contract := contract
		t.Run(contract.Name, func(t *testing.T) {
			if contract.Change != nil {
				t.Skip("change case needs the test-only line hook; covered by TestContractChangeHook")
			}
			unmet, err := readpagetest.UnmetRequirement(probeBase, contract.Requires)
			if err != nil {
				t.Fatal(err)
			}
			if unmet != "" {
				t.Skip("requires " + unmet)
			}
			base := canonicalTempDir(t)
			prepared, err := readpagetest.Prepare(base, contract)
			if err != nil {
				t.Fatalf("prepare fixture: %v", err)
			}
			result, err := Handle(context.Background(), prepared.ParamsRaw)
			code := codeOf(err)
			if contract.GoError != "" {
				if code != contract.GoError {
					t.Fatalf("error code = %q, want %q (err=%v)", code, contract.GoError, err)
				}
				return
			}
			if contract.Expected.Error != nil {
				t.Fatalf("fixture expects a TypeScript error without goError")
			}
			if err != nil {
				t.Fatalf("unexpected error code %q: %v", code, err)
			}
			if result.Lines != contract.Expected.Lines || result.HasMore != contract.Expected.HasMore {
				t.Fatalf("result lines=%d hasMore=%v, want lines=%d hasMore=%v",
					result.Lines, result.HasMore, contract.Expected.Lines, contract.Expected.HasMore)
			}
			if contract.Expected.Content != nil {
				if result.Content != *contract.Expected.Content {
					t.Fatalf("content mismatch: got %d bytes, want %d bytes", len(result.Content), len(*contract.Expected.Content))
				}
				return
			}
			if contract.Expected.ContentBytes == nil || contract.Expected.ContentSHA256 == nil {
				t.Fatalf("fixture expected has neither content nor contentBytes/contentSha256")
			}
			if len(result.Content) != *contract.Expected.ContentBytes {
				t.Fatalf("content bytes = %d, want %d", len(result.Content), *contract.Expected.ContentBytes)
			}
			sum := sha256.Sum256([]byte(result.Content))
			if got := hex.EncodeToString(sum[:]); got != *contract.Expected.ContentSHA256 {
				t.Fatalf("content sha256 = %s, want %s", got, *contract.Expected.ContentSHA256)
			}
		})
	}
	t.Logf("read-page fixtures: total=%d goError=%d tsError=%d change=%d", total, refused, tsErrors, changes)
}

// TestContractChunkSizes runs every non-change fixture whose content is at
// most 200 KiB with chunk sizes 1, 7, and 64 KiB. All chunk-boundary fixtures
// fit in this range; the 1 MiB limit cases are covered by TestPageContent at
// the same three chunk sizes, and the 64 MiB fixtures run at 64 KiB only in
// TestContract.
func TestContractChunkSizes(t *testing.T) {
	const chunkCheckLimit = 200_000
	cases := loadFixtures(t)
	probeBase := canonicalTempDir(t)
	checked := 0
	for _, contract := range cases {
		if contract.Change != nil {
			continue
		}
		unmet, err := readpagetest.UnmetRequirement(probeBase, contract.Requires)
		if err != nil {
			t.Fatal(err)
		}
		if unmet != "" {
			continue
		}
		size, err := readpagetest.ContentSize(contract.File.Content)
		if err != nil {
			t.Fatalf("%s: content size: %v", contract.Name, err)
		}
		if size > chunkCheckLimit {
			continue
		}
		checked++
		contract := contract
		t.Run(contract.Name, func(t *testing.T) {
			base := canonicalTempDir(t)
			prepared, err := readpagetest.Prepare(base, contract)
			if err != nil {
				t.Fatalf("prepare fixture: %v", err)
			}
			var first Result
			var firstCode string
			for i, size := range chunkSizes {
				request, parseErr := ParseParams(prepared.ParamsRaw)
				var result Result
				var err error
				if parseErr != nil {
					err = parseErr
				} else {
					result, err = readPageChunked(context.Background(), request, size, nil)
				}
				code := codeOf(err)
				if i == 0 {
					first, firstCode = result, code
					continue
				}
				if code != firstCode || result != first {
					t.Fatalf("chunk size %d: result=%+v code=%q, want result=%+v code=%q",
						size, result, code, first, firstCode)
				}
			}
			if firstCode != contract.GoError {
				t.Fatalf("error code = %q, want %q", firstCode, contract.GoError)
			}
		})
	}
	t.Logf("chunk-size contract check: %d fixtures at 1, 7, 65536 bytes", checked)
}

func TestContractChangeHook(t *testing.T) {
	cases := loadFixtures(t)
	probeBase := canonicalTempDir(t)
	checked := 0
	for _, contract := range cases {
		if contract.Change == nil {
			continue
		}
		checked++
		contract := contract
		t.Run(contract.Name, func(t *testing.T) {
			unmet, err := readpagetest.UnmetRequirement(probeBase, contract.Requires)
			if err != nil {
				t.Fatal(err)
			}
			if unmet != "" {
				t.Skip("requires " + unmet)
			}
			if contract.GoError == "" {
				t.Fatalf("change fixture has no goError")
			}
			content, err := readpagetest.Materialize(contract.File.Content)
			if err != nil {
				t.Fatalf("materialize content: %v", err)
			}
			for _, chunkSize := range chunkSizes {
				chunkSize := chunkSize
				t.Run(strconv.Itoa(chunkSize), func(t *testing.T) {
					base := canonicalTempDir(t)
					prepared, err := readpagetest.Prepare(base, contract)
					if err != nil {
						t.Fatalf("prepare fixture: %v", err)
					}
					request, err := ParseParams(prepared.ParamsRaw)
					if err != nil {
						t.Fatalf("ParseParams: %v", err)
					}
					triggered := false
					applied := false
					hook := func(lineNumber int64) {
						if lineNumber != int64(contract.Change.AtLine) {
							return
						}
						if triggered {
							t.Fatalf("hook triggered twice at line %d", lineNumber)
						}
						triggered = true
						applyChange(t, contract.Change.Action, prepared.RequestPath, content)
						applied = true
					}
					_, err = readPageChunked(context.Background(), request, chunkSize, hook)
					if !triggered || !applied {
						t.Fatalf("hook was not triggered at line %d", contract.Change.AtLine)
					}
					if code := codeOf(err); code != contract.GoError {
						t.Fatalf("error code = %q, want %q (err=%v)", code, contract.GoError, err)
					}
				})
			}
		})
	}
	if checked == 0 {
		t.Fatal("no change fixtures found")
	}
	t.Logf("change fixtures checked: %d", checked)
}

func applyChange(t *testing.T, action, path string, content []byte) {
	t.Helper()
	switch action {
	case "append":
		file, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
		if err != nil {
			t.Fatalf("open for append: %v", err)
		}
		if _, err := file.Write([]byte("z")); err != nil {
			file.Close()
			t.Fatalf("append: %v", err)
		}
		if err := file.Close(); err != nil {
			t.Fatalf("close after append: %v", err)
		}
	case "touch":
		when := time.Unix(1000000000, 0)
		if err := os.Chtimes(path, when, when); err != nil {
			t.Fatalf("touch: %v", err)
		}
	case "delete":
		if err := os.Remove(path); err != nil {
			t.Fatalf("delete: %v", err)
		}
	case "replace":
		replacement := path + ".replacement"
		if err := os.WriteFile(replacement, content, 0o666); err != nil {
			t.Fatalf("write replacement: %v", err)
		}
		if err := os.Rename(replacement, path); err != nil {
			t.Fatalf("rename replacement: %v", err)
		}
	default:
		t.Fatalf("unknown change action %q", action)
	}
}
