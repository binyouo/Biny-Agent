import type { TimelineReasoningStep } from "./sessionTimeline.js";

export function reasoningDetailText(step: Pick<TimelineReasoningStep, "content">): string {
  return step.content.trim();
}

const ONE_LINE_CHARS = 30;

function summaryLine(text: string, live: boolean): string {
  if (live) {
    let end = text.length;
    while (end > 0) {
      const start = text.lastIndexOf("\n", end - 1) + 1;
      const line = text.slice(start, end).trim();
      if (line) return line;
      end = start - 1;
    }
  } else {
    let start = 0;
    while (start < text.length) {
      const newline = text.indexOf("\n", start);
      const end = newline < 0 ? text.length : newline;
      const line = text.slice(start, end).trim();
      if (line) return line;
      start = end + 1;
    }
  }
  return "";
}

export function reasoningSummaryLine(text: string, mode: "settled" | "live"): string {
  const line = summaryLine(text, mode === "live");
  if (!line) return "";
  return line.replace(/^(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/u, "").replace(/\*\*|__|`/gu, "").trim();
}

export function reasoningExpandable(text: string): boolean {
  let foundLine = false;
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(start, end).trim();
    if (line) {
      if (foundLine || line.length > ONE_LINE_CHARS) return true;
      foundLine = true;
    }
    start = end + 1;
  }
  return false;
}
