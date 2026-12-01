const verifierAttemptMarker = "\n\nThis is a verifier-driven task.";
const continuationPrefix = "Continue the same project-level task autonomously.";
const originalObjectivePrefix = "\n\nOriginal objective: ";
const previousFeedbackPrefix = "\n\nPrevious attempt feedback:";
const skillWrapperPattern = /^<skill\b[^>]*\bname="([^"]+)"[^>]*>/u;
const skillWrapperEnd = "</skill>";
const notificationOpenTag = "<biny_notification>";
const notificationBlockPattern = /<biny_notification>[\s\S]*?<\/biny_notification>/gu;

export function publicUserMessage(content: string): string {
  const skillMatch = content.match(skillWrapperPattern);
  if (skillMatch?.[1]) {
    const wrapperEnd = content.indexOf(skillWrapperEnd, skillMatch[0].length);
    const task = wrapperEnd === -1 ? "" : content.slice(wrapperEnd + skillWrapperEnd.length).trim();
    return task ? `Skill: ${skillMatch[1]}\n\n${task}` : `Skill: ${skillMatch[1]}`;
  }

  const firstAttemptMarker = content.indexOf(verifierAttemptMarker);
  if (firstAttemptMarker > 0) return content.slice(0, firstAttemptMarker).trimEnd();
  if (!content.startsWith(continuationPrefix)) return content;

  const objectiveStart = content.indexOf(originalObjectivePrefix);
  const feedbackStart = content.indexOf(previousFeedbackPrefix, objectiveStart + originalObjectivePrefix.length);
  if (objectiveStart === -1 || feedbackStart === -1 || feedbackStart <= objectiveStart) return content;
  return content.slice(objectiveStart + originalObjectivePrefix.length, feedbackStart).trim();
}

export function publicAssistantMessage(content: string): string {
  content = stripReasoningEnvelope(content);
  content = content.replace(notificationBlockPattern, "");

  const openTagIndex = content.indexOf(notificationOpenTag);
  if (openTagIndex >= 0) return content.slice(0, openTagIndex);

  for (let length = Math.min(content.length, notificationOpenTag.length - 1); length > 0; length -= 1) {
    if (content.endsWith(notificationOpenTag.slice(0, length))) {
      return content.slice(0, -length);
    }
  }
  return content;
}

function stripReasoningEnvelope(content: string): string {
  let output = "";
  let thinking = false;
  let fence: string | undefined;
  for (const sourceLine of content.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
    let line = sourceLine;
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})/u)?.[1];
    if (!thinking && fenceMatch) {
      if (!fence) fence = fenceMatch;
      else if (fenceMatch[0] === fence[0] && fenceMatch.length >= fence.length
        && /^[ \t]*(?:\r?\n|\r)?$/u.test(line.slice(line.indexOf(fenceMatch) + fenceMatch.length))) fence = undefined;
      output += line;
      continue;
    }
    if (fence) { output += line; continue; }
    if (!thinking && /^\s*<(?:think|thinking)>/u.test(line)) {
      thinking = true;
      line = line.replace(/^\s*<(?:think|thinking)>/u, "");
    }
    if (thinking) {
      const close = /<\/(?:think|thinking)>/u.exec(line);
      if (!close) continue;
      thinking = false;
      line = line.slice(close.index + close[0].length);
    } else if (/^\s*<\/(?:think|thinking)>(?:\s|$)/u.test(line)) {
      break;
    }
    const fragment = line.trim();
    if (fragment && !line.endsWith("\n") && ["<think>", "<thinking>", "</think>", "</thinking>"].some((tag) => tag.startsWith(fragment))) break;
    output += line;
  }
  return output;
}

const reasoningOpenTags = ["<think>", "<thinking>"];
const reasoningCloseTags = ["</think>", "</thinking>"];
const reasoningTags = [...reasoningOpenTags, ...reasoningCloseTags];
const notificationCloseTag = "</biny_notification>";
const maxStreamPrefix = 256;

type StreamLineMode = "prefix" | "text" | "fence-prefix" | "fence-run" | "thinking";

export class PublicAssistantStream {
  private mode: StreamLineMode = "prefix";
  private prefix = "";
  private allowEnvelope = true;
  private thinkingSuffix = "";
  private fence: { marker: string; length: number } | undefined;
  private fenceIndent = 0;
  private fenceRun = 0;
  private fenceMarker = "";
  private openingFence = false;
  private closingFence = false;
  private closingFenceCarriageReturn = false;
  private notification = false;
  private notificationSuffix = "";
  private publicNotificationSuffix = "";
  private stopped = false;
  private deferred = false;
  private finished = false;
  private emittedLength = 0;

  reset(): void {
    this.mode = "prefix";
    this.prefix = "";
    this.allowEnvelope = true;
    this.thinkingSuffix = "";
    this.fence = undefined;
    this.fenceIndent = 0;
    this.fenceRun = 0;
    this.fenceMarker = "";
    this.openingFence = false;
    this.closingFence = false;
    this.closingFenceCarriageReturn = false;
    this.notification = false;
    this.notificationSuffix = "";
    this.publicNotificationSuffix = "";
    this.stopped = false;
    this.deferred = false;
    this.finished = false;
    this.emittedLength = 0;
  }

