package app

import (
	"encoding/json"
	"fmt"
	"strings"
)

// 适配器按行类型发送嵌套数据。保留原始 key 和行数，增量、重排和本地待发送消息才能对齐。
func (r *RowData) UnmarshalJSON(body []byte) error {
	type flat RowData
	var wire struct {
		flat
		User *struct {
			Text, MessageID, Time, Label string
			Inline                       bool
			Attachments                  []Attachment
		}
		Activity *struct {
			Running   bool
			ToolCount int
			Phases    []struct {
				ID, Kind, Verb, Rest, Summary, Revision string
				Live                                    bool
				Tools                                   []struct {
					ActivityItem
					Tool        string
					Permissions []Permission
				}
			}
		}
		Actions *struct {
			Retry, Duration, Time, MessageID string
			Version                          *MessageVersion
			Usage                            []struct{ Label, Value string }
		}
		Status *struct {
			Label      string
			Suppressed bool
		}
		Outcome *struct {
			Text, Retry string
			CanContinue bool
		}
		Task *struct {
			ID, TaskRunID, Title, Status, StatusLabel, Name string
			Permission                                      *Permission
		}
		Compaction *struct {
			Summary     string
			SavedTokens int
		}
		Reply *struct{ Text string }
		Saved *struct {
			Unknown  bool
			Messages []struct {
				Label, Text string
				Attachments []Attachment
			}
		}
		Messages []struct{ Text string }
	}
	if err := json.Unmarshal(body, &wire); err != nil {
		return err
	}
	*r = RowData(wire.flat)
	if u := wire.User; u != nil {
		r.Text, r.MessageID, r.Time, r.Attachments = u.Text, u.MessageID, u.Time, u.Attachments
		r.Inline = u.Inline
		if u.Label != "" {
			r.Delivery = "steer"
		}
	}
	if a := wire.Activity; a != nil {
		r.Live = a.Running
		for _, phase := range a.Phases {
			if phase.Kind == "thinking" {
				r.Items = append(r.Items, ActivityItem{ID: phase.ID, Type: "reasoning", Verb: phase.Verb, Object: firstOf(phase.Summary, phase.Rest), Revision: phase.Revision, Running: phase.Live})
			}
			for _, call := range phase.Tools {
				item := call.ActivityItem
				item.Type = call.Tool
				item.Running = item.Status == "running" || item.Status == "waiting"
				item.Error = item.Status == "failed" || item.Status == "denied" || item.Status == "aborted"
				r.Items = append(r.Items, item)
				r.Approvals = append(r.Approvals, call.Permissions...)
			}
			r.Title = strings.TrimSpace(phase.Verb + " " + phase.Rest)
		}
		if len(a.Phases) > 1 && a.ToolCount > 0 {
			r.Title = fmt.Sprintf("调用了 %d 次工具", a.ToolCount)
		}
		r.Title = firstOf(r.Title, "执行过程")
	}
	if a := wire.Actions; a != nil {
		if a.MessageID != "" {
			r.Version = a.Version
		}
		r.Time, r.Duration, r.MessageID, r.RetryID, r.CanRetry = a.Time, a.Duration, a.MessageID, a.Retry, a.Retry != "" && (a.Version == nil || a.MessageID != "")
		var lines []string
		for _, u := range a.Usage {
			lines = append(lines, u.Label+" "+u.Value)
		}
		r.Tokens = strings.Join(lines, "\n")
	}
	if s := wire.Status; s != nil {
		r.Text, r.Suppressed = s.Label, s.Suppressed
	}
	if o := wire.Outcome; o != nil {
		r.Text, r.Tone, r.MessageID, r.CanRetry, r.CanContinue = o.Text, "warning", o.Retry, o.Retry != "", o.CanContinue
	}
	if t := wire.Task; t != nil {
		r.Title, r.Text, r.Permission = t.Title, strings.TrimSpace(t.Name+" "+t.StatusLabel), t.Permission
		r.TaskID, r.TaskRunID, r.TaskName, r.TaskStatus = t.ID, t.TaskRunID, t.Name, t.Status
	}
	if c := wire.Compaction; c != nil {
		r.Title, r.Text = "上下文已压缩", c.Summary
		if c.SavedTokens > 0 {
			r.Title += fmt.Sprintf(" · 节省 %d tokens", c.SavedTokens)
		}
	}
	if wire.Reply != nil {
		r.Text = wire.Reply.Text
		r.Title = "回复"
	}
	if r.Kind == "empty" {
		r.Text = "本轮没有文字回复"
	}
	if wire.Saved != nil {
		r.Title = "已保存的消息"
		if wire.Saved.Unknown {
			r.Title = "发送状态待确认"
		}
		var lines []string
		for _, m := range wire.Saved.Messages {
			lines = append(lines, strings.TrimSpace(m.Label+" "+m.Text))
			for _, f := range m.Attachments {
				lines = append(lines, f.Name)
			}
		}
		r.Text = strings.Join(lines, "\n")
	}
	if r.Kind == "steering" {
		r.Title = "待处理的补充消息"
		var lines []string
		for _, m := range wire.Messages {
			lines = append(lines, m.Text)
		}
		r.Text = strings.Join(lines, "\n")
	}
	if r.Kind == "versions" && wire.Version != nil {
		r.Text = fmt.Sprintf("版本 %d / %d", wire.Version.Index+1, wire.Version.Count)
	}
	return nil
}

