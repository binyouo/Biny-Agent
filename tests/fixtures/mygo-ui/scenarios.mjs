// Both renderers receive the same saved session, including the bridge's nested activity rows.
import card from "./widget.json" with { type: "json" };

export function scenarios(base) {
  const reasoningContent = "**检查会话记录**\n\n先核对请求编号，再查看执行结果。";
  const user = { type: "user_message", messageId: "m1", content: base.user, time: base.session.updatedAt };
  const answer = {
    type: "assistant_message",
    messageId: "m2",
    content: "只发送了一次。",
    time: "2026-01-01T08:00:04.700Z"
  };
  const reference = {
    projectId: base.project.id,
    kind: "message",
    uri: "biny://thread/s2/message/previous",
    label: "上次检查",
    content: "只记录到一个请求编号。"
  };
  const assistant = `[${reference.label}](${reference.uri})

${base.assistant}`;
  const math = "行内公式 $E=mc^2$。\n\n$$\n\\frac{a+b}{2} = \\sqrt{x_i}\n$$";
  const date = { kind: "date", projectId: base.project.id, label: "今天", uri: "biny://date/today" };
  const dateDetail = {
    range: { startDate: "2026-01-01", endDate: "2026-01-02", timeZone: "Asia/Shanghai" },
    conversations: [{ sessionId: base.session.id, messageId: user.messageId, time: "10:00", quote: base.user }],
    facts: [], scheduled: [], runs: [], coverage: {}, hasMore: {}
  };
  const source = { ...reference, threadId: base.session.id, messageId: user.messageId,
    uri: `biny://thread/${base.session.id}/message/${user.messageId}`, label: "原问题", content: user.content };
  const longQuestion = "请检查恢复会话后是否重复发送了消息，先核对请求编号，再查看执行记录，最后说明如何确认只有一次请求，并保留具体的验证步骤。";
  const commands = [1, 2].flatMap((n) => {
    const id = { tool: "Bash", toolCallId: "call-" + n };
    return [
      { ...id, type: "tool_call", args: { command: "echo attempt-" + n },
        reasoningContent: n === 1 ? reasoningContent : "**复查执行结果**\n\n核对第二次本地检查。", time: `2026-01-01T08:00:0${2*n-1}.000Z` },
      { ...id, type: "tool_result", result: { stdout: "attempt-" + n, exitCode: 0 }, time: `2026-01-01T08:00:0${2*n}.000Z` }
    ];
  });
  const script = { tool: "exec", toolCallId: "script" };
  const child = { tool: "Read", toolCallId: "script:nested:1", parentToolCallId: "script" };
  return [
    { ...base, name: "script", activity: true, height: 1024, events: [
      user,
      { type: "tool_call", ...script, args: { code: "return await check()" }, time: "2026-01-01T08:00:01.000Z" },
      { type: "tool_call", ...child, args: { path: "demo.go" }, time: "2026-01-01T08:00:02.000Z" },
      { type: "tool_result", ...child, result: "package demo", time: "2026-01-01T08:00:02.300Z" },
      { type: "tool_result", ...script, result: { ok: true, childCalls: [], stdout: "读取完成", value: 42 }, time: "2026-01-01T08:00:03.000Z" },
      answer
    ] },
    { ...base, name: "widget", events: [
      user,
      { type: "tool_call", tool: "WidgetRenderer", toolCallId: "widget", args: { title: card.title, html: card.html }, time: "2026-01-01T08:00:01.000Z" },
      { type: "tool_result", tool: "WidgetRenderer", toolCallId: "widget", result: card, time: "2026-01-01T08:00:02.000Z" },
      answer
    ] },
    { ...base, name: "reply", events: [user, answer,
      { ...answer, messageId: "n1", parentMessageId: answer.messageId, slotId: "n1", content: "后台核对完毕。",
        metadata: { notice: { kind: "task", title: "核对记录", replyTo: { sessionId: base.session.id, messageId: user.messageId, text: user.content } } } }
    ] },
    { ...base, name: "mixed", activity: true, width: 960, height: 880, user: longQuestion,
      events: [{ ...user, content: longQuestion }, ...commands, answer] },
    { ...base, name: "source", reference: source, events: [user, { ...answer, content: `[原问题](${source.uri})` }] },
    { ...base, name: "math", assistant: math, events: [user, { ...answer, content: math }] },
    { ...base, name: "date", reference: date, dateDetail, events: [user, { ...answer, content: `查看 [今天](${date.uri}) 的对话。` }] },
    { ...base, name: "chat", assistant, reference, events: [user, { ...answer, content: assistant }] },
    {
      ...base,
      name: "thinking",
      activity: true,
      width: 1440,
      theme: "dark",
      font: 15,
      events: [
        user,
        { type: "turn_status", status: "running", time: "2026-01-01T08:00:03.700Z" },
        { ...answer, reasoningContent }
      ]
    },
    {
      ...base,
      name: "tools",
      activity: true,
      width: 820,
      events: [user, ...commands.slice(0, 2), answer]
    }
  ];
}
