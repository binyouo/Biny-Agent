/**
 * 设置「个人助手」页：主动问候与结果回报、用户不在场时各类操作的档位，以及派到后台的任务。
 * 每项修改即时生效：主进程写入个人助手状态，并同步给个人助手工作区的 Host。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopPersonalPastMain, DesktopPersonalSettings, DesktopPersonalSettingsPatch } from "../../../../protocol.js";
import { personalRunStatusText } from "../../../../../runtime/personalOverview.js";
import type { PersonalPreference } from "../../../../../runtime/personalPreferences.js";
import { Icon } from "../Icon.js";
import { personalAgo, personalCost } from "../personal/personalText.js";
import { usePersonalOverview } from "../personal/usePersonalOverview.js";
import { SettingsMacNotifications } from "./SettingsMacNotifications.js";
import { SettingsSegmentedControl } from "./SettingsSegmentedControl.js";
import { SettingsSwitch } from "./SettingsSwitch.js";

type PersonalPermissionCategory = keyof DesktopPersonalSettings["permissions"];
type PersonalPermissionLevel = DesktopPersonalSettings["permissions"][PersonalPermissionCategory];

const categories: ReadonlyArray<{ value: PersonalPermissionCategory; label: string }> = [
  { value: "web", label: "搜索和阅读网页" },
  { value: "browser", label: "使用浏览器和电脑上的应用" },
  { value: "files", label: "修改这台电脑上的文件" },
  { value: "send", label: "以你的名义发消息或邮件" },
  { value: "spend", label: "购买、付款或预订" }
];
const levels: ReadonlyArray<{ value: PersonalPermissionLevel; label: string }> = [
  { value: "allow", label: "可以" },
  { value: "ask", label: "先问我" },
  { value: "never", label: "不可以" }
];
const receiptOptions: ReadonlyArray<{ value: string; label: string }> = [
  { value: "👀", label: "👀" },
  { value: "👍", label: "👍" },
  { value: "💪", label: "💪" },
  { value: "off", label: "不加" }
];
const defaultQuietHours = { start: "22:00", end: "08:00" };

const errorText = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason);

export function SettingsPersonal({ personalProjectId, onOpenSession, onMainChanged }: {
  /** 个人助手还没用过时为空：此时没有后台运行可列。 */
  personalProjectId?: string;
  onOpenSession?(projectId: string, sessionId: string): void;
  onMainChanged?(main: { projectId: string; sessionId: string }): void;
}): React.JSX.Element {
  const [settings, setSettings] = useState<DesktopPersonalSettings>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [past, setPast] = useState<DesktopPersonalPastMain[]>();
  const [preferences, setPreferences] = useState<PersonalPreference[]>();
  const [preferenceDraft, setPreferenceDraft] = useState("");
  const overview = usePersonalOverview(personalProjectId !== undefined);
  const [switching, setSwitching] = useState(false);
  const mounted = useRef(true);

  const loadPast = useCallback(async (): Promise<void> => {
    try {
      const items = await window.biny.personalPastMains();
      if (mounted.current) setPast(items);
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void window.biny.personalSettings()
      .then((value) => { if (mounted.current) setSettings(value); })
      .catch((reason: unknown) => { if (mounted.current) setError(errorText(reason)); });
    void loadPast();
    void window.biny.personalPreferences()
      .then((items) => { if (mounted.current) setPreferences(items); })
      .catch((reason: unknown) => { if (mounted.current) setError(errorText(reason)); });
    return () => { mounted.current = false; };
  }, [loadPast]);

  const changePreferences = (work: () => Promise<PersonalPreference[]>): void => {
    setError(undefined);
    void work()
      .then((items) => { if (mounted.current) setPreferences(items); })
      .catch((reason: unknown) => { if (mounted.current) setError(errorText(reason)); });
  };
  const addPreference = (): void => {
    const text = preferenceDraft.trim();
    if (!text) return;
    setPreferenceDraft("");
    changePreferences(async () => await window.biny.personalAddPreference(text));
  };

  /** 新建或切回主对话后打开它；设置页随之关闭。 */
  const changeMain = (work: () => Promise<{ projectId: string; sessionId: string }>): void => {
    setSwitching(true);
    setError(undefined);
    void work()
      .then((main) => {
        onMainChanged?.(main);
        if (onOpenSession) onOpenSession(main.projectId, main.sessionId);
        else return loadPast();
      })
      .catch((reason: unknown) => { if (mounted.current) setError(errorText(reason)); })
      .finally(() => { if (mounted.current) setSwitching(false); });
  };

  const save = (work: () => Promise<DesktopPersonalSettings>): void => {
    setSaving(true);
    setError(undefined);
    void work()
      .then((next) => { if (mounted.current) setSettings(next); })
      .catch((reason: unknown) => { if (mounted.current) setError(errorText(reason)); })
      .finally(() => { if (mounted.current) setSaving(false); });
  };
  const update = (patch: DesktopPersonalSettingsPatch): void => save(async () => await window.biny.personalUpdateSettings(patch));
  const setCheckIn = (value: boolean): void => save(async () => {
    const checkIn = await window.biny.personalSetCheckIn(value);
    return { ...(settings ?? await window.biny.personalSettings()), checkIn };
  });

  const disabled = saving || settings === undefined;
  const runs = overview.overview?.runs.filter(run => run.kind === "dispatch");
  const now = new Date();
  const quietHours = settings?.quietHours;
  return (
    <div className="settings-preferences">
      <section className="settings-preference-section" id="personal-main">
        <h3>主对话</h3>
        <div className="settings-row-group" aria-busy={switching}>
          <div className="settings-preference-row">
            <div className="settings-row-copy">
              <strong>新对话</strong>
              <p>换一条空的主对话，现在这条进「过去的主对话」。也可以在侧栏任意会话上右键「设为主对话」。</p>
            </div>
            <button className="settings-action settings-secondary-button" disabled={switching} onClick={() => changeMain(async () => await window.biny.personalNewMain())} type="button">
              <Icon name="add" size={14} /> 新对话
            </button>
          </div>
        </div>
        {past?.length ? (
          <div className="settings-automation-list" aria-label="过去的主对话">
            {past.map(item => (
              <div className="settings-automation-card" key={`${item.projectId}:${item.sessionId}`}>
                <div className="settings-automation-row">
                  <div className="settings-automation-copy">
                    <strong title={item.title}>{item.title}</strong>
                    <small>{[item.projectName, `${new Date(item.endedAt).toLocaleDateString()} 换下`].filter(Boolean).join(" · ")}</small>
                  </div>
                  <div className="settings-automation-actions">
                    <button className="settings-action settings-secondary-button" disabled={switching} onClick={() => changeMain(async () => await window.biny.personalSetMain(item.projectId, item.sessionId))} type="button">
                      切回
                    </button>
                    <button aria-label="打开对话" className="settings-action settings-automation-icon" disabled={!onOpenSession}
                      onClick={() => onOpenSession?.(item.projectId, item.sessionId)} title="打开对话" type="button">
                      <Icon name="message" size={16} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </section>
      <section className="settings-preference-section" id="personal-assistant" tabIndex={-1}>
        <h3>主动联系</h3>
        <div className="settings-row-group" aria-busy={disabled}>
          <SettingsSwitch
            disabled={disabled}
            checked={settings?.checkIn ?? false}
            detail="每天 9:30、13:30、17:30、21:30 看看有没有该提醒你的事，有才在个人助手里说，没事不打扰。Biny 需要保持打开。"
            label="主动问候"
            onChange={setCheckIn}
          />
          <SettingsSwitch
            disabled={disabled}
            checked={settings?.reportResults ?? true}
            detail="派到后台的任务做完后，在主对话里告诉你结果。关闭后等你下次说话时再一起说。"
            label="后台做完告诉我"
            onChange={(reportResults) => update({ reportResults })}
          />
          <SettingsSwitch
            disabled={disabled}
            checked={quietHours !== null && quietHours !== undefined}
            detail="这段时间里后台结果照常记下、贴进主对话，但电脑和手机都不弹通知。"
            label="安静时段"
            onChange={(on) => update({ quietHours: on ? defaultQuietHours : null })}
          />
          {quietHours ? (
            <div className="settings-preference-row">
              <div className="settings-row-copy"><strong>从</strong></div>
              <input aria-label="安静时段开始" className="settings-field" disabled={disabled} type="time" value={quietHours.start}
                onChange={(event) => { if (event.target.value) update({ quietHours: { ...quietHours, start: event.target.value } }); }} />
              <div className="settings-row-copy"><strong>到</strong></div>
              <input aria-label="安静时段结束" className="settings-field" disabled={disabled} type="time" value={quietHours.end}
                onChange={(event) => { if (event.target.value) update({ quietHours: { ...quietHours, end: event.target.value } }); }} />
            </div>
          ) : null}
          <div className="settings-preference-row">
            <div className="settings-row-copy">
              <strong>回执表情</strong>
              <p>主对话里 Biny 开始动手做你交代的事时，在你那条消息上挂一个表情。消息上已经有表情时不加。</p>
            </div>
            <SettingsSegmentedControl
              disabled={disabled}
              label="回执表情"
              options={receiptOptions}
              value={settings?.receiptEmoji ?? "off"}
              onChange={(value) => update({ receiptEmoji: value === "off" ? null : value })}
            />
          </div>
        </div>
      </section>
      <SettingsMacNotifications />
      <section className="settings-preference-section" id="personal-preferences">
        <h3>主动偏好</h3>
        <div className="settings-row-group">
          <div className="settings-preference-row">
            <div className="settings-row-copy"><p>Biny 主动联系你和做例行任务时按这些来。在对话里说「以后别提醒我…」也会记到这里。</p></div>
          </div>
          {preferences?.map(item => (
            <div className="settings-preference-row" key={item.id}>
              <div className="settings-row-copy"><strong>{item.text}</strong></div>
              <button aria-label={`删除「${item.text}」`} className="settings-action settings-automation-icon" onClick={() => changePreferences(async () => await window.biny.personalRemovePreference(item.id))} title="删除" type="button">
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))}
          <form className="settings-preference-row" onSubmit={(event) => { event.preventDefault(); addPreference(); }}>
            <input aria-label="新的偏好" className="settings-field" maxLength={200} onChange={(event) => setPreferenceDraft(event.target.value)} placeholder="例如：周末不要提醒工作上的事" value={preferenceDraft} />
            <button className="settings-action settings-secondary-button" disabled={!preferenceDraft.trim()} type="submit"><Icon name="add" size={14} /> 添加</button>
          </form>
        </div>
      </section>
      <section className="settings-preference-section" id="personal-permissions">
        <h3>你不在时</h3>
        <div className="settings-row-group" aria-busy={disabled}>
          <div className="settings-preference-row">
            <div className="settings-row-copy"><p>主动问候、定时任务和派到后台的任务按这里执行。你在对话里直接让它做的事，照常按工具审批确认。</p></div>
          </div>
          {categories.map(category => (
            <div className="settings-preference-row" key={category.value}>
              <div className="settings-row-copy"><strong>{category.label}</strong></div>
              <SettingsSegmentedControl
                disabled={disabled}
                label={category.label}
                options={levels}
                value={settings?.permissions[category.value] ?? "ask"}
                onChange={(level) => update({ permissions: { [category.value]: level } })}
              />
            </div>
          ))}
        </div>
      </section>
      {personalProjectId ? (
        <section className="settings-preference-section" id="personal-tasks">
          <h3>后台运行</h3>
          {runs === undefined ? <p className="settings-inline-status" role="status">{overview.error ?? "正在读取…"}</p> : null}
          {runs?.length === 0 ? (
            <div className="settings-automations-empty">
              <strong>还没有后台运行</strong>
              <p>在个人助手里交代要花点时间的事，它会派到后台去做，做完在主对话里告诉你。</p>
            </div>
          ) : null}
          <div className="settings-automation-list">
            {runs?.map(run => (
              <div className="settings-automation-card" key={run.id} aria-busy={overview.acting === `stop:${run.id}`}>
                <div className="settings-automation-row">
                  <div className="settings-automation-copy">
                    <strong title={run.title}>{run.title}</strong>
                    <small className={run.status === "failed" ? "is-error" : undefined}>
                      {[personalRunStatusText(run), personalAgo(run, now), personalCost(run.costUsd)].filter(Boolean).join(" · ")}
                    </small>
                  </div>
                  <div className="settings-automation-actions">
                    {run.status === "running" || run.status === "waiting" ? (
                      <button className="settings-action settings-secondary-button" disabled={overview.acting !== undefined} onClick={() => void overview.act(`stop:${run.id}`, { kind: "stop-run", runId: run.id })} type="button">
                        <Icon name="stop" size={14} /> 停止
                      </button>
                    ) : null}
                    <button aria-label="打开对话" className="settings-action settings-automation-icon" disabled={!run.projectId || !run.sessionId || !onOpenSession}
                      onClick={() => { if (run.projectId && run.sessionId) onOpenSession?.(run.projectId, run.sessionId); }} title="打开对话" type="button">
                      <Icon name="message" size={16} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {error ? <div className="settings-inline-error"><p role="alert">{error}</p></div> : null}
    </div>
  );
}
