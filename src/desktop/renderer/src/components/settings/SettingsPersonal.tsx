/**
 * 设置「个人助手」页：主动问候与结果回报、用户不在场时各类操作的档位，以及派到后台的任务。
 * 每项修改即时生效：主进程写入个人助手状态，并同步给个人助手工作区的 Host。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopPersonalSettings, DesktopPersonalSettingsPatch } from "../../../../protocol.js";
import { Icon } from "../Icon.js";
import { SettingsSegmentedControl } from "./SettingsSegmentedControl.js";
import { SettingsSwitch } from "./SettingsSwitch.js";
import { personalTaskItems, personalTaskStatusText, type PersonalTaskItem } from "./personalTasks.js";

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
/** 有任务在跑时定期刷新列表，全部结束后停止。 */
const taskRefreshMs = 5_000;

const errorText = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason);

export function SettingsPersonal({ personalProjectId, onOpenSession }: {
  /** 个人助手还没用过时为空：此时没有后台任务可列。 */
  personalProjectId?: string;
  onOpenSession?(projectId: string, sessionId: string): void;
}): React.JSX.Element {
  const [settings, setSettings] = useState<DesktopPersonalSettings>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [tasks, setTasks] = useState<PersonalTaskItem[]>();
  const [stopping, setStopping] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void window.biny.personalSettings()
      .then((value) => { if (mounted.current) setSettings(value); })
      .catch((reason: unknown) => { if (mounted.current) setError(errorText(reason)); });
    return () => { mounted.current = false; };
  }, []);

  const loadTasks = useCallback(async (): Promise<void> => {
    if (!personalProjectId) return;
    try {
      const projection = await window.biny.runtimeProjection(personalProjectId);
      if (!mounted.current) return;
      setTasks(personalTaskItems(projection.tasks));
      setNow(Date.now());
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    }
  }, [personalProjectId]);

  useEffect(() => { void loadTasks(); }, [loadTasks]);
  const running = tasks?.some(task => task.active) === true;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { void loadTasks(); }, taskRefreshMs);
    return () => clearInterval(timer);
  }, [loadTasks, running]);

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

  const stop = (task: PersonalTaskItem): void => {
    if (!personalProjectId) return;
    setStopping(task.taskRunId);
    setError(undefined);
    void window.biny.runtimeMutation(personalProjectId, "task.cancel", { taskRunId: task.taskRunId, reason: "Stopped from personal assistant settings." })
      .then(() => loadTasks())
      .catch((reason: unknown) => { if (mounted.current) setError(errorText(reason)); })
      .finally(() => { if (mounted.current) setStopping(undefined); });
  };

  const disabled = saving || settings === undefined;
  return (
    <div className="settings-preferences">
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
          <h3>后台任务</h3>
          {tasks === undefined ? <p className="settings-inline-status" role="status">正在读取…</p> : null}
          {tasks?.length === 0 ? (
            <div className="settings-automations-empty">
              <strong>还没有后台任务</strong>
              <p>在个人助手里交代要花点时间的事，它会派到后台去做。</p>
            </div>
          ) : null}
          <div className="settings-automation-list">
            {tasks?.map(task => (
              <div className="settings-automation-card" key={task.taskRunId} aria-busy={stopping === task.taskRunId}>
                <div className="settings-automation-row">
                  <div className="settings-automation-copy">
                    <strong title={task.title}>{task.title}</strong>
                    <small className={task.status === "failed" ? "is-error" : undefined}>{personalTaskStatusText(task, now)}</small>
                  </div>
                  <div className="settings-automation-actions">
                    {task.active ? (
                      <button className="settings-action settings-secondary-button" disabled={stopping !== undefined} onClick={() => stop(task)} type="button">
                        <Icon name="stop" size={14} /> 停止
                      </button>
                    ) : null}
                    <button aria-label="打开对话" className="settings-action settings-automation-icon" disabled={!task.sessionId || !onOpenSession}
                      onClick={() => { if (task.sessionId) onOpenSession?.(personalProjectId, task.sessionId); }} title="打开对话" type="button">
                      <Icon name="message" size={15} />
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
