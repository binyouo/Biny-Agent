package sessionsummary

import (
	"bufio"
	"encoding/json"
	"os"
	"testing"

	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

func TestPublicMessageFixtures(t *testing.T) {
	file, err := os.Open("testdata/public-user.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	count := 0
	for scanner.Scan() {
		var entry []string
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			t.Fatal(err)
		}
		if len(entry) != 3 {
			t.Fatalf("fixture entry has %d fields", len(entry))
		}
		count++
		if got := PublicUserMessage(entry[0]); got != entry[1] {
			t.Errorf("PublicUserMessage(%q) = %q, want %q", entry[0], got, entry[1])
		}
		if got := sessioncore.PublicAssistantMessage(entry[0]); got != entry[2] {
			t.Errorf("PublicAssistantMessage(%q) = %q, want %q", entry[0], got, entry[2])
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if count < 100 {
		t.Fatalf("only %d fixtures", count)
	}
}
