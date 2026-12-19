/**
 * 个人助手的整页视图：标题栏「对话 / 今日 / 例行任务」切换，今日和例行任务整页替换对话区；
 * 输入框左下角的「N 个在运行」点开是运行中的任务。数据来自 usePersonalOverview，操作经主进程转给个人助手的 Host。
 */
import { useEffect, useRef, useState } from "react";
import { personalRunStatusText, type PersonalOverviewRoutine, type PersonalOverviewRun } from "../../../../../runtime/personalOverview.js";
import { Icon } from "../Icon.js";
import type { PersonalOverviewState } from "./usePersonalOverview.js";
import {
  personalAgo, personalClock, personalCost, personalDateTitle, personalDayContent, personalKindText, personalNextText, personalWhen, type PersonalDay
} from "./personalText.js";

export type PersonalView = "chat" | "today" | "routines";

const views: ReadonlyArray<{ value: PersonalView; label: string }> = [
  { value: "chat", label: "对话" },
  { value: "today", label: "今日" },
  { value: "routines", label: "例行任务" }
];

/** 标题栏居中的切换；今日有要你处理的事时带一个点。 */
export function PersonalViewSwitch({ view, onView, attention }: { view: PersonalView; onView(view: PersonalView): void; attention: boolean }): React.JSX.Element {
  return (
    <div className="biny-personal-switch" role="tablist" aria-label="个人助手">
      {views.map(item => (
        <button aria-selected={view === item.value} className={view === item.value ? "is-on" : undefined} key={item.value}
          onClick={() => onView(item.value)} role="tab" type="button">
          {item.label}{item.value === "today" && attention ? <span aria-label="有事等你处理" className="biny-personal-badge" /> : null}
        </button>
      ))}
    </div>
  );
}

interface PageProps {
  state: PersonalOverviewState;
  onOpenSession(projectId: string, sessionId: string): void;
  /** 回到对话：点开一条已经贴进主对话的结论时用。 */
  onOpenChat(): void;
}

function ApprovalRows({ state, onOpenSession }: Pick<PageProps, "state" | "onOpenSession">): React.JSX.Element {
  return <>
    {state.overview?.approvals.map(approval => {
      const key = `approval:${approval.requestId}`;
      return (
        <div className="biny-personal-row" key={key} aria-busy={state.acting === key}>
          <span className="biny-personal-icon is-wait"><Icon name="hand" size={15} /></span>
          <div className="biny-personal-row-copy">
            <div className="biny-personal-row-head"><b>{approval.title}</b></div>
            <p>{["等你确认", approval.detail, approval.preview, approval.source ? `来自 ${approval.source}` : undefined].filter(Boolean).join(" · ")}</p>
            <div className="biny-personal-actions">
              {approval.needsConfirmation ? (
                <button className="settings-action settings-secondary-button" onClick={() => onOpenSession(approval.projectId, approval.sessionId)} type="button">打开处理</button>
              ) : <>
                <button className="settings-action settings-secondary-button" disabled={state.acting !== undefined}
                  onClick={() => void state.act(key, { kind: "approval", projectId: approval.projectId, requestId: approval.requestId, approved: false })} type="button">拒绝</button>
                <button className="settings-action settings-primary-button" disabled={state.acting !== undefined}
                  onClick={() => void state.act(key, { kind: "approval", projectId: approval.projectId, requestId: approval.requestId, approved: true })} type="button">批准</button>
              </>}
            </div>
          </div>
        </div>
      );
    })}
  </>;
}