type detailCode struct{ Name, Text string }

// item.detail 的 code 在参数块中是一组字段，在结果块中是一个对象。
func (d *ItemDetail) UnmarshalJSON(body []byte) error {
	type flat ItemDetail
	var wire struct {
		flat
		Blocks []struct {
			Kind, Title, Text, Path, Error, Empty, Output, Query, Running, Saved string
			Truncated                                                            bool
			ExitCode                                                             *int
			Fields                                                               []struct{ Name, Value string }
			Code                                                                 json.RawMessage
			Stdout, Value                                                        detailCode
			Calls                                                                []struct {
				Tool, Status, Error string
				Args, Result        detailCode
			}
			Results []struct{ Title, URL, Snippet string }
		}
	}
	if err := json.Unmarshal(body, &wire); err != nil {
		return err
	}
	*d = ItemDetail(wire.flat)
	for _, b := range wire.Blocks {
		add := func(title, text string) {
			if text != "" {
				d.Sections = append(d.Sections, DetailSection{Title: title, Kind: b.Kind, Text: text, Truncated: b.Truncated})
			}
		}
		switch b.Kind {
		case "parameters":
			for _, field := range b.Fields {
				add(field.Name, field.Value)
			}
			var code []detailCode
			if len(b.Code) > 0 {
				if err := json.Unmarshal(b.Code, &code); err != nil {
					return err
				}
			}
			for _, c := range code {
				add(c.Name, c.Text)
			}
		case "result":
			var code detailCode
			if err := json.Unmarshal(b.Code, &code); err != nil {
				return err
			}
			add("结果", code.Text)
		case "thinking":
			add("思考过程", b.Text)
		case "command":
			title := "命令输出"
			if b.ExitCode != nil {
				title += fmt.Sprintf(" · 退出码 %d", *b.ExitCode)
			}
			add(title, firstOf(b.Output, b.Empty))
		case "script":
			for _, call := range b.Calls {
				add(call.Tool+" · "+call.Status, strings.TrimSpace(strings.Join([]string{call.Args.Text, call.Result.Text, call.Error}, "\n")))
			}
			add("标准输出", b.Stdout.Text)
			add("返回值", b.Value.Text)
			add("说明", firstOf(b.Saved, b.Empty))
		case "search":
			add("搜索", b.Query)
			add("进度", b.Running)
			for _, result := range b.Results {
				add(result.Title, strings.TrimSpace(result.URL+"\n"+result.Snippet))
			}
		case "diff":
			add("文件变更", b.Text)
		case "error":
			add("错误", b.Text)
		default:
			add(firstOf(b.Title, b.Path, "详情"), b.Text)
		}
		add("错误", b.Error)
	}
	return nil
}
