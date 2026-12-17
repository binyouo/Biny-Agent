package settings

import (
	"errors"
	"fmt"
	"testing"
)

func sampleStats() doc {
	sum := func(saved, before float64) doc {
		return doc{"runs": 4, "beforeTokens": before, "afterTokens": before - saved, "savedTokens": saved}
	}
	with := func(base doc, key string, value any) doc { return put(base, value, key) }
	record := func(id int, command string, saved, before float64, origin any) doc {
		return doc{"optimization": doc{"id": fmt.Sprint("o", id), "command": command, "savedTokens": saved, "beforeTokens": before}, "time": fmt.Sprintf("2026-12-16T0%d:12:00Z", id), "origin": origin}
	}
	days := []any{}
	for i := range 30 {
		saved := []float64{0, 1200, 5400, -900, 8000, 3000, 0, 2400, 11000, 600}[i%10]
		days = append(days, with(sum(saved, max(saved, -saved)*1.4+200), "date", fmt.Sprintf("2026-11-%02d", i+1)))
	}
	return doc{
		"ptc": with(sum(64200, 84200), "runs", 12), "rtk": with(sum(101300, 152300), "runs", 38), "toolCalls": 57, "average": 62.4, "durationCount": 30, "totalDurationMs": 37400, "incompleteSessions": 2, "daily": days,
		"commands": []any{with(sum(54000, 70000), "command", "git diff"), with(sum(32000, 48000), "command", "pnpm test"), with(sum(9000, 21000), "command", "rg -n \"optimization\" src"), with(sum(-600, 900), "command", "ls -la")},
		"recent":   []any{record(1, "git diff --stat HEAD~3", 5400, 7000, doc{"projectId": "p1", "sessionId": "s1", "toolCallId": "t1"}), record(2, "pnpm test -- --run tests/session", 1800, 4000, nil), record(3, "ls -la", -600, 900, nil)},
	}
}

func TestTokensPage(t *testing.T) {
	r := newRig(t, 1240, 820)
	empty := doc{"runs": 0, "beforeTokens": 0, "afterTokens": 0, "savedTokens": 0}
	r.backend.set("toolOptimizationStats", doc{"ptc": empty, "rtk": empty, "toolCalls": 0, "average": 0, "durationCount": 0, "totalDurationMs": 0, "incompleteSessions": 0, "daily": []any{}, "commands": []any{}, "recent": []any{}})
	r.open("Token 节省")
	r.want("暂无节省数据")
	r.shot("tokens-default")
	// 短时间内再次打开不重新统计。
	r.click("通用")
	r.click("Token 节省")
	if calls := r.backend.named("toolOptimizationStats"); len(calls) != 1 || !same(calls[0].args, []any{"all"}) {
		t.Errorf("统计读取不对：%d", len(calls))
	}
}

func TestTokensStats(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("toolOptimizationStats", errors.New("统计进程退出"))
	r.open("Token 节省")
	r.want("统计读取失败：统计进程退出", "—")
	stats := put(sampleStats(), true, "stale")
	r.backend.set("toolOptimizationStats", func(args []any) any {
		if len(args) > 1 && args[3] == true && len(r.backend.named("toolOptimizationStats")) > 2 {
			return sampleStats()
		}
		return stats
	})
	r.click("重新加载")
	if calls := r.backend.named("toolOptimizationStats"); len(calls) != 3 || !same(calls[2].args, []any{"all", nil, nil, true}) {
		t.Errorf("过期的统计应再读取一次：%d", len(calls))
	}
	r.want("压缩率 66.5%", "101.3K", "1,247 ms", "2026-11-04：-900 tokens，-61.6%", "(-66.7%)", "有 2 个会话或项目无法读取")
	r.shot("tokens-data")
	r.backend.hold["toolOptimizationDetail"] = true
	r.click("git diff --stat HEAD~3")
	r.want("正在读取调用…", "会话 s1 · t1")
	r.reply("toolOptimizationDetail", doc{"events": []any{
		doc{"type": "tool_call", "tool": "Bash", "toolCallId": "t1", "args": doc{"command": "git diff --stat HEAD~3 && <b>"}},
		doc{"type": "tool_result", "toolCallId": "t1", "optimization": doc{"id": "o1"}, "result": "3 files changed", "modelResult": "3 files"},
	}}, nil)
	r.want("Bash 参数", "3 files changed", "发给模型的内容", "&& <b>")
	r.shot("tokens-detail")
	r.click("关闭")
	r.wantNo("工具调用详情")
}

func TestCompact(t *testing.T) {
	for value, want := range map[float64]string{0: "0", 999: "999", 1234: "1.2K", 999_960: "1M", -600: "-600", -15_000: "-15K", 2_500_000: "2.5M"} {
		if got := compact(value); got != want {
			t.Errorf("compact(%v) = %s，应为 %s", value, got, want)
		}
	}
}