export function PersonalTodayPage({ state, onOpenSession, onOpenChat }: PageProps): React.JSX.Element {
  const [day, setDay] = useState<PersonalDay>("today");
  const [showQuiet, setShowQuiet] = useState(false);
  const { overview } = state;
  const now = new Date();
  const content = overview ? personalDayContent(overview, day, now) : undefined;
  const titleDate = new Date(now);
  if (day === "yesterday") titleDate.setDate(now.getDate() - 1);
  const attention = (content?.approvals.length ?? 0) + (content?.failed.length ?? 0);
  const afternoon = content?.results.filter(result => new Date(result.createdAt).getHours() >= 12) ?? [];
  const morning = content?.results.filter(result => new Date(result.createdAt).getHours() < 12) ?? [];
  return (
    <div className="biny-personal-page">
      <div className="biny-personal-column biny-personal-plain">
        <div className="biny-personal-days">
          <div className="biny-personal-days-switch" role="tablist" aria-label="日期">
            {(["today", "yesterday", "earlier"] as const).map(value => (
              <button aria-selected={day === value} className={day === value ? "is-on" : undefined} key={value} onClick={() => { setDay(value); setShowQuiet(false); }} role="tab" type="button">
                {value === "today" ? "今天" : value === "yesterday" ? "昨天" : "更早"}
              </button>
            ))}
          </div>
        </div>
        <div className="biny-personal-day-title">
          <b>{day === "earlier" ? "更早" : personalDateTitle(titleDate)}</b>
          {content ? <small>{attention} 件等你处理 · {content.results.length} 条结果</small> : null}
        </div>
        {!overview ? <p className="biny-personal-empty" role="status">{state.error ?? "正在读取…"}</p> : null}
        {content && attention > 0 ? <>
          <h4 className="biny-personal-section">需要你处理 <span>{attention}</span></h4>
          {day === "today" ? <ApprovalRows state={state} onOpenSession={onOpenSession} /> : null}
          {content.failed.map(run => (
            <button className="biny-personal-row" key={`failed:${run.id}`} disabled={!run.projectId || !run.sessionId}
              onClick={() => { if (run.projectId && run.sessionId) onOpenSession(run.projectId, run.sessionId); }} type="button">
              <span className="biny-personal-icon is-fail"><Icon name="circle-alert" size={15} /></span>
              <div className="biny-personal-row-copy">
                <div className="biny-personal-row-head"><b>{run.title}</b><time>{personalClock(run.endedAt ?? run.startedAt)}</time></div>
                <p><span className="is-fail">失败</span> {run.summary ?? ""}</p>
              </div>
            </button>
          ))}
        </> : null}
        {[["下午", afternoon], ["上午", morning]].map(([label, items]) => (items as typeof afternoon).length ? (
          <div key={label as string}>
            <h4 className="biny-personal-section">{label as string}</h4>
            {(items as typeof afternoon).map(result => (
              <button className="biny-personal-row" key={result.key} onClick={onOpenChat} type="button">
                <span className="biny-personal-icon"><Icon name={result.kind === "task" ? "layers" : result.kind === "heartbeat" ? "bell" : result.kind === "message" ? "message" : "calendar-clock"} size={15} /></span>
                <div className="biny-personal-row-copy">
                  <div className="biny-personal-row-head"><b>{result.title}</b><time>{day === "earlier" ? personalWhen(result.createdAt, now) : personalClock(result.createdAt)}</time></div>
                  <p>{result.content}</p>
                </div>
              </button>
            ))}
          </div>
        ) : null)}
        {content?.quiet.length ? <>
          <button className="biny-personal-fold" onClick={() => setShowQuiet(value => !value)} type="button" aria-expanded={showQuiet}>
            <Icon name={showQuiet ? "chevron-up" : "chevron"} size={14} /> 还有 {content.quiet.length} 条没有新内容
          </button>
          {showQuiet ? content.quiet.map(result => (
            <div className="biny-personal-row is-quiet" key={result.key}>
              <span className="biny-personal-icon"><Icon name="check" size={15} /></span>
              <div className="biny-personal-row-copy">
                <div className="biny-personal-row-head"><b>{result.title}</b><time>{personalClock(result.createdAt)}</time></div>
                <p>没有新内容</p>
              </div>
            </div>
          )) : null}
        </> : null}
        {content && attention === 0 && content.results.length === 0 && content.quiet.length === 0 ? (
          <p className="biny-personal-empty">{day === "today" ? "今天还没有后台结果。例行任务和派到后台的事做完会出现在这里。" : "这一天没有后台结果。"}</p>
        ) : null}
        {overview && state.error ? <p className="biny-personal-error" role="alert">{state.error}</p> : null}
      </div>
    </div>
  );
}

interface RoutinesProps extends PageProps {
  /** 主对话的会话 ID：来源在这条里时写「你在主对话里…」。 */
  mainSessionId?: string;
  onOpenRules(): void;
  /** 新建：回到对话并在输入框里起个头。 */
  onCreate(): void;
}

