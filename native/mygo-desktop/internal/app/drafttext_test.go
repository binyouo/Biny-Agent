package app

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"
)

const fileURI = "biny://file/p1/src/a.ts"

func TestDraftReferencesFollowEdits(t *testing.T) {
	ref := reference{Kind: "file", Label: "a.ts", URI: fileURI}
	draft, caret, ok := insertReference(draftText{Value: "看 @a 这里"}, 2, 4, ref)
	if !ok || draft.Value != "看 @a.ts 这里" || caret != 7 || draft.materialize() != "看 @[a.ts]("+fileURI+") 这里" {
		t.Fatalf("插入不正确：%+v 光标 %d", draft, caret)
	}
	// 在前面输入，引用整体后移；改动引用本身，它变回普通文字。
	moved := draftText{"请看 @a.ts 这里", carry(draft, "请看 @a.ts 这里")}
	if got := moved.materialize(); got != "请看 @[a.ts]("+fileURI+") 这里" {
		t.Fatalf("前面输入后引用丢失：%q", got)
	}
	broken := draftText{"看 @a.t 这里", carry(draft, "看 @a.t 这里")}
	if broken.materialize() != broken.Value {
		t.Fatalf("改动后的引用仍被当作引用：%q", broken.materialize())
	}
	// 指向不同内容的同名引用要能区分，恢复草稿后得到同样的内容。
	second, _, _ := insertReference(draft, 7, 7, reference{Kind: "file", Label: "a.ts", URI: "biny://file/p1/lib/a.ts"})
	if second.Tokens[1].Label != "a.ts 2" {
		t.Fatalf("同名引用没有区分：%+v", second.Tokens)
	}
	if restored := normalize(second.materialize(), nil); restored.materialize() != second.materialize() || restored.Value != second.Value {
		t.Fatalf("恢复后内容变了：%q → %q", second.materialize(), restored.materialize())
	}
	if _, _, ok := insertReference(draftText{}, 0, 0, reference{Label: "x", URI: "https://example.com"}); ok {
		t.Fatal("只能插入 biny:// 引用")
	}
}

func TestFindMention(t *testing.T) {
	for _, c := range []struct {
		text    string
		at      int
		ok      bool
		mention mention
	}{
		{"@", 1, true, mention{End: 1}},
		{"看 @src/a", 8, true, mention{Start: 2, End: 8, Query: "src/a"}},
		{"@文件：a", 5, true, mention{End: 5, Query: "a", Kind: "file"}},
		{"@FILE:a", 7, true, mention{End: 7, Query: "a", Kind: "file"}},
		{"@xyz:a", 6, true, mention{End: 6, Query: "a", Unknown: "xyz"}},
		{"mail@x", 6, false, mention{}},
		{"@a b", 4, false, mention{}},
		{"@[a](biny://", 3, false, mention{}},
	} {
		if got, ok := findMention(draftText{Value: c.text}, c.at, c.at); ok != c.ok || got != c.mention {
			t.Errorf("%q@%d = %+v %v，应为 %+v %v", c.text, c.at, got, ok, c.mention, c.ok)
		}
	}
	if kinds := suggestKinds("任"); !reflect.DeepEqual(kinds, []string{"task"}) {
		t.Errorf("种类建议不正确：%v", kinds)
	}
}

func TestSlashCommands(t *testing.T) {
	if from, to, query, ok := findSlash("先 /comp 再说", 5, 5); !ok || from != 2 || to != 7 || query != "co" {
		t.Errorf("命令位置不正确：%d %d %q %v", from, to, query, ok)
	}
	if _, _, _, ok := findSlash("src/app", 7, 7); ok {
		t.Error("路径里的斜杠不是命令")
	}
	items := slashItems([]catalogSkill{{Name: "Review", Description: "审查"}, {Name: "review", Description: "重复"}})
	if found := filterSlash(items, "REVIEW"); len(found) != 2 || found[0].Text != "/review" || found[1].Text != "/skills:Review" {
		t.Errorf("筛选不正确：%v", found)
	}
	for text, want := range map[string]string{"/goal 写完": "/goal", "/goalx": "", "看 /goal": "", "/compact": "/compact"} {
		if got := commandOf(text); got != want {
			t.Errorf("commandOf(%q) = %q", text, got)
		}
	}
	for text, want := range map[string]bool{"/memories off": true, "/goal": true, "/goal pause": true, "/goal 写完": false, "/goal set 写完": false, "/review": false} {
		if commandNeedsNoModel(text) != want {
			t.Errorf("commandNeedsNoModel(%q) 应为 %v", text, want)
		}
	}
}

func TestCapabilitySelection(t *testing.T) {
	all := []string{"Bash", "Read", "Edit"}
	for text, want := range map[string]string{`"auto"`: `"auto"`, `"all"`: `"all"`, `"none"`: `[]`, `["Bash"]`: `["Bash"]`} {
		var value capability
		if err := json.Unmarshal([]byte(text), &value); err != nil {
			t.Fatal(err)
		}
		if body, _ := json.Marshal(value); string(body) != want {
			t.Errorf("%s 写回成了 %s", text, body)
		}
	}
	picked := capability{}.toggle("Read", all).toggle("Bash", all).toggle("Read", all)
	if picked.has("Read") || !picked.has("Bash") || picked.groupState([]string{"Bash"}) != "all" || picked.groupState(all) == "all" {
		t.Errorf("逐项切换不正确：%+v", picked)
	}
}

func TestBackgroundPresentation(t *testing.T) {
	start := time.Date(2026, 12, 17, 9, 0, 0, 0, time.UTC)
	code := 1
	done := start.Add(90 * time.Second)
	processes := []Process{
		{ID: "old", State: "failed", StartedAt: start, ExitedAt: &done, ExitCode: &code},
		{ID: "new", State: "exited", StartedAt: start.Add(time.Hour), ExitedAt: &done},
		{ID: "run", State: "running", StartedAt: start.Add(-time.Hour)},
	}
	sorted := sortProcesses(processes)
	if sorted[0].ID != "run" || sorted[1].ID != "new" {
		t.Errorf("排序不正确：%v", sorted)
	}
	if label, _, _ := backgroundSummary(processes); label != "1 个后台任务运行中" {
		t.Error(label)
	}
	if label, _, _ := backgroundSummary(processes[:2]); label != "1 个后台任务失败" {
		t.Error(label)
	}
	if got := processes[0].status() + " " + processes[0].duration(start); got != "失败 (退出码 1) 1m 30s" {
		t.Error(got)
	}
	for seconds, want := range map[int]string{5: "5s", 120: "2m", 3600: "1h", 3720: "1h 2m"} {
		if got := (Process{StartedAt: start}).duration(start.Add(time.Duration(seconds) * time.Second)); got != want {
			t.Errorf("%d 秒显示为 %q", seconds, got)
		}
	}
}

func TestErrorSummaryDropsStack(t *testing.T) {
	if got := errorSummary("请求失败\n请求失败\n状态 500\n    at run (file.ts:1)\n密文"); got != "请求失败\n状态 500" {
		t.Errorf("%q", got)
	}
}
