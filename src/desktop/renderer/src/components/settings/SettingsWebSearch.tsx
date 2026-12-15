import { useRef, useState } from "react";
import type { DesktopCookieJarStatus } from "../../../../protocol.js";
import { Icon } from "../Icon.js";
import { NativeSelect } from "../NativeSelect.js";
import { SettingsSwitch } from "./SettingsSwitch.js";
import { useSettingsDraft } from "./SettingsDraftContext.js";
import { SettingsConfirmDialog } from "./SettingsConfirmDialog.js";

export function SettingsWebSearch({ onOpenBrowser, onExportCookies, onImportCookies, onClearCookies, sessionRunning }: {
  onOpenBrowser(url?: string, purpose?: "google" | "xiaohongshu" | "webfetch"): Promise<void>;
  onExportCookies(): Promise<DesktopCookieJarStatus>;
  onImportCookies(): Promise<DesktopCookieJarStatus>;
  onClearCookies(): Promise<DesktopCookieJarStatus>;
  sessionRunning: boolean;
}): React.JSX.Element {
  const { draft, setWebSearch } = useSettingsDraft();
  const [browserUrl, setBrowserUrl] = useState("https://");
  const [busy, setBusy] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const running = useRef(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const search = draft?.webSearch;
  if (!search) return <p role="status">正在加载设置…</p>;
  const run = async (operation: () => Promise<unknown>, success?: string): Promise<void> => {
    if (running.current || sessionRunning) return;
    running.current = true; setBusy(true); setMessage(undefined);
    try { await operation(); if (success) setMessage({ text: success, error: false }); }
    catch (error) { setMessage({ text: error instanceof Error ? error.message : String(error), error: true }); }
    finally { running.current = false; setBusy(false); }
  };
  const disabled = busy || sessionRunning;
  const open = (url: string, purpose: "google" | "xiaohongshu" | "webfetch" = "webfetch"): void => { void run(() => onOpenBrowser(url, purpose)); };
  return <div className="settings-sections web-search-settings">
    <section className="settings-section" id="web-search-provider" tabIndex={-1}>
      <h3>搜索引擎</h3>
      <div className="settings-section-body">
        <div>
          <label htmlFor="web-search-engine">选择搜索引擎</label>
          <NativeSelect className="settings-field" id="web-search-engine" value={search.provider} onChange={(event) => setWebSearch({ ...search, provider: event.target.value as "google" | "xiaohongshu" })}>
            <option value="google">Google</option><option value="xiaohongshu">小红书</option>
          </NativeSelect>
        </div>
        <div className="web-search-options-grid">
          <div>
            <label htmlFor="web-search-timeout">搜索等待时间</label>
            <NativeSelect className="settings-field" id="web-search-timeout" value={String(search.timeoutMs)} onChange={(event) => setWebSearch({ ...search, timeoutMs: Number(event.target.value) })}>
              {[1_000, 5_000, 10_000, 15_000, 30_000, 60_000].map((milliseconds) => <option key={milliseconds} value={milliseconds}>{milliseconds / 1_000} 秒</option>)}
              {[1_000, 5_000, 10_000, 15_000, 30_000, 60_000].includes(search.timeoutMs) ? null : <option value={search.timeoutMs}>{search.timeoutMs / 1_000} 秒（当前）</option>}
            </NativeSelect>
          </div>
          <div>
            <label htmlFor="web-search-max-results">最多返回结果</label>
            <NativeSelect className="settings-field" id="web-search-max-results" value={String(search.maxResults)} onChange={(event) => setWebSearch({ ...search, maxResults: Number(event.target.value) })}>
              {Array.from({ length: 10 }, (_, index) => index + 1).map((count) => <option key={count} value={count}>{count} 条</option>)}
            </NativeSelect>
          </div>
        </div>
      </div>
    </section>
    <section>
      <SettingsSwitch checked={search.visibleBrowsing} label="可视化 Agent 浏览" detail="在侧栏显示搜索和网页访问；侧栏关闭时使用隐藏窗口。" onChange={(visibleBrowsing) => setWebSearch({ ...search, visibleBrowsing })} />
    </section>
    <section className="settings-section">
      <h3>Google 搜索设置</h3>
      <div className="settings-section-body">
        <button className="settings-action settings-secondary-button web-search-action" disabled={disabled} onClick={() => open("https://www.google.com/preferences", "google")} type="button">打开 Google 设置</button>
      </div>
    </section>
    <section className="settings-section" id="web-search-cookies" tabIndex={-1}>
      <h3>小红书设置</h3>
      <div className="settings-section-body">
        <p>登录小红书以使用账户的搜索结果。</p>
        <button className="settings-action settings-secondary-button web-search-action" disabled={disabled} onClick={() => open("https://www.xiaohongshu.com/", "xiaohongshu")} type="button">打开小红书设置</button>
        {confirmingClear ? <SettingsConfirmDialog actionLabel="清除" description="清除后需要重新登录小红书。" onCancel={() => setConfirmingClear(false)} onConfirm={() => { setConfirmingClear(false); void run(onClearCookies, "已清除小红书 Cookie"); }} title="清除小红书登录 Cookie？" /> : null}
        <section className="settings-static-group web-search-cookie-actions"><h4>Cookie 管理</h4>
          <p>通过剪贴板导入或导出 Cookie，共享登录状态。</p>
          <div className="settings-button-row">
            <button className="settings-action settings-secondary-button web-search-action" disabled={disabled} onClick={() => void run(onExportCookies, "小红书 Cookie 已复制到剪贴板")} type="button"><Icon name="download" />导出</button>
            <button className="settings-action settings-secondary-button web-search-action" disabled={disabled} onClick={() => void run(onImportCookies, "已从剪贴板导入小红书 Cookie")} type="button"><Icon name="arrow-up" />导入</button>
            <button className="settings-action settings-secondary-button web-search-action" disabled={disabled} onClick={() => setConfirmingClear(true)} type="button"><Icon name="trash" />清除</button>
          </div>
        </section>
      </div>
    </section>
    <section className="settings-section">
      <h3>网站登录</h3>
      <div className="settings-section-body">
        <p>登录后，网页抓取可使用该网站的登录状态。</p>
        <form className="web-browser-url-row" onSubmit={(event) => { event.preventDefault(); open(browserUrl.trim()); }}>
          <input aria-label="网站地址" autoCapitalize="none" autoComplete="off" type="url" required value={browserUrl} onChange={(event) => setBrowserUrl(event.target.value)} placeholder="https://" />
          <button className="settings-action settings-secondary-button web-search-action" disabled={disabled} type="submit">打开浏览器</button>
        </form>
      </div>
    </section>
    {message ? <p role={message.error ? "alert" : "status"}>{message.text}</p> : null}
    {sessionRunning ? <p role="status">当前任务运行中，登录和 Cookie 操作将在任务结束后可用。</p> : null}
  </div>;
}
