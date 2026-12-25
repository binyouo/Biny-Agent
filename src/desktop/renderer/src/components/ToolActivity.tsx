import { ScriptToolDetails } from "./chat/ScriptToolDetails.js";
import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { permissionPresentation } from "../../../../permission/presentation.js";
import { isFullYesConfirmation } from "../../../../permission/confirmation.js";
import type { PermissionAction, PermissionResult } from "../../../../permission/PermissionManager.js";
import { permissionScopeDescription, permissionScopeForAlways } from "../../../../permission/permissionScope.js";
import type { TimelineCommand, TimelineTool } from "../sessionTimeline.js";
import { projectWebSearchView, type WebSearchResultView, type WebSearchView } from "../webSearchPresentation.js";
import { CopyButton } from "./CopyButton.js";
import { Icon } from "./Icon.js";
import { CodeView } from "./chat/CodeView.js";
import { IoCard } from "./chat/IoCard.js";
import { textLanguage } from "../syntaxHighlight.js";
import { ToolCodeBlock } from "./chat/ToolCodeBlock.js";
import { ToolParameters } from "./chat/ToolParameters.js";
import { ToolExecutionStatus } from "./chat/ToolExecutionStatus.js";
import { toolResultImages } from "../toolImagePresentation.js";
import { commandOutputPreview, commandOutputText } from "../commandOutput.js";
import { useHighlightedCode } from "../useHighlightedCode.js";
import { useChatResponseSettings } from "../chatResponseSettings.js";
import { classifyDiffLines } from "../../../../utils/diffLines.js";

interface ToolActivityDetailProps {
  projectId: string;
  tool: TimelineTool;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
}

export const ToolActivityDetail = memo(function ToolActivityDetail({ projectId, tool, onPreviewFile, onOpenExternal }: ToolActivityDetailProps): React.JSX.Element {
  const command = useMemo(() => commandDetails(tool), [tool]);
  const committedDiff = tool.fileChange?.diff;
  const diff = useMemo(() => committedDiff ? analyzeDiff(committedDiff) : undefined, [committedDiff]);
  const webSearch = useMemo(() => tool.tool === "WebSearch" ? projectWebSearchView(tool.args, tool.result) : undefined, [tool.args, tool.result, tool.tool]);
  const errorText = meaningfulError(tool, command);
  const commandMetadata = command && tool.result && typeof tool.result === "object" ? tool.result as Record<string, unknown> : undefined;
  const script = tool.tool === "run_script" || tool.tool === "exec";

  return (
    <div className="tool-details" data-project-id={projectId}>
      {tool.optimization && !script ? <p className="tool-optimization-note">{tool.optimization.kind === "ptc" ? "脚本筛选与聚合" : "RTK 命令输出压缩"} · ≈{tool.optimization.beforeTokens.toLocaleString()} → ≈{tool.optimization.afterTokens.toLocaleString()} tokens。工具结果估算，不代表账单节省。</p> : null}
      {!script && !command ? <ToolParameters args={tool.args} toolName={tool.tool} /> : null}
      {script ? <ScriptToolDetails tool={tool} /> : null}
      {command ? <CommandLog tool={tool} command={command} error={errorText} status={tool.permission && !tool.permission.resolved ? "waiting" : tool.status} /> : null}
      {typeof commandMetadata?.executedCommand === "string" ? <details><summary>实际执行命令</summary><IoCard input={commandMetadata.executedCommand} output={null} /></details> : null}
      {typeof commandMetadata?.optimizationWarning === "string" ? <p className="tool-optimization-note">{commandMetadata.optimizationWarning}</p> : null}
      {tool.optimization?.kind === "rtk" ? <p className="tool-optimization-note">当前记录保存压缩后的输出；原始命令输出未保留。</p> : null}
      {tool.fileChange ? <section className="tool-section">
        <h4 className="tool-section-label">{tool.fileChange.server ? `远端变更 · ${tool.fileChange.server}` : "已提交变更"}</h4>
        <pre><code>{tool.fileChange.operation} {tool.fileChange.path}{tool.fileChange.destinationPath ? ` → ${tool.fileChange.destinationPath}` : ""}</code></pre>
        {tool.fileChange.server && tool.fileChange.diff ? <pre><code>{tool.fileChange.diff}</code></pre> : null}
      </section> : null}
      {diff && committedDiff && !tool.fileChange?.server && tool.fileChange?.operation !== "delete" ? <DiffView diff={committedDiff} info={diff} onPreviewFile={onPreviewFile} /> : null}
      {tool.fileChange?.operation === "delete" && !tool.fileChange.server ? <pre><code>{tool.fileChange.diff}</code></pre> : null}
      {webSearch ? <WebSearchLog onOpenExternal={onOpenExternal} tool={tool} view={webSearch} /> : null}
      {(tool.tool === "Skill" || tool.tool === "skill_call") && tool.display?.kind === "generic" && typeof tool.display.detail === "string" ? (
        <section className="tool-section">
          <h4 className="tool-section-label">技能介绍</h4>
          <pre><code>{tool.display.detail}</code></pre>
        </section>
      ) : null}
      {!script && !command && !diff && !webSearch && !tool.fileChange ? <ToolPayload onPreviewFile={onPreviewFile} tool={tool} /> : null}
      {errorText && !command ? (
        <section className="tool-section">
          <h4 className="tool-section-label">错误</h4>
          <div className="copyable-code-block is-error">
            <CopyButton className="copy-button" label="复制错误" value={errorText} />
            <pre className="tool-error-output"><code>{errorText}</code></pre>
          </div>
        </section>
      ) : null}
    </div>
  );
});

