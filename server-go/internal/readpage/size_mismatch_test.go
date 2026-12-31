package readpage

import (
	"context"
	"testing"
)

// TestReportedSizeMismatch covers files whose fstat size disagrees with the
// readable content, as seen on /proc and /sys. Each combination crosses the
// reported size (larger, smaller, zero) with a full or partial page and with
// the page ending at or inside the current read.
func TestReportedSizeMismatch(t *testing.T) {
	content := []byte("a\nb\nc\nd\n")
	cases := []struct {
		name       string
		reported   int64
		lineCount  int
		chunkSize  int
		wantErr    string
		wantResult Result
	}{
		// Reported larger than the content: a full page stops before EOF and
		// matches TypeScript's hasMore; reaching EOF exposes the mismatch.
		{name: "larger/full/tail-at-read-end", reported: 4096, lineCount: 2, chunkSize: 4, wantResult: Result{Content: "a\nb", Lines: 2, HasMore: true}},
		{name: "larger/full/tail-inside-read", reported: 4096, lineCount: 2, chunkSize: 64, wantResult: Result{Content: "a\nb", Lines: 2, HasMore: true}},
		{name: "larger/partial/chunk-end", reported: 4096, lineCount: 200, chunkSize: 4, wantErr: CodeUnsupportedFileSize},
		{name: "larger/partial/short-read", reported: 4096, lineCount: 200, chunkSize: 64, wantErr: CodeUnsupportedFileSize},

		// Reported smaller than the content: the read passes the reported size
		// or finds more bytes at the boundary.
		{name: "smaller/full/tail-at-read-end", reported: 4, lineCount: 2, chunkSize: 4, wantErr: CodeUnsupportedFileSize},
		{name: "smaller/full/tail-inside-read", reported: 4, lineCount: 2, chunkSize: 64, wantErr: CodeUnsupportedFileSize},
		{name: "smaller/partial/chunk-end", reported: 4, lineCount: 200, chunkSize: 4, wantErr: CodeUnsupportedFileSize},
		{name: "smaller/partial/short-read", reported: 4, lineCount: 200, chunkSize: 64, wantErr: CodeUnsupportedFileSize},

		// Reported zero, as /proc seq_file reports: any byte read exceeds it.
		{name: "zero/full/tail-at-read-end", reported: 0, lineCount: 2, chunkSize: 4, wantErr: CodeUnsupportedFileSize},
		{name: "zero/full/tail-inside-read", reported: 0, lineCount: 2, chunkSize: 64, wantErr: CodeUnsupportedFileSize},
		{name: "zero/partial/chunk-end", reported: 0, lineCount: 200, chunkSize: 4, wantErr: CodeUnsupportedFileSize},
		{name: "zero/partial/short-read", reported: 0, lineCount: 200, chunkSize: 64, wantErr: CodeUnsupportedFileSize},

		// A matching size keeps the existing accepted results.
		{name: "exact/full/tail-at-read-end", reported: 8, lineCount: 2, chunkSize: 4, wantResult: Result{Content: "a\nb", Lines: 2, HasMore: true}},
		{name: "exact/full/tail-inside-read", reported: 8, lineCount: 2, chunkSize: 64, wantResult: Result{Content: "a\nb", Lines: 2, HasMore: true}},
		{name: "exact/partial/chunk-end", reported: 8, lineCount: 200, chunkSize: 4, wantResult: Result{Content: "a\nb\nc\nd", Lines: 4}},
		{name: "exact/partial/short-read", reported: 8, lineCount: 200, chunkSize: 64, wantResult: Result{Content: "a\nb\nc\nd", Lines: 4}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := writeTempFile(t, content)
			request := Request{Path: path, StartLine: 1, LineCount: tc.lineCount}
			fakeSize := func(int64) int64 { return tc.reported }
			result, err := readPageChunkedWithSizeHook(context.Background(), request, tc.chunkSize, nil, fakeSize)
			if tc.wantErr != "" {
				if code := codeOf(err); code != tc.wantErr {
					t.Fatalf("error code = %q, want %q (result=%+v, err=%v)", code, tc.wantErr, result, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error code %q: %v", codeOf(err), err)
			}
			if result != tc.wantResult {
				t.Fatalf("result = %+v, want %+v", result, tc.wantResult)
			}
		})
	}
}
