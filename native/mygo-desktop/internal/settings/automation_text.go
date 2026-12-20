package settings

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type schedule struct {
	Cron       string   `json:"cron,omitempty"`
	Timezone   string   `json:"timezone,omitempty"`
	IntervalMs float64  `json:"intervalMs,omitempty"`
	At         string   `json:"at,omitempty"`
	JitterMs   *float64 `json:"jitterMs,omitempty"`
}

type automationRun struct{ FireID, Status, ScheduledAt, Error string }

type automation struct {
	ProjectID, ProjectName, AutomationID, Name, TriggerType, Prompt, SessionID, Status, NextFireAt, LastFireAt string
	Schedule                                                                                                   schedule
	Runs                                                                                                       []automationRun
}

func (a automation) key() string { return a.ProjectID + ":" + a.AutomationID }

// automationDraft 是编辑表单的内容。when 为 daily、weekdays、interval、once 或 cron。
type automationDraft struct{ prompt, name, when, clock, every, unit, at, cron string }

var unitLengths = []struct {
	unit, label string
	ms          float64
}{{"days", "天", 86_400_000}, {"hours", "小时", 3_600_000}, {"minutes", "分钟", 60_000}, {"seconds", "秒", 1000}, {"milliseconds", "毫秒", 1}}

func unitOf(ms float64) (unit, label string, length float64) {
	for _, item := range unitLengths {
		if math.Mod(ms, item.ms) == 0 {
			return item.unit, item.label, item.ms
		}
	}
	return "milliseconds", "毫秒", 1
}

var simpleCronPattern = regexp.MustCompile(`^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$`)

// simpleCron 认出能用「每天」「工作日」表示的表达式，其余保留原样。
func simpleCron(cron string) (when, clock string, ok bool) {
	match := simpleCronPattern.FindStringSubmatch(strings.TrimSpace(cron))
	if match == nil {
		return "", "", false
	}
	minute, _ := strconv.Atoi(match[1])
	hour, _ := strconv.Atoi(match[2])
	if minute > 59 || hour > 23 {
		return "", "", false
	}
	when = "daily"
	if match[3] != "*" {
		when = "weekdays"
	}
	return when, fmt.Sprintf("%02d:%02d", hour, minute), true
}

func clockText(at time.Time) string {
	text := at.Format("15:04")
	if at.Second() != 0 || at.Nanosecond() != 0 {
		text = at.Format("15:04:05.999")
	}
	return text
}

func localDateTime(iso string) string {
	at, err := time.Parse(time.RFC3339, iso)
	if err != nil {
		return ""
	}
	return at.Local().Format(time.DateOnly) + " " + clockText(at.Local())
}

func newAutomationDraft() automationDraft {
	return automationDraft{when: "daily", clock: "09:00", every: "1", unit: "hours", cron: "0 9 * * *"}
}

func draftOfAutomation(a automation) automationDraft {
	d := newAutomationDraft()
	d.prompt, d.name = a.Prompt, a.Name
	switch a.TriggerType {
	case "cron":
		if when, clock, ok := simpleCron(a.Schedule.Cron); ok {
			d.when, d.clock = when, clock
		} else {
			d.when, d.cron = "cron", a.Schedule.Cron
		}
	case "once":
		d.when, d.at = "once", localDateTime(a.Schedule.At)
	default:
		ms := a.Schedule.IntervalMs
		if ms == 0 {
			ms = 3_600_000
		}
		unit, _, length := unitOf(ms)
		d.when, d.unit, d.every = "interval", unit, formatNumber(ms/length)
	}
	return d
}

// draftError 指出表单里填错的字段。
type draftError struct{ field, message string }

func (e *draftError) Error() string { return e.message }

var (
	clockPattern    = regexp.MustCompile(`^\d{1,2}:\d{2}$`)
	digitsPattern   = regexp.MustCompile(`^\d+$`)
	dateTimeLayouts = []string{"2006-1-2 15:04", "2006-1-2 15:04:05", "2006-1-2 15:04:05.999"}
)