export function ToolPermission({ tool, onResolvePermission }: {
  tool: TimelineTool;
  onResolvePermission(requestId: string, result: PermissionResult): Promise<void>;
}): React.JSX.Element | null {
  return tool.permission ? <PermissionRequest key={tool.permission.requestId} tool={tool} onResolvePermission={onResolvePermission} /> : null;
}

function PermissionRequest({ tool, onResolvePermission }: {
  tool: TimelineTool;
  onResolvePermission(requestId: string, result: PermissionResult): Promise<void>;
}): React.JSX.Element {
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState<string>();
  const [optimisticResult, setOptimisticResult] = useState<PermissionResult>();
  const resolve = async (result: PermissionResult): Promise<void> => {
    if (!tool.permission || resolving) return;
    setResolving(true);
    setResolutionError(undefined);
    setOptimisticResult(result);
    try {
      await onResolvePermission(tool.permission.requestId, result);
    } catch (error) {
      setOptimisticResult(undefined);
      setResolutionError(error instanceof Error ? error.message : "授权提交失败，请重试。");
    } finally {
      setResolving(false);
    }
  };

  return <PermissionCard error={resolutionError} disabled={resolving} permission={optimisticResult && !tool.permission!.resolved ? { ...tool.permission!, ...optimisticResult, resolved: true } : tool.permission!} onResolve={resolve} />;
}

function meaningfulError(tool: TimelineTool, command: TimelineCommand | undefined): string | undefined {
  if (!tool.error) return undefined;
  if (command?.exitCode !== undefined && /^Command exited with code \d+\.$/.test(tool.error)) return undefined;
  return tool.error;
}

