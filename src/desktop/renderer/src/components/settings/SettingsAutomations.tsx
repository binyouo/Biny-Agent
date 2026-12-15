/**
 * 设置「定时任务」页：列出所有项目的定时任务，可立即运行、查看最近运行、打开或改绑对话、编辑、删除和启停，
 * 也可新建。所有写操作经各项目 Host 执行；只是查看时不为未运行的项目启动 Host。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { personalCheckInAutomationId, type DesktopAutomationItem, type DesktopAutomationOverview, type DesktopProject, type DesktopRuntimeMutation, type DesktopSessionSummary } from "../../../../protocol.js";
import { Icon } from "../Icon.js";
import { SettingsDetailLayer } from "./SettingsDetailLayer.js";
import {
  automationDraftFromItem, automationDraftInput, automationLastText, automationNextText, automationRebindInput, automationRunFeedback, automationRunNotice,
  automationRunText, automationScheduleText, newAutomationDraft, type AutomationDraft, type AutomationDraftError
} from "./automationText.js";
import { NativeSelect } from "../NativeSelect.js";

interface SettingsAutomationsProps {
  active: boolean;
  projects: DesktopProject[];
  /** 个人助手工作区对应的项目；新建任务默认放进它的主对话。 */
  personalProjectId?: string;
  onOpenSession?(projectId: string, sessionId: string): void;
  onNotify?(message: string): void;
}

/** 新建任务的位置：个人助手主对话，或某个项目（每次在新会话中运行）。 */
const personalLocation = "personal";

const keyOf = (item: DesktopAutomationItem): string => `${item.projectId}:${item.automationId}`;
const errorText = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason);

