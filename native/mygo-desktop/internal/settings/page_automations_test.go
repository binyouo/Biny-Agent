package settings

import (
	"errors"
	"testing"
	"time"
)

func automationRig(t *testing.T) *rig {
	r := newRig(t, 1240, 820)
	at := func(hours float64) string {
		return time.Now().Add(time.Duration(hours * float64(time.Hour))).UTC().Format(time.RFC3339)
	}
	r.backend.set("automationOverview", doc{"failures": []any{doc{"projectId": "p2", "projectName": "旧项目", "error": "工作区不存在"}}, "items": []any{
		doc{"projectId": "personal", "projectName": "个人助手", "automationId": checkInID, "name": "主动问候", "triggerType": "cron", "schedule": doc{"cron": "30 9,13,17,21 * * *"}, "prompt": "看看", "status": "active", "nextFireAt": at(2.2), "lastFireAt": at(-2), "runs": []any{doc{"fireId": "f1", "status": "completed", "scheduledAt": at(-2)}}},
		doc{"projectId": "p1", "projectName": "示例项目", "automationId": "a2", "name": "每天早上总结未读邮件", "triggerType": "cron", "schedule": doc{"cron": "0 9 * * 1-5", "timezone": "Asia/Shanghai"}, "prompt": "总结我的未读邮件", "sessionId": "s1", "status": "active", "nextFireAt": at(9), "lastFireAt": at(-15), "runs": []any{doc{"fireId": "f2", "status": "failed", "scheduledAt": at(-15), "error": "模型请求超时"}}},
		doc{"projectId": "p1", "projectName": "示例项目", "automationId": "a3", "name": "检查依赖更新", "triggerType": "interval", "schedule": doc{"intervalMs": 7_200_000, "jitterMs": 500}, "prompt": "检查依赖", "status": "paused", "runs": []any{}},
	}})
	r.backend.set("runtimeMutation", doc{"status": "running"})
	return r
}

func TestAutomationsPage(t *testing.T) {
	r := automationRig(t)
	r.open("定时任务")
	r.want("旧项目：工作区不存在", "工作日 09:00 · 大约 9 小时后运行 · 上次运行于 大约 15 小时前 · 示例项目", "模型请求超时", "每 2 小时 · 已停用 · 尚未运行")
	r.click("最近运行")
	r.want("大约 2 小时前 · 已完成")
	r.shot("automations-list")
	r.clickIn("每天早上总结未读邮件", "立即运行")
	if args := r.last("runtimeMutation"); args[0] != "p1" || args[1] != "automation.run" || str(args[2], "automationId") != "a2" {
		t.Errorf("运行参数不对：%v", args)
	}
	r.want("已开始运行")
	r.clickIn("检查依赖更新", "启用")
	if args := r.last("runtimeMutation"); args[1] != "automation.resume" {
		t.Errorf("启用参数不对：%v", args)
	}
	r.clickIn("主动问候", "停用")
	if args := r.last("personalSetCheckIn"); args[0] != false {
		t.Errorf("主动问候应走个人助手的开关：%v", args)
	}
	r.clickIn("检查依赖更新", "删除")
	r.want("删除这个定时任务？")
	r.backend.set("runtimeMutation", errors.New("任务正在运行"))
	r.clickIn("删除这个定时任务？", "删除")
	r.want("任务正在运行")
	if args := r.last("runtimeMutation"); args[1] != "automation.delete" || str(args[2], "automationId") != "a3" {
		t.Errorf("删除参数不对：%v", args)
	}
}

func TestAutomationCreate(t *testing.T) {
	r := automationRig(t)
	r.open("定时任务")
	r.click("新建任务")
	r.shot("automations-new")
	r.enter("要做什么", "总结我的收件箱")
	r.enter("时刻", "9点")
	r.click("保存任务")
	r.want("请输入时间，如 09:00")
	r.enter("时刻", "8:05")
	r.backend.set("personalMain", doc{"projectId": "personal", "sessionId": "m"})
	r.backend.set("runtimeMutation", errors.New("写入失败"))
	r.click("保存任务")
	r.want("写入失败", "新建定时任务")
	r.backend.set("runtimeMutation", doc{})
	r.click("保存任务")
	args := r.last("runtimeMutation")
	if args[0] != "personal" || args[1] != "automation.create" || str(args[2], "schedule", "cron") != "5 8 * * *" || str(args[2], "name") != "总结我的收件箱" || has(args[2], "executionTemplate", "sessionId") {
		t.Errorf("新建参数不对：%v", args)
	}
	r.wantNo("新建定时任务")
}

