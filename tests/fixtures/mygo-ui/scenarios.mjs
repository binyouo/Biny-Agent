// Both renderers receive the same saved session, including the bridge's nested activity rows.
export function scenarios(base) {
  const reasoningContent = "**检查会话记录**\n\n先核对请求编号，再查看执行结果。";
  const tool = { tool: "Bash", toolCallId: "call-1" };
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
  return [
    { ...base, name: "chat", assistant, reference, events: [user, { ...answer, content: assistant }] },
    {
      ...base,
      name: "thinking",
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
      width: 820,
      events: [
        user,
        {
          type: "tool_call",
          ...tool,
          args: { command: "echo attempt-1" },
          reasoningContent,
          time: "2026-01-01T08:00:01.000Z"
        },
        {
          type: "tool_result",
          ...tool,
          result: { stdout: "attempt-1", exitCode: 0 },
          time: "2026-01-01T08:00:02.000Z"
        },
        answer
      ]
    }
  ];
}
