/**
 * 把这台 Mac 上其他应用的通知转给个人助手主对话。打开后每 30 秒看一次通知库，新通知按应用合并，
 * 交给主对话所在的 Host 分诊。读取权限属于 Biny 应用，所以监听放在桌面主进程。
 */
import { redactSecrets } from "../../../utils/secrets.js";
import type { PersonalInboundMessage, PersonalInboundOutcome } from "../../../runtime/personalInbound.js";
import type { DesktopMacNotificationSettings, DesktopMacNotificationState, DesktopMacNotificationStatus } from "../../protocol.js";
import { macNotificationStamp, macNotificationStores, readMacNotifications, type MacNotification } from "./macNotificationStore.js";

/** Biny 自己的通知，以及系统的状态提示。 */
const ignoredApps = /^(?:com\.biny\.|com\.github\.electron$|_system_center_:|com\.apple\.(?:screentime|wifi|bluetooth|btusernotifications|controlcenter|tccd|timezoneupdates|replaykit|cmio|universalcontrol))/u;
/** 验证码不发给模型：内容敏感，用户也不需要转告。 */
const oneTimeCode = /验证码|校验码|动态密码|verification code|security code|one[- ]time (?:code|password|passcode)|\bOTP\b/iu;
const appNames: Record<string, string> = {
  "com.apple.mail": "邮件", "com.apple.mobilesms": "信息", "com.apple.ichat": "信息", "com.apple.ical": "日历", "com.apple.reminders": "提醒事项",
  "com.apple.facetime": "FaceTime", "com.apple.mobilephone": "电话", "com.apple.findmy": "查找", "com.apple.home": "家庭", "com.apple.notes": "备忘录",
  "com.apple.passbook": "钱包", "com.apple.clock": "时钟", "com.apple.appstore": "App Store", "com.apple.testflight": "TestFlight", "com.apple.safari": "Safari",
  "com.google.chrome": "Chrome", "company.thebrowser.browser": "Arc", "com.tencent.xinwechat": "微信", "com.tencent.qq": "QQ", "com.tencent.weworkmac": "企业微信",
  "com.electron.lark": "飞书", "com.bytedance.macos.feishu": "飞书", "com.alibaba.dingtalkmac": "钉钉", "com.tinyspeck.slackmacgap": "Slack",
  "ru.keepcoder.telegram": "Telegram", "org.telegram.desktop": "Telegram", "com.hnc.discord": "Discord", "net.whatsapp.whatsapp": "WhatsApp",
  "com.microsoft.teams2": "Teams", "com.microsoft.outlook": "Outlook", "us.zoom.xos": "Zoom", "com.raycast.macos": "Raycast"
};
/** Host 暂时连不上时留着下次再送；攒太多时丢掉最早的。 */
const pendingLimit = 50;
const perAppLimit = 10;
/** 同一条连续送不出去这么多次就放弃，不让它一直挡住后面的。 */
const attemptLimit = 5;

export interface DesktopMacNotificationsOptions {
  settings(): Promise<DesktopMacNotificationSettings>;
  send(message: PersonalInboundMessage): Promise<PersonalInboundOutcome>;
  supported?: boolean;
  stores?: string[];
  intervalMs?: number;
}

export class DesktopMacNotifications {
  private timer: ReturnType<typeof setInterval> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private state: DesktopMacNotificationState = "off";
  private cursor: number | undefined;
  private stamp: string | undefined;
  private apps: string[] = [];
  private pending: PersonalInboundMessage[] = [];
  private sending: Promise<void> | undefined;
  private attempts = 0;
  private noModel = false;
  private closed = false;

  constructor(private readonly options: DesktopMacNotificationsOptions) {}

  /** 按当前设置启动或停下监听，立即看一次通知库，返回设置页要显示的内容。 */
  check(): Promise<DesktopMacNotificationStatus> {
    const next = this.queue.then(async () => await this.poll());
    this.queue = next.catch(() => undefined);
    return next;
  }

  close(): void {
    this.closed = true;
    this.reset();
  }

  private reset(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.cursor = undefined;
    this.stamp = undefined;
    this.pending = [];
    this.noModel = false;
  }

