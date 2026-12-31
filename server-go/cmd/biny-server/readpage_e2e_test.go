package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/readpage/readpagetest"
)

func readPageFixtureDir(t *testing.T) string {
	t.Helper()
	return filepath.Join("..", "..", "..", "tests", "fixtures", "go-contract", "read-page")
}

func e2eCanonicalTempDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", dir, err)
	}
	return real
}

func TestE2EReadPage(t *testing.T) {
	c := startServer(t)
	hello := decodeResult[struct {
		Methods   []string       `json:"methods"`
		Revisions map[string]int `json:"revisions"`
	}](t, c.hello("h1"))
	if hello.Revisions["read.page"] != 1 {
		t.Fatalf("revisions = %v, want read.page:1", hello.Revisions)
	}
	found := false
	for _, methodName := range hello.Methods {
		if methodName == "read.page" {
			found = true
		}
	}
	if !found {
		t.Fatalf("methods %v do not include read.page", hello.Methods)
	}

	cases, err := readpagetest.LoadDir(readPageFixtureDir(t))
	if err != nil {
		t.Fatalf("load read-page fixtures: %v", err)
	}
	if len(cases) == 0 {
		t.Fatal("read-page fixture directory is empty")
	}
	probeBase := e2eCanonicalTempDir(t)
	var skipped []string
	ran := 0
	for _, contract := range cases {
		if contract.Change != nil {
			skipped = append(skipped, contract.Name+" (change: real binary cannot inject mid-read action)")
			continue
		}
		unmet, err := readpagetest.UnmetRequirement(probeBase, contract.Requires)
		if err != nil {
			t.Fatal(err)
		}
		if unmet != "" {
			skipped = append(skipped, contract.Name+" (requires "+unmet+")")
			continue
		}
		base := e2eCanonicalTempDir(t)
		prepared, err := readpagetest.Prepare(base, contract)
		if err != nil {
			t.Fatalf("%s: prepare fixture: %v", contract.Name, err)
		}
		id := "rp-" + contract.Name
		c.sendRawRequest(id, "read.page", prepared.ParamsRaw)
		resp := c.read(10 * time.Second)
		if contract.GoError != "" {
			requireError(t, resp, id, contract.GoError)
			ran++
			continue
		}
		if contract.Expected.Error != nil {
			t.Fatalf("%s: fixture expects a TypeScript error without goError", contract.Name)
		}
		if !resp.OK {
			t.Fatalf("%s failed: %+v", contract.Name, resp.Error)
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(resp.Result, &fields); err != nil {
			t.Fatalf("%s: decode result: %v", contract.Name, err)
		}
		keys := make([]string, 0, len(fields))
		for key := range fields {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if fmt.Sprint(keys) != fmt.Sprint([]string{"content", "hasMore", "lines"}) {
			t.Fatalf("%s: result keys = %v", contract.Name, keys)
		}
		var result struct {
			Content string `json:"content"`
			Lines   int    `json:"lines"`
			HasMore bool   `json:"hasMore"`
		}
		if err := json.Unmarshal(resp.Result, &result); err != nil {
			t.Fatalf("%s: decode result fields: %v", contract.Name, err)
		}
		if result.Lines != contract.Expected.Lines || result.HasMore != contract.Expected.HasMore {
			t.Fatalf("%s: lines=%d hasMore=%v, want lines=%d hasMore=%v",
				contract.Name, result.Lines, result.HasMore, contract.Expected.Lines, contract.Expected.HasMore)
		}
		if contract.Expected.Content != nil {
			if result.Content != *contract.Expected.Content {
				t.Fatalf("%s: content mismatch: got %d bytes, want %d bytes", contract.Name, len(result.Content), len(*contract.Expected.Content))
			}
		} else {
			if contract.Expected.ContentBytes == nil || contract.Expected.ContentSHA256 == nil {
				t.Fatalf("%s: fixture expected has neither content nor contentBytes/contentSha256", contract.Name)
			}
			if len(result.Content) != *contract.Expected.ContentBytes {
				t.Fatalf("%s: content bytes = %d, want %d", contract.Name, len(result.Content), *contract.Expected.ContentBytes)
			}
			sum := sha256.Sum256([]byte(result.Content))
			if got := hex.EncodeToString(sum[:]); got != *contract.Expected.ContentSHA256 {
				t.Fatalf("%s: content sha256 = %s, want %s", contract.Name, got, *contract.Expected.ContentSHA256)
			}
		}
		ran++
	}
	t.Logf("e2e read-page fixtures: ran=%d skipped=%d", ran, len(skipped))
	for _, name := range skipped {
		t.Logf("skipped: %s", name)
	}
	c.shutdown()
}

func TestE2EReadPageCancelAndDeadline(t *testing.T) {
	dir := e2eCanonicalTempDir(t)
	path := filepath.Join(dir, "large.txt")
	line := []byte("0123456789abcde\n")
	const lineCount = 4_194_304 // 64 MiB, exactly at MaxFileBytes
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	buffer := make([]byte, 0, len(line)*4096)
	for i := 0; i < lineCount; i++ {
		buffer = append(buffer, line...)
		if len(buffer) >= 64*1024 {
			if _, err := file.Write(buffer); err != nil {
				file.Close()
				t.Fatal(err)
			}
			buffer = buffer[:0]
		}
	}
	if len(buffer) > 0 {
		if _, err := file.Write(buffer); err != nil {
			file.Close()
			t.Fatal(err)
		}
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	pathJSON, err := json.Marshal(path)
	if err != nil {
		t.Fatal(err)
	}
	params := []byte(`{"path":` + string(pathJSON) + `,"startLine":4194304,"lineCount":1}`)

	c := startServer(t)
	c.hello("h1")

	c.sendRawRequest("rp-cancel", "read.page", params)
	c.send(map[string]any{"id": "rp-cancel-op", "method": "cancel", "params": map[string]any{"targetId": "rp-cancel"}})
	responses := map[string]wireResponse{}
	for range 2 {
		resp := c.read(10 * time.Second)
		responses[resp.ID] = resp
	}
	cancelResp := responses["rp-cancel-op"]
	if !cancelResp.OK {
		t.Fatalf("cancel failed: %+v", cancelResp.Error)
	}
	var cancelResult struct {
		Cancelled bool `json:"cancelled"`
	}
	if err := json.Unmarshal(cancelResp.Result, &cancelResult); err != nil || !cancelResult.Cancelled {
		t.Fatalf("cancel result = %s err=%v, want cancelled:true", cancelResp.Result, err)
	}
	requireError(t, responses["rp-cancel"], "rp-cancel", "cancelled")

	c.sendRawRequestDeadline("rp-deadline", "read.page", params, 1)
	requireError(t, c.read(10*time.Second), "rp-deadline", "deadline_exceeded")

	c.send(map[string]any{"id": "ping-after-read-page", "method": "ping"})
	if pong := decodeResult[struct {
		Pong bool `json:"pong"`
	}](t, c.read(3*time.Second)); !pong.Pong {
		t.Fatal("server did not keep serving after read.page cancel/deadline")
	}
	c.shutdown()
}