export function PersonalRoutinesPage({ state, mainSessionId, onOpenSession, onOpenChat, onOpenRules, onCreate }: RoutinesProps): React.JSX.Element {
  const [detail, setDetail] = useState<Pick<PersonalOverviewRoutine, "projectId" | "automationId">>();
  const [showSessions, setShowSessions] = useState(false);
  const [allRuns, setAllRuns] = useState(false);
  const { overview } = state;
  const now = new Date();
  const routine = detail ? overview?.routines.find(item => item.projectId === detail.projectId && item.automationId === detail.automationId) : undefined;
  if (routine) return <RoutineDetail routine={routine} state={state} now={now} mainSessionId={mainSessionId} onBack={() => setDetail(undefined)} onOpenSession={onOpenSession} />;
  if (showSessions && overview) return (
    <div className="biny-personal-page">
      <div className="biny-personal-column biny-personal-detail">
        <button className="biny-personal-back" onClick={() => setShowSessions(false)} type="button"><Icon name="arrow-left" size={14} /> 例行任务</button>
        <h2>后台会话</h2>
        {overview.sessions.map(item => (
          <button key={`${item.projectId}:${item.sessionId}`} className="biny-personal-detail-run" type="button"
            onClick={() => onOpenSession(item.projectId, item.sessionId)}>
            <time>{personalWhen(item.startedAt, now)}</time><span>{item.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
  const running = overview?.runs.filter(run => run.status === "running").length ?? 0;
  const waiting = overview?.approvals.length ?? 0;
  const runs = overview ? (allRuns ? overview.runs : overview.runs.slice(0, 5)) : [];
  return (
    <div className="biny-personal-page">
      <div className="biny-personal-column">
        <p className="biny-personal-headline"><b>{overview?.routines.length ?? 0} 项例行任务。</b>做完会在对话里告诉你。</p>
        <div className="biny-personal-stat">
          <div><small>今天</small><b>{personalCost(overview?.costToday) ?? "$0"}</b></div>
          <div><small>{running} 个在运行 · {waiting} 件等你确认</small></div>
          <button className="settings-action settings-secondary-button" onClick={onOpenRules} type="button"><Icon name="shield" size={14} /> 规则</button>
        </div>
        {!overview ? <p className="biny-personal-empty" role="status">{state.error ?? "正在读取…"}</p> : null}
        {waiting > 0 ? <section className="biny-personal-box" aria-label="等你确认">
          <header><b>等你确认</b></header>
          <ApprovalRows state={state} onOpenSession={onOpenSession} />
        </section> : null}
        {overview?.runs.length ? (
          <section className="biny-personal-box" aria-label="后台运行">
            <header><b>后台运行</b>{overview.runs.length > 5 ? <button onClick={() => setAllRuns(value => !value)} type="button">{allRuns ? "收起" : "全部"}</button> : null}</header>
            {runs.map(run => <RunRow key={run.id} run={run} now={now} state={state} onOpenSession={onOpenSession} />)}
          </section>
        ) : null}
        {overview ? (
          <section className="biny-personal-box" aria-label="例行任务">
            <header><b>例行任务</b></header>
            {overview.routines.map(item => (
              <div className="biny-personal-routine" key={`${item.projectId}:${item.automationId}`}>
                <button className="biny-personal-routine-open" onClick={() => setDetail(item)} type="button">
                  <b>{item.name}</b>
                  <small>{[item.scheduleText, item.endText, item.status === "paused" ? "已暂停" : item.status !== "active" ? "已结束" : item.runs.length === 0 && !item.lastFireAt ? "尚未运行" : personalNextText(item.nextFireAt, now)].filter(Boolean).join(" · ")}</small>
                </button>
                <RoutineSwitch routine={item} state={state} />
              </div>
            ))}
            <footer>
              <button className="settings-action settings-secondary-button" onClick={onCreate} type="button"><Icon name="add" size={14} /> 新建</button>
              <small>或者直接在对话里说「每天…帮我…」</small>
              <span className="biny-personal-spacer" />
              <button type="button" disabled={!overview.sessions.length} onClick={() => setShowSessions(true)}>后台会话 {overview.sessions.length}</button>
            </footer>
          </section>
        ) : null}
        <button className="biny-personal-link" onClick={onOpenChat} type="button">回到对话</button>
        {overview && state.error ? <p className="biny-personal-error" role="alert">{state.error}</p> : null}
      </div>
    </div>
  );
}

function RoutineSwitch({ routine, state }: { routine: PersonalOverviewRoutine; state: PersonalOverviewState }): React.JSX.Element | null {
  if (routine.status !== "active" && routine.status !== "paused") return null;
  const key = `routine:${routine.automationId}`;
  const on = routine.status === "active";
  return (
    <input aria-checked={on} aria-label={on ? `暂停「${routine.name}」` : `恢复「${routine.name}」`} checked={on} className="settings-switch"
      disabled={state.acting !== undefined} role="switch" type="checkbox"
      onChange={() => void state.act(key, { kind: "routine", projectId: routine.projectId, automationId: routine.automationId, action: on ? "pause" : "resume" })} />
  );
}

function RunRow({ run, now, state, onOpenSession }: { run: PersonalOverviewRun; now: Date; state: PersonalOverviewState; onOpenSession(projectId: string, sessionId: string): void }): React.JSX.Element {
  const key = `stop:${run.id}`;
  const open = run.projectId && run.sessionId ? (): void => onOpenSession(run.projectId!, run.sessionId!) : undefined;
  return (
    <div className={`biny-personal-run${run.quiet ? " is-quiet" : ""}`} aria-busy={state.acting === key}>
      <button className="biny-personal-run-open" disabled={!open} onClick={open} type="button">
        <div className="biny-personal-row-head"><b>{run.title}</b><span className={`biny-personal-status is-${run.status}`}>{personalRunStatusText(run)}</span></div>
        {run.summary ? <p>{run.summary}</p> : null}
        <small>{run.project?.name ?? (run.kind === "dispatch" ? "派发" : "例行任务")} · {personalAgo(run, now)}</small>
      </button>
      {run.kind === "dispatch" && (run.status === "running" || run.status === "waiting") ? (
        <button className="settings-action settings-secondary-button" disabled={state.acting !== undefined} onClick={() => void state.act(key, { kind: "stop-run", runId: run.id })} type="button">停止</button>
      ) : null}
      {personalCost(run.costUsd) ? <span className="biny-personal-cost">{personalCost(run.costUsd)}</span> : null}
    </div>
  );
}

function RoutineDetail({ routine, state, now, mainSessionId, onBack, onOpenSession }: {
  routine: PersonalOverviewRoutine; state: PersonalOverviewState; now: Date; mainSessionId?: string; onBack(): void; onOpenSession(projectId: string, sessionId: string): void;
}): React.JSX.Element {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const key = `routine:${routine.automationId}`;
  const act = (action: "run" | "pause" | "resume" | "delete"): void => {
    void state.act(key, { kind: "routine", projectId: routine.projectId, automationId: routine.automationId, action }).then(() => { if (action === "delete") onBack(); });
  };
  const source = routine.source;
  const created = source ? new Date(source.createdAt) : undefined;
  const where = !source?.sessionId ? "" : source.sessionId === mainSessionId ? "在主对话里" : "在一条对话里";
  const from = routine.checkIn ? "设置里打开「主动问候」时建的"
    : created ? `${String(created.getMonth() + 1)} 月 ${String(created.getDate())} 日你${where}让 Biny 建的` : undefined;
  return (
    <div className="biny-personal-page">
      <div className="biny-personal-column biny-personal-detail" aria-busy={state.acting === key}>
        <button className="biny-personal-back" onClick={onBack} type="button"><Icon name="arrow-left" size={14} /> 例行任务</button>
        <h2>{routine.name}<span className="biny-personal-spacer" /><RoutineSwitch routine={routine} state={state} /></h2>
        {from ? <p className="biny-personal-from" title={source?.text}>{from}{source?.text ? `：「${source.text}」` : ""}</p> : null}
        <dl className="biny-personal-kv">
          <dt>时间</dt><dd>{[routine.scheduleText, routine.status === "active" ? personalNextText(routine.nextFireAt, now) : routine.status === "paused" ? "已暂停" : "已结束"].filter(Boolean).join(" · ")}</dd>
          <dt>结束</dt><dd>{routine.endText ?? "不会自己结束；做到了 Biny 会告诉你并删掉它"}</dd>
          <dt>运行</dt><dd>在所属文件夹里单独运行，结果贴回主对话</dd>
        </dl>
        <div className="biny-personal-prompt"><small>每次做什么</small>{routine.prompt}</div>
        <div className="biny-personal-actions">
          <button className="settings-action settings-secondary-button" disabled={state.acting !== undefined || routine.status !== "active"} onClick={() => act("run")} type="button"><Icon name="play" size={14} /> 立即运行</button>
          {routine.status === "active" || routine.status === "paused" ? (
            <button className="settings-action settings-secondary-button" disabled={state.acting !== undefined} onClick={() => act(routine.status === "active" ? "pause" : "resume")} type="button">
              {routine.status === "active" ? "暂停" : "恢复"}
            </button>
          ) : null}
          <span className="biny-personal-spacer" />
          {confirmDelete ? <>
            <button className="settings-action settings-secondary-button" onClick={() => setConfirmDelete(false)} type="button">取消</button>
            <button className="settings-action settings-danger-button" disabled={state.acting !== undefined} onClick={() => act("delete")} type="button">确认删除</button>
          </> : <button className="settings-action settings-danger-button" onClick={() => setConfirmDelete(true)} type="button"><Icon name="trash" size={14} /> 删除例行任务</button>}
        </div>
        <h4 className="biny-personal-section">最近运行</h4>
        {routine.runs.length === 0 ? <p className="biny-personal-empty">还没有运行过。</p> : routine.runs.map(run => (
          <button className={`biny-personal-detail-run${run.quiet ? " is-quiet" : ""}`} disabled={!run.projectId || !run.sessionId} key={run.id}
            onClick={() => { if (run.projectId && run.sessionId) onOpenSession(run.projectId, run.sessionId); }} type="button">
            <time>{personalWhen(run.startedAt, now)}</time>
            <span>{run.status === "completed" ? `${run.summary ?? "完成"}${run.told ? " · 告诉了你" : ""}` : `${personalRunStatusText(run)}${run.summary ? ` · ${run.summary}` : ""}`}</span>
            {personalCost(run.costUsd) ? <span className="biny-personal-cost">{personalCost(run.costUsd)}</span> : null}
          </button>
        ))}
        {state.error ? <p className="biny-personal-error" role="alert">{state.error}</p> : null}
      </div>
    </div>
  );
}

/** 输入框左下角「N 个在运行」，点开是运行中的任务和最近几次。没有在跑的时不显示。 */
export function PersonalRunningButton({ state, onOpenSession, onOpenRoutines }: {
  state: PersonalOverviewState; onOpenSession(projectId: string, sessionId: string): void; onOpenRoutines(): void;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const runs = state.overview?.runs ?? [];
  const active = runs.filter(run => run.status === "running" || run.status === "waiting");
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => { if (!anchor.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [open]);
  if (active.length === 0 && !open) return null;
  const now = new Date();
  const recent = runs.filter(run => run.status !== "running" && run.status !== "waiting").slice(0, 3);
  return (
    <div className="composer-menu-anchor biny-personal-running" ref={anchor}>
      <button aria-expanded={open} aria-haspopup="dialog" className={`biny-personal-running-button${open ? " is-open" : ""}`} onClick={() => setOpen(value => !value)} type="button">
        <span className="biny-personal-dot" /> {active.length} 个在运行
      </button>
      {open ? (
        <div className="biny-personal-popover" role="dialog" aria-label="运行中的任务">
          <header><b>运行中的任务</b><button aria-label="关闭" onClick={() => setOpen(false)} type="button"><Icon name="close" size={14} /></button></header>
          {active.map(run => <PopoverRun key={run.id} run={run} now={now} onOpen={() => { setOpen(false); if (run.projectId && run.sessionId) onOpenSession(run.projectId, run.sessionId); }} />)}
          {recent.length ? <div className="biny-personal-popover-section">最近</div> : null}
          {recent.map(run => <PopoverRun key={run.id} run={run} now={now} onOpen={() => { setOpen(false); if (run.projectId && run.sessionId) onOpenSession(run.projectId, run.sessionId); }} />)}
          <button className="biny-personal-popover-more" onClick={() => { setOpen(false); onOpenRoutines(); }} type="button">全部后台运行和例行任务</button>
        </div>
      ) : null}
    </div>
  );
}

function PopoverRun({ run, now, onOpen }: { run: PersonalOverviewRun; now: Date; onOpen(): void }): React.JSX.Element {
  return (
    <button className="biny-personal-popover-run" disabled={!run.projectId || !run.sessionId} onClick={onOpen} type="button">
      <div className="biny-personal-row-copy">
        <div className="biny-personal-row-head"><b>{run.title}</b><span className={`biny-personal-status is-${run.status}`}>{personalRunStatusText(run)}</span></div>
        <p>{run.project?.name ?? personalKindText(run.kind)} · {personalAgo(run, now)}{run.summary ? ` — ${run.summary}` : ""}</p>
      </div>
      <Icon name="chevron" size={14} />
    </button>
  );
}