// input 校验表单并转成创建或更新参数。original 为编辑前的任务，时间没改时原样沿用，保住时区、抖动和夏令时回拨时的确切时刻。
func (d automationDraft) input(original *automation, session string, now time.Time) (doc, error) {
	prompt := strings.TrimSpace(d.prompt)
	if prompt == "" {
		return nil, &draftError{"prompt", "请填写要做什么"}
	}
	template := doc{"prompt": prompt}
	if session != "" {
		template["sessionId"] = session
	}
	build := func(trigger string, when schedule) (doc, error) {
		return doc{"name": d.title(prompt), "triggerType": trigger, "schedule": when, "executionTemplate": template}, nil
	}
	timezone := ""
	if original != nil {
		before, after := draftOfAutomation(*original), d
		before.prompt, before.name, after.prompt, after.name = "", "", "", ""
		if before == after && original.TriggerType != "interval" && original.TriggerType != "heartbeat" {
			return build(original.TriggerType, original.Schedule)
		}
		timezone = original.Schedule.Timezone
	}
	bad := func(message string) (doc, error) { return nil, &draftError{"when", message} }
	switch d.when {
	case "daily", "weekdays":
		at, err := time.Parse("15:04", strings.TrimSpace(d.clock))
		if err != nil || !clockPattern.MatchString(strings.TrimSpace(d.clock)) {
			return bad("请输入时间，如 09:00")
		}
		days := "*"
		if d.when == "weekdays" {
			days = "1-5"
		}
		return build("cron", schedule{Cron: fmt.Sprintf("%d %d * * %s", at.Minute(), at.Hour(), days), Timezone: timezone})
	case "interval":
		text := strings.TrimSpace(d.every)
		every, err := strconv.ParseFloat(text, 64)
		if err != nil || !digitsPattern.MatchString(text) || every < 1 {
			return bad("请输入整数")
		}
		length := 1.0
		for _, item := range unitLengths {
			if item.unit == d.unit {
				length = item.ms
			}
		}
		next := schedule{IntervalMs: every * length}
		if next.IntervalMs < 60_000 {
			return bad("间隔至少为 1 分钟")
		}
		if next.IntervalMs > 8.64e15-float64(now.UnixMilli()) || next.IntervalMs > 1<<53-1 {
			return bad("间隔太长")
		}
		trigger := "interval"
		if original != nil {
			next.JitterMs = original.Schedule.JitterMs
			if original.TriggerType == "heartbeat" {
				trigger = "heartbeat"
			}
		}
		return build(trigger, next)
	case "once":
		text := strings.Replace(strings.TrimSpace(d.at), "T", " ", 1)
		var at time.Time
		err := errors.New("")
		for _, layout := range dateTimeLayouts {
			if at, err = time.ParseInLocation(layout, text, time.Local); err == nil {
				// 夏令时跳过的时刻会被自动挪动，这里拒绝。
				if date, clock, _ := strings.Cut(text, " "); !strings.HasPrefix(clockText(at), leadingZero(clock)[:5]) || at.Format("2006-1-2") != trimZeros(date) {
					err = errors.New("")
				}
				break
			}
		}
		if err != nil {
			return bad("请输入日期和时间，如 2026-12-04 09:00")
		}
		if !at.After(now) {
			return bad("这个时间已经过了")
		}
		return build("once", schedule{At: at.UTC().Format("2006-01-02T15:04:05.000Z")})
	}
	parts := strings.Fields(d.cron)
	if len(parts) < 5 || len(parts) > 7 {
		return bad("Cron 表达式需要 5 至 7 段，可选秒和年")
	}
	return build("cron", schedule{Cron: strings.Join(parts, " "), Timezone: timezone})
}

func leadingZero(clock string) string {
	if strings.Index(clock, ":") == 1 {
		return "0" + clock
	}
	return clock
}

func trimZeros(date string) string {
	parts := strings.Split(date, "-")
	for i := range parts {
		parts[i] = strings.TrimLeft(parts[i], "0")
	}
	return strings.Join(parts, "-")
}

// title 是任务名称，没有填写时取第一行开头。
func (d automationDraft) title(prompt string) string {
	if name := strings.TrimSpace(d.name); name != "" {
		return name
	}
	first, _, _ := strings.Cut(prompt, "\n")
	line := []rune(strings.TrimSpace(first))
	if len(line) <= 24 {
		return string(line)
	}
	return string(line[:24]) + "…"
}

// roughly 是「大约 2 小时」这类粗略的时长。
func roughly(span time.Duration) string {
	minutes := math.Round(math.Abs(span.Minutes()))
	switch {
	case minutes < 1:
		return "不到 1 分钟"
	case minutes < 60:
		return fmt.Sprintf("%.0f 分钟", minutes)
	}
	if hours := math.Round(minutes / 60); hours < 24 {
		return fmt.Sprintf("大约 %.0f 小时", hours)
	}
	return fmt.Sprintf("%.0f 天", math.Round(math.Round(minutes/60)/24))
}

func (a automation) scheduleText() string {
	switch a.TriggerType {
	case "cron":
		if when, clock, ok := simpleCron(a.Schedule.Cron); ok {
			if when == "daily" {
				return "每天 " + clock
			}
			return "工作日 " + clock
		}
		return a.Schedule.Cron
	case "once":
		at, err := time.Parse(time.RFC3339, a.Schedule.At)
		if err != nil {
			return "执行一次"
		}
		return "于 " + at.Local().Format("1月2日 ") + clockText(at.Local()) + " 执行一次"
	}
	_, label, length := unitOf(a.Schedule.IntervalMs)
	return "每 " + formatNumber(a.Schedule.IntervalMs/length) + " " + label
}

func (a automation) nextText(now time.Time) string {
	if text, ok := map[string]string{"paused": "已停用", "completed": "已完成", "expired": "已过期", "failed": "连续失败，已停止"}[a.Status]; ok {
		return text
	}
	at, err := time.Parse(time.RFC3339, a.NextFireAt)
	if err != nil {
		return ""
	}
	if wait := at.Sub(now); wait > 30*time.Second {
		return roughly(wait) + "后运行"
	}
	return "即将运行"
}

func (a automation) lastText(now time.Time) string {
	last := a.LastFireAt
	if last == "" && len(a.Runs) > 0 {
		last = a.Runs[0].ScheduledAt
	}
	at, err := time.Parse(time.RFC3339, last)
	if err != nil {
		return "尚未运行"
	}
	return "上次运行于 " + roughly(now.Sub(at)) + "前"
}

// notice 说明最近一次运行里需要留意的情况，正常完成时为空。
func (a automation) notice() (text string, failed bool) {
	if len(a.Runs) == 0 || a.Runs[0].Status == "completed" {
		return "", false
	}
	run := a.Runs[0]
	if run.Status == "failed" && run.Error != "" {
		return run.Error, true
	}
	return fireState(run.Status), run.Status == "failed"
}

func fireState(status string) string {
	if text, ok := map[string]string{"pending": "等待运行", "deferred": "对话正忙，稍后运行", "running": "运行中…", "completed": "已完成", "failed": "失败", "needs_approval": "等待确认"}[status]; ok {
		return text
	}
	return status
}

func runFeedback(status string) string {
	switch status {
	case "failed":
		return "运行失败"
	case "deferred":
		return "已延后，稍后运行"
	case "running":
		return "已开始运行"
	case "pending", "completed", "needs_approval":
		return fireState(status)
	}
	return "已提交运行请求"
}
