import { redactSecrets } from "../utils/redaction.js";

export function redactActivityText(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const redacted = redactSensitiveText(value)
    .replace(/\s+/gu, " ")
    .trim();
  return redacted ? redacted.slice(0, 2_000) : undefined;
}

export function redactActivityOcrText(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const redacted = redactSensitiveText(value)
    .replace(/[^\S\r\n]+/gu, " ")
    .replace(/\r\n?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return redacted || undefined;
}

function redactSensitiveText(value: string): string {
  return redactSecrets(value)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[redacted token]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/gu, "[redacted number]")
    .replace(/https?:\/\/[^\s<>"']+/giu, (value) => {
      try {
        const url = new URL(value);
        url.username = "";
        url.password = "";
        url.search = "";
        url.hash = "";
        return url.toString();
      } catch {
        return "[redacted url]";
      }
    })
    .replace(/\b(?:\d[ -]?){13,19}\b/gu, "[redacted number]")
    .replace(/\b(password|passwd|token|secret|api[-_ ]?key|access[-_ ]?token)\s*([:=：])\s*[^\s,;，；]+/giu, "$1$2[redacted]");
}

export interface ActivitySummaryDetails {
  eventType?: string;
  windowTitle?: string;
  mouseEventType?: string;
  fallbackReason?: string;
}

export function activitySummary(application: string | undefined, text: string | undefined, details: ActivitySummaryDetails = {}): string {
  const safeApplication = redactActivityText(application);
  const safeWindowTitle = redactActivityText(details.windowTitle);
  const parts = [
    safeApplication ? `前台应用：${safeApplication}` : "前台应用未知",
    safeWindowTitle ? `窗口：${safeWindowTitle}` : undefined,
    details.eventType ? `事件：${activityEventLabel(details.eventType)}` : undefined,
    details.mouseEventType ? `鼠标：${activityEventLabel(details.mouseEventType)}` : undefined,
    details.fallbackReason ? `视觉 fallback：${activityEventLabel(details.fallbackReason)}` : undefined,
    text ? `文本摘要：${text}` : "检测到活动"
  ];
  return redactActivityText(parts.join("；")) ?? "检测到屏幕活动";
}

function activityEventLabel(value: string): string {
  const labels: Record<string, string> = {
    click: "点击",
    keypress: "键盘活动",
    app_focus: "应用切换",
    browser_visit: "浏览器访问",
    window_title: "窗口标题",
    lock: "锁屏",
    unlock: "解锁",
    system: "系统事件",
    fallback_capture: "截图 fallback",
    typing_pause: "输入停顿",
    visual_change: "画面变化",
    heartbeat: "心跳",
    accessibility_unavailable: "辅助功能不可用",
  };
  return labels[value] ?? value.slice(0, 80);
}
