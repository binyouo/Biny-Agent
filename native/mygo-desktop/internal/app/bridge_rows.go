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
			Text, MessageID, Time, Label, Retry string
			Inline                              bool
			Attachments                         []Attachment
		}
		Activity *struct {
			Running       bool
			ToolCount     int
			SummaryAnchor string
			SummaryReady  bool
			Header        ActivityHeader
			Images        []ActivityImages
			Widgets       []string
			WidgetStates  []ActivityItem
			Phases        []struct {
				ID, Kind, Verb, Rest, Summary, Preview, Revision string
				Live, Truncated                                  bool
				Tools                                            []struct {
					ActivityItem
					Tool        string
					Permissions []Permission
				}
			}
		}
		Actions *struct {
			Retry, Duration, Time, MessageID, Model, Memory string
			Version                                         *MessageVersion
			Finish                                          *TurnFinish
			Tools, Skills, UsedMemories                     []string
			Notice                                          bool
			Usage                                           []struct{ Label, Value string }
		}
		Status *struct {
			Label      string
			Orb        string
			Following  bool
			Suppressed bool
		}
		Outcome *struct {
			Text, Retry           string
			CanContinue, Settings bool
		}
		Task *struct {
			ID, TaskRunID, Title, Status, StatusLabel, Name, Color, Recorded, Failure string
			Deferred                                                                  bool
			Permission                                                                *Permission
		}
		Compaction *struct{ Title, Summary string }
		Reply      *struct{ MessageID, Text string }
		Work       *struct {
			WorkID, Title string
			FollowUp      bool
		}
		Project *struct{ ProjectID, Name string }
		Saved   *struct {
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
		r.RetryID = u.Retry
		if u.Label != "" {
			r.Delivery = "steer"
		}
	}
	if a := wire.Activity; a != nil {
		r.Live, r.Images, r.Widgets, r.WidgetStates = a.Running, a.Images, a.Widgets, a.WidgetStates
		r.Header = a.Header
		r.Header.SummaryAnchor, r.Header.SummaryReady = a.SummaryAnchor, a.SummaryReady
		for _, phase := range a.Phases {
			if phase.Kind == "thinking" {
				r.Items = append(r.Items, ActivityItem{ID: phase.ID, Truncated: phase.Truncated, Duration: phase.Rest, Type: "reasoning", Verb: "已思考", Object: firstOf(phase.Preview, phase.Summary), Revision: phase.Revision, Running: phase.Live})
			}
			for _, call := range phase.Tools {
				item := call.ActivityItem
				item.Type = call.Tool
				item.Running = item.Status == "running" || item.Status == "waiting"
				r.Items = append(r.Items, item)
				for _, permission := range call.Permissions {
					permission.Item = item.ID
					r.Approvals = append(r.Approvals, permission)
				}
			}
		}
		r.Title = r.Header.Title
		if r.Title == "" {
			for _, item := range r.Items {
				if item.Type == "reasoning" {
					r.Header.Thinking++
				}
			}
			r.Title = "已思考"
			if a.ToolCount > 0 {
				r.Title = fmt.Sprintf("用了 %d 个工具", a.ToolCount)
			}
		}
	}
	if w := wire.Work; w != nil {
		r.WorkID, r.Title, r.WorkFollowUp = w.WorkID, w.Title, w.FollowUp
	}
	if p := wire.Project; p != nil {
		r.SourceID, r.Title = p.ProjectID, p.Name
	}
	if a := wire.Actions; a != nil {
		if a.MessageID != "" {
			r.Version = a.Version
		}
		r.Time, r.Duration, r.MessageID, r.RetryID, r.CanRetry = a.Time, a.Duration, a.MessageID, a.Retry, a.Retry != "" && (a.Version == nil || a.MessageID != "")
		if a.Model != "" {
			r.Model = a.Model
		}
		r.TurnTools, r.TurnSkills, r.TurnFinish, r.TurnMemory = a.Tools, a.Skills, a.Finish, a.Memory
		r.UsedMemories = a.UsedMemories
		r.Notice = a.Notice
		r.TurnUsage = nil
		var lines []string
		for _, u := range a.Usage {
			r.TurnUsage = append(r.TurnUsage, TurnUsageItem{Label: u.Label, Value: u.Value})
			lines = append(lines, u.Label+" "+u.Value)
		}
		r.Tokens = strings.Join(lines, "\n")
	}
	if s := wire.Status; s != nil {
		r.Text, r.Orb, r.Following, r.Suppressed = s.Label, s.Orb, s.Following, s.Suppressed
	}
	if o := wire.Outcome; o != nil {
		r.Text, r.Tone, r.MessageID, r.CanRetry, r.CanContinue, r.Settings = o.Text, "warning", o.Retry, o.Retry != "", o.CanContinue, o.Settings
	}
	if t := wire.Task; t != nil {
		r.Title, r.Text, r.Permission = t.Title, strings.TrimSpace(t.Name+" "+t.StatusLabel), t.Permission
		r.TaskID, r.TaskRunID, r.TaskName, r.TaskStatus = t.ID, t.TaskRunID, t.Name, t.Status
		r.TaskLabel, r.TaskColor, r.TaskRecorded, r.TaskFailure, r.TaskDeferred = t.StatusLabel, t.Color, t.Recorded, t.Failure, t.Deferred
	}
	if c := wire.Compaction; c != nil {
		r.Title, r.Text = c.Title, c.Summary
	}
	if wire.Reply != nil {
		r.Text = wire.Reply.Text
		r.ReplyTo = wire.Reply.MessageID
	}
	if r.Kind == "empty" {
		r.Text = "本轮没有文字回复"
	}
	if wire.Saved != nil {
		r.Title = "以下消息已保存，但没有发出"
		lines := []string{"不会自动执行，需要时请复制后重新发送。"}
		for _, m := range wire.Saved.Messages {
			lines = append(lines, m.Label, strings.TrimSpace(m.Text))
			for _, f := range m.Attachments {
				lines = append(lines, "附件 "+f.Name+" "+f.Path)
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

type detailCode struct{ Name, Text, Language string }
type scriptCall struct {
	ID, Tool, Icon, Status, Duration, Error string
	Args, Result                            *detailCode
}
type scriptResult struct {
	CallCount                   int
	Calls                       []scriptCall
	Saved, Empty, Status, Error string
	Stdout, Value               *detailCode
}

// item.detail 的 code 在参数块中是一组字段，在结果块中是一个对象。
func (d *ItemDetail) UnmarshalJSON(body []byte) error {
	type flat ItemDetail
	var wire struct {
		flat
		Blocks []struct {
			detailDiff
			Kind, Title, Text, Path, Language, Error, Empty, Output, Query, Saved, Count, Provider, Status, Command string
			Failed, Done                                                                                            bool
			Running                                                                                                 json.RawMessage
			Truncated                                                                                               bool
			ExitCode                                                                                                *int
			Fields                                                                                                  []struct{ Name, Value string }
			Code                                                                                                    json.RawMessage
			CallCount                                                                                               int
			Calls                                                                                                   []scriptCall
			Stdout, Value                                                                                           *detailCode
			Results                                                                                                 []struct{ Title, URL, Snippet string }
		}
	}
	if err := json.Unmarshal(body, &wire); err != nil {
		return err
	}
	*d = ItemDetail(wire.flat)
	for _, b := range wire.Blocks {
		add := func(title, text string) {
			if text != "" {
				d.Sections = append(d.Sections, DetailSection{Title: title, Kind: b.Kind, Text: text, Truncated: b.Truncated, Status: b.Status})
			}
		}
		addCode := func(title, text, language string) {
			if text != "" {
				d.Sections = append(d.Sections, DetailSection{Title: title, Kind: b.Kind, Text: text, Language: language, Truncated: b.Truncated, Status: b.Status})
			}
		}
		switch b.Kind {
		case "parameters":
			for _, field := range b.Fields {
				d.Sections = append(d.Sections, DetailSection{Kind: "parameters", Title: field.Name, Text: field.Value, Scalar: true})
			}
			var code []detailCode
			if len(b.Code) > 0 {
				if err := json.Unmarshal(b.Code, &code); err != nil {
					return err
				}
			}
			if len(b.Fields)+len(code) == 0 {
				d.Sections = append(d.Sections, DetailSection{Kind: "parameters", Text: "无参数", Scalar: true})
			}
			for _, c := range code {
				addCode(c.Name, c.Text, c.Language)
			}
		case "result":
			var code detailCode
			if err := json.Unmarshal(b.Code, &code); err != nil {
				return err
			}
			if b.Failed {
				addCode("错误", code.Text, code.Language)
			} else {
				addCode("结果", code.Text, code.Language)
			}
		case "thinking":
			add("思考过程", b.Text)
		case "command":
			title := "命令输出"
			if b.ExitCode != nil {
				title += fmt.Sprintf(" · 退出码 %d", *b.ExitCode)
			}
			d.Sections = append(d.Sections, DetailSection{Kind: b.Kind, Title: title, Text: firstOf(b.Output, b.Empty), Truncated: b.Truncated, Status: b.Status, Command: b.Command, Running: string(b.Running) == "true"})
		case "script":
			d.Sections = append(d.Sections, DetailSection{Kind: b.Kind, Script: &scriptResult{
				CallCount: b.CallCount, Calls: b.Calls, Saved: b.Saved, Empty: b.Empty, Status: b.Status, Error: b.Error, Stdout: b.Stdout, Value: b.Value,
			}})
			continue
		case "search":
			about := []string{firstOf(b.Provider, "搜索")}
			if len(b.Results) > 0 || b.Done {
				about = append(about, fmt.Sprintf("%d 条结果", len(b.Results)))
			}
			if b.Query != "" {
				d.Sections = append(d.Sections, DetailSection{Kind: "search", Title: strings.Join(about, " · "), Query: b.Query})
			}
			if len(b.Running) > 0 {
				var progress string
				if err := json.Unmarshal(b.Running, &progress); err != nil {
					return err
				}
				add("进度", progress)
			}
			for _, result := range b.Results {
				if browserLink(result.URL) {
					d.Sections = append(d.Sections, DetailSection{Kind: "search", Title: firstOf(result.Title, result.URL), Target: result.URL, Text: result.Snippet})
				} else {
					add(result.Title, strings.TrimSpace(result.URL+"\n"+result.Snippet))
				}
			}
			if b.Done && len(b.Results) == 0 {
				d.Sections = append(d.Sections, DetailSection{Kind: "note", Text: "没有找到搜索结果"})
			}
		case "file":
			d.Sections = append(d.Sections, DetailSection{Kind: "file", Target: b.Path, Language: b.Language, Title: strings.TrimSpace(firstOf(b.Path, "文件内容") + " " + b.Count), Text: b.Text})
		case "executed":
			addCode("实际执行命令", b.Text, "bash")
		case "diff":
			d.Sections = append(d.Sections, DetailSection{Kind: b.Kind, Title: "文件变更", Text: b.Text, Diff: &b.detailDiff})
		case "markdown":
			d.Sections = append(d.Sections, DetailSection{Kind: "markdown", Title: firstOf(b.Title, "说明"), Text: b.Text})
		case "error":
			add("错误", b.Text)
		default:
			add(firstOf(b.Title, b.Path, "详情"), b.Text)
		}
		if b.Error != "" {
			d.Sections = append(d.Sections, DetailSection{Title: "错误", Kind: "error", Text: b.Error})
		}
	}
	return nil
}