  private async poll(): Promise<DesktopMacNotificationStatus> {
    const settings = await this.options.settings();
    if (this.closed || !(this.options.supported ?? process.platform === "darwin")) return this.view(settings, "unsupported");
    if (!settings.enabled) {
      // 关闭期间的通知不补发：再打开时从那一刻算起。
      this.reset();
      return this.view(settings, "off");
    }
    this.timer ??= setInterval(() => { void this.check().catch((error: unknown) => warn("读取失败", error)); }, this.options.intervalMs ?? 30_000);
    this.timer.unref?.();
    try {
      await this.read(settings);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const denied = code === "EPERM" || code === "EACCES";
      if (!denied && this.state !== "error") warn("读取失败", error);
      return this.view(settings, denied ? "needs_access" : "error");
    }
    void this.deliver();
    return this.view(settings, this.state);
  }

  private async read(settings: DesktopMacNotificationSettings): Promise<void> {
    for (const store of this.options.stores ?? macNotificationStores()) {
      const stamp = await macNotificationStamp(store);
      if (stamp === undefined) continue;
      this.state = "ok";
      if (stamp === this.stamp) return;
      const batch = await readMacNotifications(store, this.cursor);
      this.cursor = batch.cursor;
      this.stamp = stamp;
      this.apps = batch.bundleIds.filter(id => !ignoredApps.test(id));
      const muted = new Set(settings.mutedApps);
      const kept = batch.notifications.filter(item => !ignoredApps.test(item.bundleId) && !muted.has(item.bundleId)
        && !oneTimeCode.test(`${item.title}\n${item.subtitle}\n${item.body}`));
      this.pending = [...this.pending, ...macInboundMessages(kept, settings.autoStart)].slice(-pendingLimit);
      return;
    }
    this.state = "unsupported";
  }

  /** 逐条送去分诊；不挡住下一次读取。 */
  private deliver(): Promise<void> {
    this.sending ??= (async () => {
      while (!this.closed && this.pending.length) {
        const message = this.pending[0]!;
        this.attempts += 1;
        let sent = false;
        try {
          this.noModel = await this.options.send(message) === "no_model";
          sent = true;
        } finally {
          if (sent || this.attempts >= attemptLimit) {
            this.attempts = 0;
            this.pending = this.pending.filter(item => item !== message);
          }
        }
      }
    })().catch((error: unknown) => warn("转给主对话失败，稍后再试", error)).finally(() => { this.sending = undefined; });
    return this.sending;
  }

  private view(settings: DesktopMacNotificationSettings, state: DesktopMacNotificationState): DesktopMacNotificationStatus {
    this.state = state;
    // 静音过但最近没发通知的应用也要列出，否则没法取消静音。
    const ids = state === "unsupported" || state === "off" ? [] : [...new Set([...this.apps.slice(0, 30), ...settings.mutedApps])];
    return { ...settings, state: state === "ok" && this.noModel ? "no_model" : state, apps: ids.map(id => ({ bundleId: id, name: macAppName(id) })) };
  }
}

export function macAppName(bundleId: string): string {
  const last = bundleId.split(".").filter(Boolean).at(-1) ?? bundleId;
  return appNames[bundleId] ?? `${last.slice(0, 1).toUpperCase()}${last.slice(1)}`;
}

/** 同一次读到的通知按应用合成一条；标题都相同（同一个聊天）时单独算一个话题。 */
export function macInboundMessages(notifications: readonly MacNotification[], autoStart: boolean): PersonalInboundMessage[] {
  const groups = new Map<string, MacNotification[]>();
  for (const item of notifications) groups.set(item.bundleId, [...groups.get(item.bundleId) ?? [], item]);
  return [...groups].map(([bundleId, all]) => {
    const items = all.slice(-perAppLimit);
    const last = items.at(-1)!;
    const title = items.every(item => item.title === last.title) ? last.title : "";
    const body = (item: MacNotification): string => [item.subtitle, item.body].filter(Boolean).join("\n");
    return {
      // 通知库重建后编号会重复，加上时间区分。
      key: `mac-notification:${bundleId}:${last.recordId}:${Date.now()}`,
      app: macAppName(bundleId).slice(0, 100), threadKey: `${bundleId}:${title}`.slice(0, 400), autoStart,
      subject: (title || `${items.length} 条通知`).slice(0, 400),
      text: (items.length === 1 ? body(last) : items.map(item => `- ${[item.title, item.subtitle].filter(Boolean).join(" · ")}: ${item.body}`).join("\n")).slice(0, 20_000)
    };
  });
}

function warn(label: string, error: unknown): void {
  console.warn(`[biny] Mac 通知${label}：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
}