function PermissionCard({
  permission,
  disabled,
  error,
  onResolve
}: {
  permission: NonNullable<TimelineTool["permission"]>;
  disabled: boolean;
  error?: string;
  onResolve(result: PermissionResult): Promise<void>;
}): React.JSX.Element {
  const request = permission.request;
  const [confirmationState, setConfirmationState] = useState({ requestId: permission.requestId, value: "" });
  const [denialState, setDenialState] = useState({ requestId: permission.requestId, open: false, value: "" });
  const confirmation = confirmationState.requestId === permission.requestId ? confirmationState.value : "";
  const denialReason = denialState.requestId === permission.requestId ? denialState.value : "";
  const showDenialReason = denialState.requestId === permission.requestId && denialState.open;
  const fullYesProvided = isFullYesConfirmation(confirmation);
  const { title, details, reason } = permissionPresentation(request);

  if (permission.resolved) {
    return (
      <div className={`permission-card is-resolved${permission.approved ? " is-approved" : " is-denied"}`}>
        <Icon name={permission.approved ? "check" : "shield-alert"} />
        <span>{resolvedPermissionLabel(permission.action, permission.approved === true)}</span>
        {permission.message ? <span className="permission-resolved-reason">· {permission.message}</span> : null}
      </div>
    );
  }
  return (
    <section className={`permission-card${["high", "critical"].includes(request.riskLevel) ? " is-critical" : ""}`} aria-label="工具授权" aria-busy={disabled}>
      <span className="permission-icon" aria-hidden="true"><Icon name="shield-alert" /></span>
      <div className="permission-body">
        <span className="permission-strip-title">需要你的确认</span>
        <h4 className="permission-headline">{title}</h4>
        <pre className="permission-preview">{[
          request.command,
          !request.secondaryTargetPath ? request.targetPath : undefined,
          details,
          !request.command ? request.diff ?? request.preview : undefined,
          reason
        ].filter(Boolean).join("\n")}</pre>
        {error ? <p role="alert" className="tool-error-output">{error}</p> : null}
        {showDenialReason ? (
          <label className="permission-confirmation">

            <input
              autoCapitalize="none"
              autoComplete="off"
              autoFocus
              disabled={disabled}
              onChange={(event) => setDenialState({ requestId: permission.requestId, open: true, value: event.target.value.slice(0, 240) })}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setDenialState({ requestId: permission.requestId, open: false, value: "" });
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const reason = denialReason.trim();
                  if (!disabled && reason) {
                    void onResolve({ approved: false, action: "deny_with_reason", scope: "once", message: reason, confirmation: undefined });
                  }
                }
              }}
              aria-label="拒绝理由"
              placeholder="说明拒绝原因…（Enter 提交，Esc 取消）"
              spellCheck={false}
              type="text"
              value={denialReason}
            />
          </label>
        ) : null}
        {request.requireFullYes && !showDenialReason ? (
          <label className="permission-confirmation">
            <span>输入 <strong>yes</strong> 确认此操作</span>
            <input
              autoCapitalize="none"
              autoComplete="off"
              disabled={disabled}
              onChange={(event) => setConfirmationState({ requestId: permission.requestId, value: event.target.value.slice(0, 16) })}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter" && !disabled && fullYesProvided) {
                  event.preventDefault();
                  void onResolve({ approved: true, action: "allow_once", scope: "once", confirmation });
                }
              }}
              spellCheck={false}
              type="text"
              placeholder="yes"
              value={confirmation}
            />
          </label>
        ) : null}
        {request.canRemember === false ? <p className="permission-reason">此操作按设置需要逐次确认。</p> : null}
        <div className="permission-actions">
          <button className="is-danger" disabled={disabled} onClick={() => void onResolve({ approved: false, action: "deny", scope: "once", message: undefined, confirmation: undefined })} type="button">拒绝</button>
          {showDenialReason ? (
            <button disabled={disabled} onClick={() => setDenialState({ requestId: permission.requestId, open: false, value: "" })} type="button">取消</button>
          ) : null}
          <button
            className={showDenialReason ? "is-reason-active" : undefined}
            disabled={disabled || (showDenialReason && !denialReason.trim())}
            onClick={() => {
              if (!showDenialReason) {
                setDenialState({ requestId: permission.requestId, open: true, value: "" });
                return;
              }
              const reason = denialReason.trim();
              if (!reason) return;
              void onResolve({ approved: false, action: "deny_with_reason", scope: "once", message: reason, confirmation: undefined });
            }}
            type="button"
          ><span className="button-state-label"><span aria-hidden={showDenialReason}>拒绝并说明理由</span><span aria-hidden={!showDenialReason}>提交拒绝理由</span></span></button>
          <button aria-busy={disabled} className="is-primary" disabled={disabled || (request.requireFullYes && !fullYesProvided)} onClick={() => void onResolve({ approved: true, action: "allow_once", scope: "once", confirmation: request.requireFullYes ? confirmation : undefined })} type="button">允许一次</button>
          {request.canRemember !== false ? <button className="is-session" disabled={disabled || (request.requireFullYes && !fullYesProvided)} onClick={() => void onResolve({ approved: true, action: "allow_always", scope: permissionScopeForAlways(request), confirmation: request.requireFullYes ? confirmation : undefined })} type="button" title={permissionScopeDescription(request)}>本会话允许</button> : null}
        </div>
      </div>
    </section>
  );
}

function resolvedPermissionLabel(action: PermissionAction | undefined, approved: boolean): string {
  if (action === "allow_always") return "已在本会话允许";
  if (action === "allow_once") return "已允许一次";
  if (action === "deny_with_reason") return "已拒绝并说明理由";
  if (action === "deny") return "已拒绝";
  return approved ? "已允许" : "已拒绝";
}

