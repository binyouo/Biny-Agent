import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import type { DesktopMaskRecord } from "../../../../protocol.js";
import { spring } from "../../motionTokens.js";
import { Icon } from "../Icon.js";
import { NativeSelect } from "../NativeSelect.js";
import { ProviderBrandGlyph } from "../ProviderBrandGlyph.js";
import { useSettingsDraft } from "./SettingsDraftContext.js";
import { PrivacyComparison } from "./PrivacyComparison.js";
import { SettingsConfirmDialog } from "./SettingsConfirmDialog.js";
import { PrivacyFlow } from "./PrivacyFlow.js";
import { PrivacyLensHero } from "./PrivacyLensHero.js";
import { providerBrandType } from "./providerBrand.js";
import { privacySize } from "./privacyExcerpt.js";
import { privacyKinds } from "./privacyLabels.js";
import { privacyState } from "./privacyState.js";
import { privacyView } from "./privacyViewData.js";

export function SettingsPrivacy(): React.JSX.Element {
  const { draft, snapshot, setRedaction } = useSettingsDraft();
  if (!draft || !snapshot) return <p role="status">正在加载设置…</p>;
  return (
    <div className="settings-preferences privacy-settings">
      <PrivacyLensHero enabled={draft.redaction.enabled} onToggle={(enabled) => setRedaction({ enabled })} />
      <PrivacyRecords key={snapshot.projectId} projectId={snapshot.projectId} enabled={draft.redaction.enabled} />
    </div>
  );
}

