/**
 * 个人助手的汇总（「今日」「例行任务」和「N 个在运行」共用）。只在个人助手里看时读取：
 * 有回合开始、结束或授权变化时稍后刷新，另外低频兜底；页面上的操作做完立即刷新。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DesktopPersonalAction } from "../../../../protocol.js";
import type { PersonalOverview } from "../../../../../runtime/personalOverview.js";

const settleMs = 800;
const pollMs = 30_000;
/** 项目任务在等回答、由别的 Host 记下状态时没有对应的会话事件；有任务在做时查得勤一些。 */
const projectPollMs = 5_000;
const refreshingEvents = new Set(["run.started", "run.completed", "run.failed", "run.cancelled", "run.aborted", "run.incomplete", "run.blocked", "permission.requested", "permission.resolved"]);

export interface PersonalOverviewState {
  overview?: PersonalOverview;
  error?: string;
  /** 正在处理的操作；同一时间只做一个。 */
  acting?: string;
  refresh(): void;
  act(key: string, action: DesktopPersonalAction): Promise<void>;
}

export function usePersonalOverview(enabled: boolean): PersonalOverviewState {
  const [overview, setOverview] = useState<PersonalOverview>();
  const [error, setError] = useState<string>();
  const [acting, setActing] = useState<string>();
  const generation = useRef(0);
  const projectWork = overview?.runs.some(run => run.project !== undefined && (run.status === "running" || run.status === "waiting")) ?? false;

  const refresh = useCallback((): void => {
    const current = ++generation.current;
    void window.biny.personalOverview()
      .then((next) => { if (current === generation.current) { setOverview(next); setError(undefined); } })
      .catch((reason: unknown) => { if (current === generation.current) setError(reason instanceof Error ? reason.message : String(reason)); });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = window.biny.onAgentEvent((envelope) => {
      if (!envelope.event || !refreshingEvents.has(envelope.event.type)) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, settleMs);
    });
    const onVisible = (): void => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      unsubscribe();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      generation.current += 1;
    };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled) return;
    const poll = setInterval(() => {
      if (!document.hidden) refresh();
    }, projectWork ? projectPollMs : pollMs);
    return () => clearInterval(poll);
  }, [enabled, projectWork, refresh]);

  const act = useCallback(async (key: string, action: DesktopPersonalAction): Promise<void> => {
    setActing(key);
    setError(undefined);
    try {
      await window.biny.personalAction(action);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setActing(undefined);
      refresh();
    }
  }, [refresh]);

  return useMemo(() => ({ overview, error, acting, refresh, act }), [act, acting, error, overview, refresh]);
}