function CommandLog({ tool, command, error, status }: { tool: TimelineTool; command: TimelineCommand; error?: string; status: TimelineTool["status"] }): React.JSX.Element {
  const scrollRef = useRef<HTMLPreElement>(null);
  const followOutput = useRef(true);
  const { stdout, stderr, stdoutTruncated, stderrTruncated } = command;
  const { text: output, truncated } = useMemo(() => commandOutputPreview({ stdout, stderr, stdoutTruncated, stderrTruncated }), [stdout, stderr, stdoutTruncated, stderrTruncated]);
  const nonzeroExit = command.exitCode !== undefined && command.exitCode !== 0;
  const resultStatus = status === "success" && nonzeroExit ? "failed" : status;
  const running = status === "running";
  const { command: _input, description: _description, ...args } = tool.args && typeof tool.args === "object"
    ? tool.args as Record<string, unknown> : {};
  if (command.cwd && args.cwd === undefined) args.cwd = command.cwd;
  useEffect(() => {
    const element = scrollRef.current;
    if (running && element && followOutput.current) element.scrollTop = element.scrollHeight;
  }, [output, running]);

  return (
    <>
    <div className="chat-command">
      <ToolCodeBlock text={command.command} language="bash" label="命令" copyLabel="复制命令" />
      <section className="command-result" aria-label="命令结果">
        <div className="command-result-summary">
          <ToolExecutionStatus status={resultStatus} hideFailed />
          {nonzeroExit ? <span className="command-exit-code">退出码 {command.exitCode}</span> : null}
        </div>
        {output ? <div className="chat-command-result tool-code-block">
          <pre aria-label="命令输出" tabIndex={0} ref={scrollRef} onScroll={(event) => {
            const element = event.currentTarget;
            followOutput.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
          }}>{output}</pre>
          <CopyButton label={truncated ? "复制完整输出" : "复制输出"} value={output} resolveValue={() => commandOutputText(command, tool.updates)} preserveTrailingNewline />
        </div> : null}
        {truncated ? <div className="chat-command-status">仅显示末尾输出，可复制全文</div> : null}
        {error ? <div className="chat-command-status is-error" role="alert">{error}</div> : null}
        {!output && !error ? <p className="script-output-empty">{resultStatus === "success" ? "已完成，无输出" : running ? "等待输出…" : "暂无输出"}</p> : null}
      </section>
    </div>
    {Object.keys(args).length ? <details><summary>命令参数</summary><ToolParameters args={args} toolName={tool.tool} /></details> : null}
    </>
  );
}

function WebSearchLog({ view, tool, onOpenExternal }: { view: WebSearchView; tool: TimelineTool; onOpenExternal(url: string): void }): React.JSX.Element {
  const running = tool.status === "running" || tool.status === "waiting";
  const statusText = [...tool.updates].reverse().find((update) => update.text)?.text;
  return (
    <section className="web-search-log">
      <header className="web-search-meta">
        <span className="web-search-query" title={view.query}><Icon name="search" size={12} /><span>{view.query}</span></span>
        {view.providerLabel ? <span className="web-search-provider">{view.providerLabel}</span> : null}
        {running ? (
          <span className="running-label"><span className="mini-spinner" />{statusText ?? "正在搜索网页…"}</span>
        ) : tool.status === "success" ? (
          <span className="web-search-count">{String(view.results.length)} 条结果</span>
        ) : null}
      </header>
      {view.results.length ? (
        <ol className="web-search-results">
          {view.results.map((result) => (
            <li key={result.url}>
              <button className="web-search-result" onClick={() => onOpenExternal(result.url)} title={`在浏览器中打开 ${result.url}`} type="button">
                <ResultFavicon key={result.url} result={result} />
                <span className="web-search-result-main">
                  <span className="web-search-result-heading">
                    <span className="web-search-result-title">{result.title}</span>
                    <span className="web-search-result-domain">{result.domain}</span>
                  </span>
                  {result.snippet ? <span className="web-search-result-snippet">{result.snippet}</span> : null}
                </span>
                <span className="web-search-result-open"><Icon name="external" size={14} /></span>
              </button>
            </li>
          ))}
        </ol>
      ) : tool.status === "success" ? (
        <div className="empty-output">没有找到搜索结果</div>
      ) : null}
    </section>
  );
}

function ResultFavicon({ result }: { result: WebSearchResultView }): React.JSX.Element {
  const [candidateIndex, setCandidateIndex] = useState(0);
  const src = result.faviconCandidates[candidateIndex];
  if (!src) return <span aria-hidden="true" className="web-search-favicon is-fallback">{result.fallbackLetter}</span>;
  return <img alt="" className="web-search-favicon" loading="lazy" onError={() => setCandidateIndex(candidateIndex + 1)} src={src} />;
}