function PrivacyRecords({ projectId, enabled }: { projectId: string; enabled: boolean }): React.JSX.Element {
  const state = privacyState(window.biny, projectId);
  const { data, loading, error } = useSyncExternalStore(state.subscribe, state.getSnapshot, state.getSnapshot);
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<DesktopMaskRecord>();
  const [detailError, setDetailError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [clearing, setClearing] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [provider, setProvider] = useState("");
  const [session, setSession] = useState("");
  const [kind, setKind] = useState("");
  const [days, setDays] = useState(7);
  const [day, setDay] = useState("");
  const [page, setPage] = useState(0);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const rangeGroupId = useId();
  const reduceMotion = useReducedMotion() ?? false;

  useEffect(() => {
    void state.refresh();
    return window.biny.onAgentEvent((event) => {
      if (
        event.projectId === projectId
        && event.event
        && ["run.completed", "run.failed", "run.cancelled", "run.blocked", "run.incomplete"].includes(event.event.type)
      ) {
        void state.refresh(true);
      }
    });
  }, [state, projectId]);

  useEffect(() => {
    let active = true;
    setDetail(undefined);
    setDetailError(undefined);
    if (selected) {
      void window.biny.maskingDetail(projectId, selected).then((record) => {
        if (!active) return;
        if (record) setDetail(record);
        else setDetailError("记录已清除或过期。");
      }).catch(() => {
        if (active) setDetailError("读取失败，请返回重试。");
      });
    }
    return () => { active = false; };
  }, [projectId, selected]);

  useEffect(() => { if (!selected) returnFocus.current?.focus(); }, [selected]);

  const back = (): void => { setSelected(undefined); };
  const records = data?.records ?? [];
  const providers = [...new Set(records.map((r) => r.provider))];
  const sessions = [...new Set(records.flatMap((r) => (r.sessionId ? [r.sessionId] : [])))];
  const kinds = [...new Set(records.flatMap((record) => Object.keys(record.kinds)))];
  const view = privacyView(records, { days, day, provider, session, kind });
  const pages = Math.max(1, Math.ceil(view.records.length / 20));
  const currentPage = Math.min(page, pages - 1);
  const selectedIndex = view.records.findIndex((record) => record.id === selected);
  const max = Math.max(1, ...view.days.map((item) => item.count));
  const replaced = view.records.filter((record) => record.count > 0).length;
  const unmasked = view.records.length - replaced;
  const hasFilters = Boolean(provider || session || kind || day);

  const reset = (): void => { setProvider(""); setSession(""); setKind(""); setDay(""); setPage(0); };
  const clear = async (): Promise<void> => {
    setConfirmingClear(false);
    setClearing(true);
    setActionError(undefined);
    setSelected(undefined);
    try { await state.clear(); } catch { setActionError("清除失败，请重试。"); } finally { setClearing(false); }
  };

  return (
    <div
      className="privacy-records"
      onKeyDown={(event) => { if (event.key === "Escape" && selected) { event.stopPropagation(); back(); } }}
    >
      {confirmingClear ? <SettingsConfirmDialog actionLabel="清除" description="会删除这个项目全部隐私脱敏审计记录，此操作无法撤销。" onCancel={() => setConfirmingClear(false)} onConfirm={() => void clear()} title="清除全部审计记录？" /> : null}
      {error || actionError ? <p className="privacy-alert" role="alert">{error ?? actionError}</p> : null}
      {!data && !error ? <p className="privacy-status" role="status">正在读取记录…</p> : null}

      <div className="privacy-workspace" hidden={selected !== undefined}>
        {data && !records.length ? (
          <section className="settings-preference-section">
            <div className="privacy-section-head">
              <h3>脱敏记录</h3>
              <div className="privacy-actions">
                <button
                  type="button"
                  className="settings-action settings-text-action"
                  aria-busy={loading}
                  disabled={loading || clearing}
                  onClick={() => void state.refresh(true)}
                >刷新</button>
              </div>
            </div>
            <div className="privacy-empty-card">
              <p>暂无请求记录</p>
              <small>发起对话后将展示趋势、流向与对照审计。</small>
            </div>
          </section>
        ) : records.length > 0 ? (
          <>
            <section className="settings-preference-section">
              <div className="privacy-section-head">
                <h3>脱敏概览</h3>
                <LayoutGroup id={rangeGroupId}>
                  <div className="privacy-modes" role="group" aria-label="时间范围">
                    {[7, 30].map((value) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={days === value}
                        onClick={() => { setDays(value); setDay(""); setPage(0); }}
                      >
                        {days === value ? (
                          <motion.span
                            aria-hidden="true"
                            className="privacy-modes-thumb"
                            layoutId="privacy-range-thumb"
                            transition={reduceMotion ? { duration: 0 } : spring.moderate}
                          />
                        ) : null}
                        {value} 天
                      </button>
                    ))}
                  </div>
                </LayoutGroup>
              </div>

              <div className="privacy-overview">
                <div className="privacy-summary">
                  <div className="privacy-summary-hero">
                    <strong>{view.total.toLocaleString()}<span>处替换</span></strong>
                    <span className="privacy-summary-meta">
                      {view.records.length} 次请求 · {replaced} 次含替换{unmasked > 0 ? ` · ${unmasked} 次原样` : ""}
                    </span>
                  </div>
                  {day ? (
                    <button
                      type="button"
                      className="privacy-day-chip"
                      onClick={() => { setDay(""); setPage(0); }}
                      title="取消按日期筛选"
                    >
                      {day}
                      <Icon name="close" size={12} />
                    </button>
                  ) : null}
                </div>

                <div className="privacy-history" role="group" aria-label="按日期筛选">
                  {view.days.map((item) => {
                    const ratio = item.count > 0 ? Math.max(12, (item.count / max) * 100) : 0;
                    return (
                      <button
                        type="button"
                        key={item.day}
                        className={item.count === 0 ? "is-zero" : undefined}
                        aria-pressed={day === item.day}
                        aria-label={`${item.day}，${item.count} 处替换`}
                        title={`${item.day} · ${item.count} 处替换`}
                        onClick={() => { setDay(day === item.day ? "" : item.day); setPage(0); }}
                      >
                        <span style={{ height: item.count > 0 ? `${ratio}%` : "3px" }} />
                      </button>
                    );
                  })}
                </div>
                <div className="privacy-history-labels">
                  <span>{view.days[0]?.day.slice(5)}</span>
                  <span>{day || "今天"}</span>
                </div>

                <div className="privacy-flow-divider-rule" aria-hidden="true" />

                <PrivacyFlow
                  records={view.records}
                  enabled={enabled}
                  session={session}
                  provider={provider}
                  onSessionChange={(value) => { setSession(session === value ? "" : value); setPage(0); }}
                  onProviderChange={(value) => { setProvider(provider === value ? "" : value); setPage(0); }}
                />
              </div>
            </section>

            <section className="settings-preference-section">
              <div className="privacy-section-head">
                <h3>请求审计</h3>
                <div className="privacy-actions">
                  <button
                    type="button"
                    className="settings-action settings-text-action"
                    aria-busy={loading}
                    disabled={loading || clearing}
                    onClick={() => void state.refresh(true)}
                  >刷新</button>
                  <button
                    type="button"
                    className="settings-action settings-text-action is-danger"
                    aria-busy={clearing}
                    disabled={clearing || !records.length}
                    onClick={() => setConfirmingClear(true)}
                  >清除</button>
                </div>
              </div>

              <div className="privacy-ledger-card">
                <div className="privacy-ledger-controls">
                  <div className="privacy-toolbar privacy-filters">
                    <NativeSelect
                      className="settings-field"
                      aria-label="筛选供应商"
                      value={provider}
                      onChange={(e) => { setProvider(e.target.value); setPage(0); }}
                    >
                      <option value="">所有供应商</option>
                      {providers.map((p) => <option key={p} value={p}>{p}</option>)}
                    </NativeSelect>
                    <NativeSelect
                      className="settings-field"
                      aria-label="筛选会话"
                      value={session}
                      onChange={(e) => { setSession(e.target.value); setPage(0); }}
                    >
                      <option value="">所有会话</option>
                      {sessions.map((s) => <option key={s} value={s}>会话 {s.slice(-6)}</option>)}
                    </NativeSelect>
                    {hasFilters ? (
                      <button type="button" className="settings-action settings-text-action privacy-reset-btn" onClick={reset}>
                        重置筛选
                      </button>
                    ) : null}
                  </div>

                  {kinds.length > 0 ? (
                    <div className="privacy-type-filters" role="group" aria-label="筛选敏感类型">
                      <button type="button" aria-pressed={!kind} onClick={() => { setKind(""); setPage(0); }}>全部</button>
                      {kinds.map((value) => (
                        <button
                          type="button"
                          key={value}
                          aria-pressed={kind === value}
                          onClick={() => { setKind(kind === value ? "" : value); setPage(0); }}
                        >
                          {privacyKinds[value] ?? value}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                {!view.records.length ? (
                  <p className="privacy-empty">无匹配记录</p>
                ) : null}

                <ul className="privacy-record-list">
                  {view.records.slice(currentPage * 20, (currentPage + 1) * 20).map((record) => {
                    const timestamp = new Date(record.time);
                    const masked = record.count > 0;
                    return (
                      <li key={record.id} className={masked ? "is-masked" : "is-unmasked"}>
                        <button
                          type="button"
                          onClick={(e) => { returnFocus.current = e.currentTarget; setSelected(record.id); }}
                        >
                          <span className="privacy-record-bar" aria-hidden="true" />
                          <time dateTime={record.time}>
                            {timestamp.toLocaleDateString([], { month: "numeric", day: "numeric" })}
                            <small>{timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>
                          </time>
                          <span className="privacy-record-provider-icon" aria-hidden="true">
                            <ProviderBrandGlyph type={providerBrandType(record.provider)} />
                          </span>
                          <span className="privacy-request-name">
                            <strong>{record.model}</strong>
                            <small>{record.provider} · 会话 {record.sessionId?.slice(-6) ?? "辅助请求"}</small>
                          </span>
                          <span className="privacy-kind-tags">
                            {!masked ? (
                              <span className="is-unmasked">未替换</span>
                            ) : (
                              Object.entries(record.kinds).slice(0, 2).map(([k, n]) => (
                                <span key={k}>{privacyKinds[k] ?? k} ×{n}</span>
                              ))
                            )}
                          </span>
                          <strong className={`privacy-record-count${masked ? " is-masked" : ""}`}>{record.count}</strong>
                          <span className="privacy-record-chevron" aria-hidden="true">›</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {view.records.length > 20 ? (
                  <div className="privacy-toolbar privacy-pagination">
                    <span>{currentPage * 20 + 1}–{Math.min((currentPage + 1) * 20, view.records.length)} / {view.records.length}</span>
                    <div className="privacy-actions">
                      <button
                        type="button"
                        className="settings-action settings-text-action"
                        disabled={!currentPage}
                        onClick={() => setPage(currentPage - 1)}
                      >上一页</button>
                      <button
                        type="button"
                        className="settings-action settings-text-action"
                        disabled={currentPage + 1 >= pages}
                        onClick={() => setPage(currentPage + 1)}
                      >下一页</button>
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          </>
        ) : null}

        <p className="privacy-footnote">
          <Icon name="lock" size={12} />
          仅处理内置对话模型非签名文本，可能漏报或误报；记录仅存内存，退出清空。
        </p>
      </div>

      {selected ? (
        <motion.div
          key={selected}
          className="privacy-request-detail"
          initial={reduceMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduceMotion ? { duration: 0 } : spring.moderate}
        >
          <div className="privacy-toolbar privacy-detail-nav">
            <button type="button" className="settings-action settings-text-action" onClick={back}>‹ 返回列表</button>
            <div className="privacy-actions">
              <span className="privacy-detail-counter">
                {selectedIndex >= 0 ? `${selectedIndex + 1} / ${view.records.length}` : ""}
              </span>
              <button
                type="button"
                className="settings-action settings-text-action"
                disabled={selectedIndex <= 0}
                onClick={() => setSelected(view.records[selectedIndex - 1]?.id)}
              >上一条</button>
              <button
                type="button"
                className="settings-action settings-text-action"
                disabled={selectedIndex < 0 || selectedIndex + 1 >= view.records.length}
                onClick={() => setSelected(view.records[selectedIndex + 1]?.id)}
              >下一条</button>
            </div>
          </div>

          {detailError ? (
            <p className="privacy-alert" role="alert">{detailError}</p>
          ) : !detail || detail.id !== selected ? (
            <p className="privacy-status" role="status">正在读取请求详情…</p>
          ) : (
            <>
              <section className="privacy-request-summary">
                <div className="privacy-summary-top">
                  <div className="privacy-summary-route">
                    <span className="privacy-summary-endpoint">
                      <span className="privacy-summary-icon"><Icon name="message" size={14} /></span>
                      {detail.sessionId ? `会话 ${detail.sessionId.slice(-6)}` : "辅助请求"}
                    </span>
                    <span className="privacy-summary-arrow" aria-hidden="true">
                      <Icon name="shield" size={14} />
                    </span>
                    <span className="privacy-summary-endpoint">
                      <span className="privacy-summary-icon"><ProviderBrandGlyph type={providerBrandType(detail.provider)} /></span>
                      {detail.provider}
                    </span>
                    <span className="privacy-summary-chip">{detail.model}</span>
                    <span className="privacy-summary-operation">{detail.operation === "agent" ? "对话" : detail.operation}</span>
                  </div>
                  <p className="privacy-detail-caption">{new Date(detail.time).toLocaleString()}</p>
                </div>

                <dl className="privacy-summary-stats">
                  <div>
                    <dt>请求体积</dt>
                    <dd>{detail.requestBytes !== undefined ? privacySize(detail.requestBytes) : "未记录"}<small>发送前</small></dd>
                  </div>
                  <div>
                    <dt>发现 {detail.uniqueValues} 个值</dt>
                    <dd>{Object.keys(detail.kinds).map((k) => privacyKinds[k] ?? k).join("、") || "——"}<small>本机命中</small></dd>
                  </div>
                  <div>
                    <dt>{detail.count === 0 ? "未替换" : `替换 ${detail.count} 处`}</dt>
                    <dd>{detail.count === 0 ? "原样发送" : "已遮蔽"}<small>{detail.count === 0 ? "未命中敏感内容" : "仅发占位符"}</small></dd>
                  </div>
                  <div>
                    <dt>发送模型</dt>
                    <dd>{detail.model}<small>{detail.provider}</small></dd>
                  </div>
                </dl>
              </section>
              <PrivacyComparison key={detail.id} groups={detail.preview} truncated={detail.truncated} />
            </>
          )}
        </motion.div>
      ) : null}
    </div>
  );
}
