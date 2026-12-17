package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBrowserScreenshotOwnsTemporaryFiles(t *testing.T) {
	for _, blocked := range []bool{false, true} {
		root := t.TempDir()
		t.Setenv("TMPDIR", root)
		sentinel := filepath.Join(root, "not-an-upload")
		if err := os.WriteFile(sentinel, []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
		r := chatting(t, func(s *SessionState) { s.ExternalAgent = blocked })
		r.backend.results["attachment.add"] = Attachment{Name: "capture.png", Path: ".biny/capture.png", MimeType: "image/png"}
		r.store.panels.AttachImage([]byte("fixture"))
		r.settle()
		calls := r.backend.named("attachment.add")
		if blocked {
			if len(calls) != 0 {
				t.Fatal("blocked capture reached backend")
			}
		} else {
			if len(calls) != 1 || len(r.store.currentComposer().files.Peek()) != 1 {
				t.Fatal("capture missing from draft")
			}
			source := calls[0].Params["path"].(string)
			if filepath.Dir(filepath.Dir(source)) != root || calls[0].Params["consume"] != true {
				t.Fatalf("unexpected temporary path %q", source)
			}
		}
		entries, err := os.ReadDir(root)
		if err != nil || len(entries) != 1 || entries[0].Name() != filepath.Base(sentinel) {
			t.Fatalf("unrelated temporary files changed: %v %v", entries, err)
		}
	}
}