interface DiffInfo {
  files: Array<{ path: string; status: "added" | "deleted" | "modified" | "renamed" }>;
  additions: number;
  deletions: number;
}

function DiffView({ diff, info, onPreviewFile }: { diff: string; info: DiffInfo; onPreviewFile(path: string): void }): React.JSX.Element {
  const [showAll, setShowAll] = useState(false);
  const { showEditDiffPreview } = useChatResponseSettings();
  const lines = useMemo(() => showEditDiffPreview ? diffLines(diff) : [], [diff, showEditDiffPreview]);
  const visibleLines = showAll ? lines : lines.slice(0, 500);
  const filename = info.files.length === 1 ? info.files[0]?.path : undefined;
  const highlightSource = filename ? visibleLines.map(line => line.kind === "hunk" || line.kind === "meta" ? "" : line.text.slice(1)).join("\n") : "";
  const highlight = useHighlightedCode(highlightSource, undefined, filename).html.split("\n");
  return (
    <section className="tool-output-surface diff-surface">
      <header className="tool-output-header diff-header">
        <div className="diff-paths" title={info.files.map((file) => file.path).join(", ")}>
          {info.files.length ? info.files.map((file, index) => (
            <span className="diff-path" key={`${file.status}-${file.path}`}>
              <button onClick={() => onPreviewFile(file.path)} title="在右侧预览" type="button">{file.path}</button>
              {index < info.files.length - 1 ? "," : null}
            </span>
          )) : <span>Diff</span>}
        </div>
        <span className="diff-stats"><span className="diff-add">+{info.additions}</span><span className="diff-delete">-{info.deletions}</span></span>
        <CopyButton label="复制 Diff" value={diff} />
      </header>
      {showEditDiffPreview ? <pre aria-label="文件变更" tabIndex={0} className="diff-code"><code>{visibleLines.map((line, index) => <DiffLine key={`${String(index)}-${line.text.slice(0, 20)}`} line={line} highlighted={filename ? highlight[index] : undefined} />)}</code></pre> : null}
      {lines.length > 500 ? <button aria-expanded={showAll} className="expand-output" onClick={() => setShowAll(current => !current)} type="button">{showAll ? "收起变更" : `展开全部 ${String(lines.length)} 行`}</button> : null}
    </section>
  );
}

interface DiffLineData {
  text: string;
  kind: "add" | "del" | "hunk" | "meta" | "ctx";
}

function DiffLine({ line, highlighted }: { line: DiffLineData; highlighted?: string }): React.JSX.Element {
  const code = line.kind === "add" || line.kind === "del" || line.kind === "ctx";
  return <span className="diff-line" data-line={line.kind}>{code && highlighted && /^[ +-]/u.test(line.text)
    ? <>{line.text[0]}<span className="shiki" dangerouslySetInnerHTML={{ __html: highlighted }} /></> : line.text}{"\n"}</span>;
}

function ToolPayload({ tool, onPreviewFile }: { tool: TimelineTool; onPreviewFile(path: string): void }): React.JSX.Element {
  const progress = tool.updates.filter((update) => update.text).map((update) => update.text).join("\n");
  const display = tool.display;
  if (display?.kind === "file_io") {
    const resultPreview = fileToolResult(tool.result);
    const path = display.path ?? tool.path;
    return (
      <section className="tool-section">
        {resultPreview?.count !== undefined ? (
          <h4 className="tool-section-label">结果<span className="tool-section-meta">{resultPreview.count}</span></h4>
        ) : null}
        {resultPreview?.text ? (
          <CodeView code={resultPreview.text} filePath={path} onPreviewFile={path ? onPreviewFile : undefined} />
        ) : null}
      </section>
    );
  }
  const images = toolResultImages(tool.result);
  const output = (images ? images.caption : toolResultText(tool.result)) ?? (progress || undefined);
  if (output === undefined) return <></>;
  const failed = tool.status === "failed" || tool.status === "denied" || tool.status === "unknown" || tool.status === "cancelled";
  const language = images || tool.result === undefined ? "text" : typeof tool.result === "string" ? textLanguage(output) : "json";
  return (
    <section className="tool-section">
      <h4 className="tool-section-label" data-error={failed || undefined}>{failed ? "错误" : "结果"}</h4>
      <ToolCodeBlock text={output} language={language} label="工具结果" copyLabel="复制结果" error={failed} />
    </section>
  );
}

