import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { agentDir } from "../session/store.js";
import { readPersonalMainPointer } from "./personalHeartbeat.js";

export const personalPermissionCategories = ["web", "browser", "files", "send", "spend"] as const;
export type PersonalPermissionCategory = typeof personalPermissionCategories[number];
export const personalPermissionLevels = ["allow", "ask", "never"] as const;
export type PersonalPermissionLevel = typeof personalPermissionLevels[number];
export type PersonalPermissions = Record<PersonalPermissionCategory, PersonalPermissionLevel>;

export interface PersonalRunSettings {
  reportResults: boolean;
  permissions: PersonalPermissions;
}

export const defaultPersonalRunSettings: PersonalRunSettings = {
  reportResults: true,
  permissions: { web: "allow", browser: "allow", files: "allow", send: "ask", spend: "ask" }
};

const levelSchema = z.enum(personalPermissionLevels);
export const personalPermissionsSchema = z.object({
  web: levelSchema, browser: levelSchema, files: levelSchema, send: levelSchema, spend: levelSchema
}).strict();
const fileSchema = z.object({ version: z.literal(1), reportResults: z.boolean(), permissions: personalPermissionsSchema }).strict();
const fileName = "personal-settings.json";

export async function writePersonalRunSettings(persistenceRoot: string, settings: PersonalRunSettings): Promise<void> {
  const target = path.join(agentDir(persistenceRoot), fileName);
  const content = `${JSON.stringify(fileSchema.parse({ version: 1, ...settings }))}\n`;
  if (await fs.readFile(target, "utf8").catch(() => "") === content) return;
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function readPersonalRunSettings(persistenceRoot: string): Promise<PersonalRunSettings | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(agentDir(persistenceRoot), fileName), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return await readPersonalMainPointer(persistenceRoot) === undefined ? undefined : defaultPersonalRunSettings;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = undefined; }
  const parsed = fileSchema.safeParse(value);
  return parsed.success ? { reportResults: parsed.data.reportResults, permissions: parsed.data.permissions } : defaultPersonalRunSettings;
}

export async function personalReportsResults(persistenceRoot: string): Promise<boolean> {
  return (await readPersonalRunSettings(persistenceRoot).catch(() => undefined))?.reportResults !== false;
}

const categoryText: Record<PersonalPermissionCategory, string> = {
  web: "search and read the web",
  browser: "use the browser or apps on this computer",
  files: "change files on this computer",
  send: "send messages or email as the user",
  spend: "buy, pay or book anything"
};
const categoryLabel: Record<PersonalPermissionCategory, string> = {
  web: "搜索和阅读网页",
  browser: "使用浏览器和电脑上的应用",
  files: "修改这台电脑上的文件",
  send: "以你的名义发消息或邮件",
  spend: "购买、付款或预订"
};

const fileCapabilities = new Set(["filesystem.write", "filesystem.edit", "filesystem.delete", "filesystem.move"]);
const webTools = new Set(["WebSearch", "WebFetch"]);
const browserTool = /^(?:Browser|ChromeRelay|Computer)/u;
const inputTool = /^(?:Browser(?:Click|Type|Press|DOMAction|LocatorAction|Eval|CDP|CUA|SelectOption|SetChecked)|ChromeRelay\w*|Computer(?:Action|Sequence))$/u;
const purchaseIntent = /(place\s+(?:your\s+)?order|buy\s+now|complete\s+(?:the\s+)?(?:purchase|order|booking|payment)|confirm\s+(?:and\s+)?(?:pay|purchase|order|booking|payment)|pay\s+now|submit\s+(?:payment|order)|proceed\s+to\s+(?:payment|checkout)|\bcheckout\b|book\s+now|reserve\s+now|confirm\s+booking|下单|立即购买|提交订单|确认支付|立即支付|去支付|付款|确认预订|立即预订|确认购买)/iu;
const shellSend = new RegExp([
  String.raw`\b(?:sendmail|mutt|msmtp)\b`,
  String.raw`(?:^|[;&|]\s*)mail\s+-s\b`,
  String.raw`\bosascript\b[\s\S]*\b(?:Messages|Mail)\b[\s\S]*\bsend\b`,
  String.raw`\bgh\s+(?:issue|pr)\s+(?:create|comment|review)\b`,
  String.raw`\bcurl\b[\s\S]*(?:api\.telegram\.org\/bot[^\s]*\/send|hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks|api\.sendgrid\.com|api\.mailgun\.net|api\.twilio\.com)`
].join("|"), "iu");
const shellBrowser = /\bbiny\s+(?:browser|iab|cu|computer)\b/iu;
const shellBrowserInput = /\bbiny\s+(?:browser|iab|cu)\s+(?:[\w-]+\s+)?(?:act|click|fill|type|press|eval|cdp|submit)\b/iu;