export function SettingsAutomations({ active, projects, personalProjectId, onOpenSession, onNotify }: SettingsAutomationsProps): React.JSX.Element {
  const [overview, setOverview] = useState<DesktopAutomationOverview>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const [editing, setEditing] = useState<{ item?: DesktopAutomationItem }>();
  const [deleting, setDeleting] = useState<DesktopAutomationItem>();
  const [moving, setMoving] = useState<DesktopAutomationItem>();
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const current = ++request.current;
    try {
      const next = await window.biny.automationOverview();
      if (current === request.current) { setOverview(next); setError(undefined); setNow(Date.now()); }
    } catch (reason) {
      if (current === request.current) setError(errorText(reason));
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    // 「多久后运行」与运行状态随时间变化，页面打开期间每分钟刷新一次。
    const timer = setInterval(() => { void load(); }, 60_000);
    return () => { clearInterval(timer); };
  }, [active, load]);

  /** 执行一次写操作并刷新列表；失败时抛给调用方决定在哪里显示。 */
  const perform = async (key: string, work: () => Promise<unknown>): Promise<void> => {
    setBusy(key);
    try {
      await work();
      await load();
    } finally { setBusy(undefined); }
  };
  const mutateInline = (item: DesktopAutomationItem, operation: DesktopRuntimeMutation): void => {
    setError(undefined);
    void perform(keyOf(item), async () => {
      const result = await window.biny.runtimeMutation(item.projectId, operation, { automationId: item.automationId });
      if (operation === "automation.run") onNotify?.(automationRunFeedback(result));
    }).catch((reason: unknown) => setError(errorText(reason)));
  };
  const toggle = (item: DesktopAutomationItem, enabled: boolean): void => {
    // 主动问候由个人助手开关维护，启停也走那里，两处状态才一致。
    if (item.automationId === personalCheckInAutomationId) {
      setError(undefined);
      void perform(keyOf(item), async () => await window.biny.personalSetCheckIn(enabled)).catch((reason: unknown) => setError(errorText(reason)));
      return;
    }
    mutateInline(item, enabled ? "automation.resume" : "automation.pause");
  };

  const save = async (draft: AutomationDraft, location: string): Promise<void> => {
    const item = editing?.item;
    if (item) {
      const input = automationDraftInput(draft, item.sessionId);
      if ("field" in input) throw new Error(input.message);
      await perform(keyOf(item), async () => await window.biny.runtimeMutation(item.projectId, "automation.update", { ...input, automationId: item.automationId }));
    } else {
      const input = automationDraftInput(draft, undefined);
      if ("field" in input) throw new Error(input.message);
      await perform("new", async () => {
        const projectId = location === personalLocation ? (await window.biny.personalMain()).projectId : location;
        return await window.biny.runtimeMutation(projectId, "automation.create", input);
      });
    }
    setEditing(undefined);
  };
  const rebind = async (item: DesktopAutomationItem, sessionId: string): Promise<void> => {
    await perform(keyOf(item), async () => await window.biny.runtimeMutation(item.projectId, "automation.update", { ...automationRebindInput(item, sessionId), automationId: item.automationId }));
    setMoving(undefined);
  };
  const remove = async (item: DesktopAutomationItem): Promise<void> => {
    await perform(keyOf(item), async () => await window.biny.runtimeMutation(item.projectId, "automation.delete", { automationId: item.automationId }));
    setDeleting(undefined);
  };

  const locations = [
    ...(personalProjectId ? [{ value: personalLocation, label: "个人助手 · 每次在新会话中运行" }] : []),
    ...projects.filter(project => !project.missing && project.id !== personalProjectId).map(project => ({ value: project.id, label: `${project.name} · 每次在新会话中运行` }))
  ];
  return (
    <div className="settings-preferences settings-automations">
      <div className="settings-automations-toolbar">
        <button className="settings-action settings-secondary-button" disabled={!locations.length} onClick={() => setEditing({})} type="button">
          <Icon name="add" size={14} /> 新建任务
        </button>
      </div>
      {error ? <div className="settings-inline-error"><p role="alert">{error}</p></div> : null}
      {overview?.failures.map(failure => <div className="settings-inline-error" key={failure.projectId}><p role="alert">{failure.projectName}：{failure.error}</p></div>)}
      {overview && overview.items.length === 0 ? (
        <div className="settings-automations-empty">
          <strong>没有定时任务</strong>
          <p>让 Biny 按计划做事即可创建，例如“每天早上 9 点总结我的收件箱”。</p>
        </div>
      ) : null}
      {!overview && !error ? <p className="settings-inline-status" role="status">正在读取…</p> : null}
      <div className="settings-automation-list">
        {overview?.items.map(item => {
          const key = keyOf(item);
          const checkIn = item.automationId === personalCheckInAutomationId;
          const notice = automationRunNotice(item.runs[0]);
          const locked = busy !== undefined;
          return (
            <section className="settings-automation-card" key={key} aria-busy={busy === key}>
              <div className="settings-automation-row">
                <div className="settings-automation-copy">
                  <strong title={item.prompt}>{item.name}</strong>
                  <small>{[automationScheduleText(item), automationNextText(item, now), automationLastText(item, now), item.projectId === personalProjectId ? undefined : item.projectName].filter(Boolean).join(" · ")}</small>
                  {notice ? <small className={item.runs[0]?.status === "failed" ? "is-error" : undefined} title={notice}>{notice}</small> : null}
                </div>
                <div className="settings-automation-actions">
                  <button className="settings-action settings-secondary-button" disabled={locked} onClick={() => mutateInline(item, "automation.run")} type="button">
                    <Icon name="play" size={14} /> 立即运行
                  </button>
                  <IconButton expanded={expanded === key} icon="clock" label="最近运行" onClick={() => setExpanded(expanded === key ? undefined : key)} />
                  <IconButton disabled={!item.sessionId || !onOpenSession} icon="message" label={item.sessionId ? "打开对话" : "每次在新会话中运行"} onClick={() => { if (item.sessionId) onOpenSession?.(item.projectId, item.sessionId); }} />
                  <IconButton disabled={locked || checkIn} icon="swap" label={checkIn ? "主动问候每次单独运行，有事才贴进个人助手主对话" : "移到其他对话"} onClick={() => setMoving(item)} />
                  <IconButton disabled={locked || checkIn} icon="edit" label={checkIn ? "主动问候在设置的「个人助手」页开关" : "编辑"} onClick={() => setEditing({ item })} />
                  <IconButton danger disabled={locked || checkIn} icon="trash" label="删除" onClick={() => setDeleting(item)} />
                  <input aria-checked={item.status === "active"} aria-label={item.status === "active" ? "停用" : "启用"} checked={item.status === "active"} className="settings-switch"
                    disabled={locked || (item.status !== "active" && item.status !== "paused")} onChange={event => toggle(item, event.target.checked)} role="switch" type="checkbox" />
                </div>
              </div>
              {expanded === key ? (
                <div className="settings-automation-runs">
                  <strong>最近运行</strong>
                  <ol>
                    {item.runs.length ? item.runs.map(run => (
                      <li key={run.fireId} className={run.status === "failed" ? "is-error" : undefined}>{automationRunText(run, now)}{run.error ? <span title={run.error}> · {run.error}</span> : null}</li>
                    )) : <li>尚未运行</li>}
                  </ol>
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
      {editing ? (
        <AutomationDialog
          busy={busy !== undefined}
          initial={editing.item ? automationDraftFromItem(editing.item) : newAutomationDraft()}
          locations={editing.item ? undefined : locations}
          onCancel={() => setEditing(undefined)}
          onSave={save}
          title={editing.item ? "编辑定时任务" : "新建定时任务"}
        />
      ) : null}
      {deleting ? (
        <ConfirmDelete busy={busy !== undefined} item={deleting} onCancel={() => setDeleting(undefined)} onConfirm={() => remove(deleting)} />
      ) : null}
      {moving ? (
        <MoveDialog busy={busy !== undefined} item={moving} onCancel={() => setMoving(undefined)} onPick={sessionId => rebind(moving, sessionId)} />
      ) : null}
    </div>
  );
}

function IconButton({ icon, label, onClick, disabled = false, danger = false, expanded }: {
  icon: "clock" | "message" | "swap" | "edit" | "trash";
  label: string;
  onClick(): void;
  disabled?: boolean;
  danger?: boolean;
  expanded?: boolean;
}): React.JSX.Element {
  return (
    <button aria-expanded={expanded} aria-label={label} className={`settings-action settings-automation-icon${danger ? " is-danger" : ""}`} disabled={disabled} onClick={onClick} title={label} type="button">
      <Icon name={icon} size={16} />
    </button>
  );
}

function AutomationDialog({ title, initial, locations, busy, onCancel, onSave }: {
  title: string;
  initial: AutomationDraft;
  /** 只在新建时选择位置；编辑时位置不变，改绑对话用「移到其他对话」。 */
  locations?: Array<{ value: string; label: string }>;
  busy: boolean;
  onCancel(): void;
  onSave(draft: AutomationDraft, location: string): Promise<void>;
}): React.JSX.Element {
  const [draft, setDraft] = useState(initial);
  const [location, setLocation] = useState(locations?.[0]?.value ?? "");
  const [problem, setProblem] = useState<AutomationDraftError>();
  const [saveError, setSaveError] = useState<string>();
  const set = (patch: Partial<AutomationDraft>): void => { setDraft(current => ({ ...current, ...patch })); setProblem(undefined); };
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const submit = (event: React.FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    // 这里只校验表单本身；绑定哪个对话在保存时按位置确定。
    const checked = automationDraftInput(draft, undefined);
    if ("field" in checked) { setProblem(checked); return; }
    setSaveError(undefined);
    void onSave(draft, location).catch((reason: unknown) => setSaveError(errorText(reason)));
  };

  return (
    <SettingsDetailLayer busy={busy} dirty={dirty} onClose={onCancel}>
      <form aria-labelledby="automation-dialog-title" aria-modal="true" className="settings-confirm-panel settings-automation-dialog" onSubmit={submit} role="dialog">
        <h3 id="automation-dialog-title">{title}</h3>
        <label className="settings-automation-field">
          <span>要做什么<em aria-hidden="true">*</em></span>
          <textarea aria-invalid={problem?.field === "prompt"} className="settings-field" data-settings-detail-autofocus placeholder="总结我的未读邮件" rows={4} value={draft.prompt} onChange={event => set({ prompt: event.target.value })} />
          {problem?.field === "prompt" ? <small className="is-error" role="alert">{problem.message}</small> : null}
        </label>
        <div className="settings-automation-field">
          <span id="automation-when-label">时间<em aria-hidden="true">*</em></span>
          <div className="settings-automation-when" role="group" aria-labelledby="automation-when-label">
            <NativeSelect aria-label="重复方式" className="settings-field" value={draft.when} onChange={event => set({ when: event.target.value as AutomationDraft["when"] })}>
              <option value="daily">每天</option>
              <option value="weekdays">工作日</option>
              <option value="interval">每隔</option>
              <option value="once">一次</option>
              <option value="cron">Cron 表达式</option>
            </NativeSelect>
            {draft.when === "daily" || draft.when === "weekdays" ? (
              <input aria-invalid={problem?.field === "when"} aria-label="时刻" className="settings-field settings-automation-clock" placeholder="09:00" value={draft.clock} onChange={event => set({ clock: event.target.value })} />
            ) : null}
            {draft.when === "interval" ? <>
              <input aria-invalid={problem?.field === "when"} aria-label="间隔" className="settings-field settings-automation-every" inputMode="numeric" value={draft.every} onChange={event => set({ every: event.target.value })} />
              <NativeSelect aria-label="间隔单位" className="settings-field settings-automation-unit" value={draft.unit} onChange={event => set({ unit: event.target.value as AutomationDraft["unit"] })}>
                <option value="milliseconds">毫秒</option>
                <option value="seconds">秒</option>
                <option value="minutes">分钟</option>
                <option value="hours">小时</option>
                <option value="days">天</option>
              </NativeSelect>
            </> : null}
            {draft.when === "once" ? (
              <input aria-invalid={problem?.field === "when"} aria-label="日期和时间" className="settings-field settings-automation-at" placeholder="2026-12-04 09:00" value={draft.at} onChange={event => set({ at: event.target.value })} />
            ) : null}
            {draft.when === "cron" ? (
              <input aria-invalid={problem?.field === "when"} aria-label="Cron 表达式" className="settings-field settings-automation-cron" placeholder="分 时 日 月 周" value={draft.cron} onChange={event => set({ cron: event.target.value })} />
            ) : null}
          </div>
          {problem?.field === "when" ? <small className="is-error" role="alert">{problem.message}</small> : null}
        </div>
        <label className="settings-automation-field">
          <span>名称</span>
          <input className="settings-field" maxLength={120} value={draft.name} onChange={event => set({ name: event.target.value })} />
        </label>
        {locations && locations.length > 1 ? (
          <label className="settings-automation-field">
            <span>在哪里运行</span>
            <NativeSelect className="settings-field" value={location} onChange={event => setLocation(event.target.value)}>
              {locations.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </NativeSelect>
          </label>
        ) : null}
        {saveError ? <p className="settings-automation-dialog-error" role="alert">{saveError}</p> : null}
        <div className="settings-confirm-actions">
          <button disabled={busy} onClick={onCancel} type="button">取消</button>
          <button aria-busy={busy} disabled={busy || !draft.prompt.trim()} type="submit">保存</button>
        </div>
      </form>
    </SettingsDetailLayer>
  );
}

function ConfirmDelete({ item, busy, onCancel, onConfirm }: { item: DesktopAutomationItem; busy: boolean; onCancel(): void; onConfirm(): Promise<void> }): React.JSX.Element {
  const [failure, setFailure] = useState<string>();
  return (
    <SettingsDetailLayer busy={busy} onClose={onCancel}>
      <section aria-describedby="automation-delete-description" aria-labelledby="automation-delete-title" aria-modal="true" className="settings-confirm-panel" role="alertdialog">
        <h3 id="automation-delete-title">删除这个定时任务？</h3>
        <p id="automation-delete-description">「{item.name}」不会再运行。已经写出的对话会保留。</p>
        {failure ? <p className="settings-automation-dialog-error" role="alert">{failure}</p> : null}
        <div className="settings-confirm-actions">
          <button className="settings-action settings-secondary-button ghost-button" disabled={busy} onClick={onCancel} type="button">取消</button>
          <button aria-busy={busy} className="settings-action settings-secondary-button ghost-button is-danger" disabled={busy} onClick={() => { setFailure(undefined); void onConfirm().catch((reason: unknown) => setFailure(errorText(reason))); }} type="button">删除</button>
        </div>
      </section>
    </SettingsDetailLayer>
  );
}

/** 在任务所属项目的对话里挑一个改绑；只读第一页最近对话，搜索在已读到的标题里过滤。 */
function MoveDialog({ item, busy, onCancel, onPick }: { item: DesktopAutomationItem; busy: boolean; onCancel(): void; onPick(sessionId: string): Promise<void> }): React.JSX.Element {
  const [sessions, setSessions] = useState<DesktopSessionSummary[]>();
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.biny.listSessionTreePage(item.projectId, { limit: 50, includePinnedSessions: true })
      .then(page => {
        if (!current) return;
        const all = new Map([...(page.pinnedSessions ?? []), ...page.sessions].map(session => [session.id, session]));
        setSessions([...all.values()]);
      })
      .catch((reason: unknown) => { if (current) setFailure(errorText(reason)); });
    return () => { current = false; };
  }, [item.projectId]);
  const visible = (sessions ?? []).filter(session => session.id !== item.sessionId && session.title.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <SettingsDetailLayer busy={busy} onClose={onCancel}>
      <section aria-labelledby="automation-move-title" aria-modal="true" className="settings-confirm-panel settings-automation-move" role="dialog">
        <h3 id="automation-move-title">移到其他对话</h3>
        <input aria-label="搜索对话" className="settings-field" data-settings-detail-autofocus placeholder="搜索对话" value={query} onChange={event => setQuery(event.target.value)} />
        {failure ? <p className="settings-automation-dialog-error" role="alert">{failure}</p> : null}
        {sessions === undefined && !failure ? <p className="settings-inline-status" role="status">正在读取…</p> : null}
        {sessions !== undefined && visible.length === 0 ? <p className="settings-inline-status">没有对话</p> : null}
        <ul className="settings-automation-move-list">
          {visible.map(session => (
            <li key={session.id}>
              <button disabled={busy} onClick={() => { setFailure(undefined); void onPick(session.id).catch((reason: unknown) => setFailure(errorText(reason))); }} type="button">{session.title}</button>
            </li>
          ))}
        </ul>
        <div className="settings-confirm-actions settings-automation-move-actions">
          <button disabled={busy} onClick={onCancel} type="button">取消</button>
        </div>
      </section>
    </SettingsDetailLayer>
  );
}