function commandDetails(tool: TimelineTool): TimelineCommand | undefined {
  if (tool.command) return tool.command;
  const args = typeof tool.args === "object" && tool.args !== null ? tool.args as Record<string, unknown> : undefined;
  const inferredCommand = tool.tool === "Bash" ? stringField(args, "command") : undefined;
  if (tool.display?.kind !== "command" && !inferredCommand) return undefined;
  const result = typeof tool.result === "object" && tool.result !== null ? tool.result as Record<string, unknown> : undefined;
  const processResult = result?.background === true && typeof result.process === "object" && result.process !== null
    ? result.process as Record<string, unknown>
    : undefined;
  const backgroundOutput = processResult
    ? `Background process ${stringField(processResult, "processId") ?? "unknown"} ${stringField(processResult, "state") ?? "started"}`
    : undefined;
  return {
    command: tool.display?.kind === "command" ? tool.display.command : inferredCommand ?? "",
    cwd: tool.display?.kind === "command" ? tool.display.cwd : stringField(args, "cwd"),
    stdout: backgroundOutput ?? stringField(result, "stdout") ?? stringField(result, "output") ?? "",
    stderr: stringField(result, "stderr") ?? "",
    exitCode: numberField(result, "exitCode")
  };
}

function analyzeDiff(diff: string): DiffInfo {
  const files: DiffInfo["files"] = [];
  let additions = 0;
  let deletions = 0;
  for (const { kind } of classifyDiffLines(diff.replace(/\r\n/gu, "\n"))) {
    if (kind === "add") additions += 1;
    if (kind === "delete") deletions += 1;
  }
  for (const line of diff.split("\n")) {
    if (!line.startsWith("diff --git ")) continue;
    const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (!match?.[2]) continue;
    const renamed = match[1] !== match[2];
    files.push({ path: match[2], status: renamed ? "renamed" : "modified" });
  }
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    if (!file) continue;
    const blockStart = diff.indexOf(`diff --git a/${file.path}`);
    const nextStart = diff.indexOf("diff --git ", blockStart + 1);
    const block = diff.slice(blockStart, nextStart < 0 ? undefined : nextStart);
    if (block.includes("new file mode")) file.status = "added";
    if (block.includes("deleted file mode")) file.status = "deleted";
  }
  return { files, additions, deletions };
}

function diffLines(diff: string): DiffLineData[] {
  const rawLines = diff.split("\n");
  return Array.from(classifyDiffLines(diff.replace(/\r\n/gu, "\n")), (entry, index) => {
    const text = rawLines[index]!;
    const kind = entry.kind === "delete" ? "del"
      : entry.kind === "context" ? "ctx"
      : entry.kind === "old-header" || entry.kind === "new-header" ? "meta"
      : entry.kind === "meta" ? diffLineKind(text)
      : entry.kind;
    return { text, kind };
  });
}

function diffLineKind(text: string): "add" | "del" | "hunk" | "meta" | "ctx" {
  if (text.startsWith("+") && !text.startsWith("+++")) return "add";
  if (text.startsWith("-") && !text.startsWith("---")) return "del";
  if (text.startsWith("@@")) return "hunk";
  if (text.startsWith("diff ") || text.startsWith("index ") || text.startsWith("---") || text.startsWith("+++")) return "meta";
  return "ctx";
}

function fileToolResult(value: unknown): { count?: string; text?: string } | undefined {
  if (typeof value !== "object" || value === null) return typeof value === "string" ? { text: value } : undefined;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.matches)) {
    const matches = record.matches;
    const text = matches.slice(0, 200).map((match) => {
      if (typeof match !== "object" || match === null) return String(match);
      const item = match as Record<string, unknown>;
      return [item.path, item.line].filter((part) => typeof part === "string" || typeof part === "number").join(":") + (typeof item.text === "string" ? `  ${item.text}` : "");
    }).join("\n");
    return { count: `${String(matches.length)} 个命中`, text };
  }
  if (Array.isArray(record.files)) {
    return { count: `${String(record.files.length)} 个文件`, text: record.files.slice(0, 300).map(String).join("\n") };
  }
  for (const key of ["content", "output", "message", "summary"]) {
    if (typeof record[key] === "string") return { text: record[key] };
  }
  return undefined;
}

function toolResultText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value !== "object") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "无法展示工具结果";
  }
}

function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === "number" ? value : undefined;
}