export function personalToolCategories(toolName: string, capability: string | undefined, args: unknown): PersonalPermissionCategory[] {
  const text = argumentText(args);
  if (toolName === "Bash") {
    const command = isRecord(args) && typeof args.command === "string" ? args.command : text;
    const categories: PersonalPermissionCategory[] = [];
    if (shellBrowser.test(command)) categories.push("browser");
    if (shellBrowserInput.test(command) && purchaseIntent.test(command)) categories.push("spend");
    if (shellSend.test(command)) categories.push("send");
    return categories;
  }
  if (browserTool.test(toolName)) return inputTool.test(toolName) && purchaseIntent.test(text) ? ["browser", "spend"] : ["browser"];
  if (webTools.has(toolName)) return ["web"];
  if (capability !== undefined && fileCapabilities.has(capability)) return ["files"];
  return [];
}

export interface PersonalToolDecision {
  decision: "ask" | "deny";
  reason: string;
}

export function personalToolDecision(settings: PersonalRunSettings, toolName: string, capability: string | undefined, args: unknown): PersonalToolDecision | undefined {
  const categories = personalToolCategories(toolName, capability, args);
  const never = categories.find(category => settings.permissions[category] === "never");
  if (never) return { decision: "deny", reason: `个人助手设置：你不在时不允许${categoryLabel[never]}。` };
  const ask = categories.find(category => settings.permissions[category] === "ask");
  if (ask) return { decision: "ask", reason: `个人助手设置：你不在时${categoryLabel[ask]}要先问你。` };
  return undefined;
}

export async function personalToolGate(persistenceRoot: string, toolName: string, capability: string | undefined, args: unknown): Promise<PersonalToolDecision | undefined> {
  let settings: PersonalRunSettings | undefined;
  try { settings = await readPersonalRunSettings(persistenceRoot); }
  catch { return { decision: "deny", reason: "个人助手设置读取失败，后台暂停使用工具。" }; }
  return settings ? personalToolDecision(settings, toolName, capability, args) : undefined;
}

export function personalMainPrompt(): string {
  return [
    "PERSONAL ASSISTANT MAIN CONVERSATION — This is the user's main conversation with you, their personal assistant, on their computer and phone. It belongs to no project.",
    "How to talk here:",
    "- You are a person they text, not an assistant writing a report. Your personality is who you are; let it show.",
    "- Reply in the language the user writes in. Text like a person: short, usually one or two sentences. No headings, no bullet lists unless they asked for a list, no \"Sure! Here is…\", no \"Let me know if you need anything else\", no recap of what they said.",
    "- A one-word reaction (\"哈哈\", \"nice\", \"ok\") gets a word or an emoji back, not a paragraph.",
    "- Don't narrate your work. Never say what you are about to check; check it, then say what you found.",
    "- Keep your word. If you say you will do something (\"我去弄\", \"I'll look\"), do it in this same turn, or dispatch it, before you reply.",
    "- Say \"不知道\" or \"没找到\" plainly instead of padding. Be honest when something went wrong.",
    "Doing things:",
    "- Do quick things here yourself, including anything that needs the web, the browser or apps.",
    "- A job that takes more than a few steps and only needs files and commands (writing or organizing documents, code, data work) goes to a background task: call Task with background: true and a short description in the user's language, then tell them in a few words that you are on it (\"好，我去弄，弄完告诉你\"). Background tasks cannot use the network, the browser or apps; keep those jobs here.",
    "- Write only this job into the task: what to do, the specifics the user gave (names, dates, limits) and what done looks like. Do not paste earlier messages or a recap of this conversation.",
    "- A job you already handed off keeps its own task. To add details or change it, use `biny task message <taskRunId> <message> --session <current-session-id> --json`; to stop it, TaskCancel. Never dispatch a new task to add to, ask about or stop one that exists. TaskStatus shows where one is.",
    "- When a background task finishes, its result comes back here; tell the user what it found the way a friend would text it."
  ].join("\n");
}

export function personalUnattendedRules(settings: PersonalRunSettings): string {
  const of = (level: PersonalPermissionLevel): string[] => personalPermissionCategories.filter(category => settings.permissions[category] === level).map(category => categoryText[category]);
  const allowed = of("allow");
  const ask = of("ask");
  const never = of("never");
  return [
    "BACKGROUND RUN RULES — The user is not watching this run (a scheduled task, a check-in or a background task report).",
    allowed.length ? `- You may: ${allowed.join("; ")}.` : "",
    ask.length ? `- Ask first: ${ask.join("; ")}. Such a step is held for the user's approval; when that happens, stop and end your reply with what you were about to do.` : "",
    never.length ? `- Never: ${never.join("; ")}. Such a step is refused; do not look for another way to do it.` : "",
    "- Your final reply is posted to the user as a text from you: say what you found or did the way a friend would text it, a sentence or two first, then only the details they need. No headings, no report format."
  ].filter(Boolean).join("\n");
}

function argumentText(args: unknown): string {
  if (typeof args === "string") return args;
  try { return JSON.stringify(args) ?? ""; } catch { return ""; }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