func TestAutomationEditAndMove(t *testing.T) {
	r := automationRig(t)
	r.open("定时任务")
	r.clickIn("检查依赖更新", "编辑")
	r.want("编辑定时任务")
	r.enter("间隔", "3")
	r.pick("间隔单位", "天")
	r.click("保存任务")
	args := r.last("runtimeMutation")
	if args[1] != "automation.update" || num(args[2], "schedule", "intervalMs") != 3*86_400_000 || num(args[2], "schedule", "jitterMs") != 500 || str(args[2], "automationId") != "a3" {
		t.Errorf("编辑参数不对：%v", args)
	}
	r.backend.set("listSessionTreePage", doc{"sessions": []any{doc{"id": "s1", "title": "整理邮件"}, doc{"id": "s2", "title": "发布检查清单"}, doc{"id": "s3", "title": "依赖升级"}}})
	r.clickIn("每天早上总结未读邮件", "移到其他对话")
	r.want("发布检查清单", "依赖升级")
	r.wantNo("整理邮件")
	r.shot("automations-move")
	r.enter("搜索对话", "依赖升级")
	r.wantNo("发布检查清单")
	r.clickIn("移到其他对话", "依赖升级")
	args = r.last("runtimeMutation")
	if str(args[2], "executionTemplate", "sessionId") != "s3" || str(args[2], "schedule", "timezone") != "Asia/Shanghai" || str(args[2], "name") != "每天早上总结未读邮件" {
		t.Errorf("改绑参数不对：%v", args)
	}
	r.wantNo("搜索对话")
}

func TestAutomationInput(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.Local)
	base := newAutomationDraft()
	base.prompt = "第一行特别长的内容需要在二十四个字之后截断所以继续写\n第二行"
	with := func(change func(*automationDraft)) automationDraft { d := base; change(&d); return d }
	for name, test := range map[string]struct {
		draft automationDraft
		want  string
	}{
		"空内容":   {with(func(d *automationDraft) { d.prompt = " " }), "请填写要做什么"},
		"间隔太短":  {with(func(d *automationDraft) { d.when, d.unit, d.every = "interval", "milliseconds", "50" }), "间隔至少为 100 毫秒"},
		"间隔非整数": {with(func(d *automationDraft) { d.when, d.every = "interval", "1.5" }), "请输入整数"},
		"间隔太长":  {with(func(d *automationDraft) { d.when, d.unit, d.every = "interval", "days", "999999999" }), "间隔太长"},
		"已过时间":  {with(func(d *automationDraft) { d.when, d.at = "once", "2026-12-16 09:00" }), "这个时间已经过了"},
		"日期不存在": {with(func(d *automationDraft) { d.when, d.at = "once", "2027-02-30 09:00" }), "请输入日期和时间，如 2026-12-04 09:00"},
		"段数不对":  {with(func(d *automationDraft) { d.when, d.cron = "cron", "* * *" }), "Cron 表达式需要 5 至 7 段，可选秒和年"},
	} {
		if _, err := test.draft.input(nil, "", now); err == nil || err.Error() != test.want {
			t.Errorf("%s：%v，应为 %s", name, err, test.want)
		}
	}
	input, err := with(func(d *automationDraft) { d.when, d.at = "once", "2026-12-17 9:05" }).input(nil, "s1", now)
	if err != nil || input["triggerType"] != "once" || input["name"] != "第一行特别长的内容需要在二十四个字之后截断所以继…" {
		t.Errorf("一次性任务不对：%v %v", input, err)
	}
	// 命令行或 Agent 可以创建不到一分钟的间隔，在这里也能打开修改。
	frequent := draftOfAutomation(automation{TriggerType: "interval", Prompt: "x", Schedule: schedule{IntervalMs: 30_000}})
	frequent.prompt = "改过的内容"
	if input, err := frequent.input(nil, "", now); err != nil || input["schedule"] != (schedule{IntervalMs: 30_000}) {
		t.Errorf("30 秒的间隔应能保存：%v %v", input, err)
	}
	// 只改名称时，时间设置原样沿用。
	original := automation{TriggerType: "cron", Prompt: "x", Schedule: schedule{Cron: "0 9 * * *", Timezone: "Asia/Tokyo"}}
	draft := draftOfAutomation(original)
	draft.name = "新名称"
	if input, _ := draft.input(&original, "", now); input["schedule"] != original.Schedule {
		t.Errorf("没有沿用原来的时间：%v", input)
	}
}