  push(delta: string): string {
    if (this.finished) throw new Error("Reset the assistant stream before starting another message.");
    if (this.stopped || this.deferred) return "";
    const output: string[] = [];
    for (const character of delta) {
      this.consume(character, output);
      if (this.stopped || this.deferred) break;
    }
    const visible = output.join("");
    this.emittedLength += visible.length;
    return visible;
  }

  finish(canonical: string): string {
    if (this.finished) return "";
    this.finished = true;
    const remaining = canonical.slice(this.emittedLength);
    this.emittedLength = canonical.length;
    this.prefix = "";
    this.thinkingSuffix = "";
    this.notificationSuffix = "";
    this.publicNotificationSuffix = "";
    return remaining;
  }

  private consume(character: string, output: string[]): void {
    if (this.mode === "thinking") {
      this.thinkingSuffix += character;
      if (reasoningCloseTags.includes(this.thinkingSuffix)) {
        this.thinkingSuffix = "";
        this.mode = "prefix";
        this.allowEnvelope = false;
      } else {
        while (this.thinkingSuffix && !reasoningCloseTags.some((tag) => tag.startsWith(this.thinkingSuffix))) {
          this.thinkingSuffix = this.thinkingSuffix.slice(1);
        }
      }
      return;
    }
    if (this.mode === "fence-run") {
      if (character === this.fenceMarker) {
        this.fenceRun += 1;
        this.updateFence();
        this.publish(character, output);
        return;
      }
      this.mode = "text";
    }
    if (this.mode === "fence-prefix") {
      if (character === " " && this.fenceIndent < 3) {
        this.fenceIndent += 1;
        this.publish(character, output);
        return;
      }
      if (character === "`" || character === "~") {
        this.mode = "fence-run";
        this.fenceMarker = character;
        this.fenceRun = 1;
        this.openingFence = false;
        this.publish(character, output);
        return;
      }
      this.mode = "text";
    }
    if (this.mode === "text") {
      if (this.closingFence) {
        if (character === "\n") this.fence = undefined;
        else if (character === "\r" && !this.closingFenceCarriageReturn) this.closingFenceCarriageReturn = true;
        else if (this.closingFenceCarriageReturn || (character !== " " && character !== "\t")) this.closingFence = false;
      }
      this.publish(character, output);
      if (character === "\n") this.startLine();
      return;
    }

    this.prefix += character;
    if (this.prefix.length > maxStreamPrefix) {
      this.prefix = "";
      this.deferred = true;
      return;
    }
    const fragment = this.prefix.trim();
    const closing = reasoningCloseTags.find((tag) => this.prefix.trimStart().startsWith(tag));
    if (this.allowEnvelope && closing && this.prefix.trimStart().length > closing.length
      && /\s/u.test(this.prefix.trimStart()[closing.length]!)) {
      this.prefix = "";
      this.stopped = true;
      return;
    }
    if (character === "\n") {
      this.publish(this.prefix, output);
      this.prefix = "";
      this.startLine();
      return;
    }
    if (this.allowEnvelope && reasoningOpenTags.includes(fragment) && character === ">") {
      this.prefix = "";
      this.mode = "thinking";
      return;
    }
    if (!fragment || reasoningTags.some((tag) => tag.startsWith(fragment))) return;
    if (this.allowEnvelope && /^ {0,3}[`~]$/u.test(this.prefix)) {
      this.mode = "fence-run";
      this.fenceMarker = character;
      this.fenceRun = 1;
      this.openingFence = true;
    } else {
      this.mode = "text";
    }
    this.publish(this.prefix, output);
    this.prefix = "";
  }

  private updateFence(): void {
    if (this.fenceRun < 3) return;
    if (this.openingFence) {
      this.fence = { marker: this.fenceMarker, length: this.fenceRun };
    } else if (this.fence?.marker === this.fenceMarker && this.fenceRun >= this.fence.length) {
      this.closingFence = true;
    }
  }

  private startLine(): void {
    this.mode = this.fence ? "fence-prefix" : "prefix";
    this.allowEnvelope = true;
    this.fenceIndent = 0;
    this.closingFence = false;
    this.closingFenceCarriageReturn = false;
  }

  private publish(text: string, output: string[]): void {
    for (const character of text) {
      const tag = this.notification ? notificationCloseTag : notificationOpenTag;
      this.notificationSuffix += character;
      if (this.notificationSuffix === tag) {
        this.notification = !this.notification;
        this.notificationSuffix = "";
        continue;
      }
      while (this.notificationSuffix && !tag.startsWith(this.notificationSuffix)) {
        if (!this.notification) this.publishNotificationCharacter(this.notificationSuffix[0]!, output);
        this.notificationSuffix = this.notificationSuffix.slice(1);
        if (this.stopped) return;
      }
    }
  }

  private publishNotificationCharacter(character: string, output: string[]): void {
    this.publicNotificationSuffix += character;
    if (this.publicNotificationSuffix === notificationOpenTag) {
      this.publicNotificationSuffix = "";
      this.stopped = true;
      return;
    }
    while (this.publicNotificationSuffix && !notificationOpenTag.startsWith(this.publicNotificationSuffix)) {
      output.push(this.publicNotificationSuffix[0]!);
      this.publicNotificationSuffix = this.publicNotificationSuffix.slice(1);
    }
  }
}
