import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Dispatch } from "react";
import type { AgentHostEvent } from "../../../../runtime/agentEvents.js";
import { isTerminalRunEvent } from "../../../../runtime/agentEvents.js";
import { modelThinkingSelections, thinkingSelectionForModel, type ThinkingSelection } from "../../../../llm/modelThinking.js";
import type {
  DesktopBootstrap,
  DesktopQuickChatScreenContext,
  DesktopQuickChatSettings
} from "../../../protocol.js";
import { AppearanceProvider } from "../AppearanceProvider.js";
import { createDesktopEventBatcher } from "../app/desktopEventBatcher.js";
import { useDesktopAppearance } from "../useDesktopAppearance.js";
import { Icon } from "../components/Icon.js";
import { MarkdownContent } from "../components/MarkdownContent.js";
import { ModelPickerMenu } from "../components/composer/ModelPickerMenu.js";
import { ThinkingPickerMenu } from "../components/composer/ThinkingPickerMenu.js";
import { useHoverMenu } from "../components/composer/useHoverMenu.js";
import { thinkingLabel } from "../components/composer/composerLabels.js";
import { UserInputCard } from "../components/chat/UserInputCard.js";
import { ToolPermission } from "../components/ToolActivity.js";
import type { PermissionResult } from "../../../../permission/PermissionManager.js";
import type { TimelineTool } from "../sessionTimeline.js";
import "./quickchat.css";

const MAX_INPUT_LENGTH = 4_000;

interface QuickChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning: string;
  reasoningStreaming: boolean;
  activity?: string;
  streaming: boolean;
  withScreenContext?: boolean;
  questions?: TimelineTool[];
  permissions?: TimelineTool[];
  questionSessionId?: string;
}

interface QuickChatState {
  messages: QuickChatMessage[];
}

type QuickChatAction =
  | { type: "reset" }
  | { type: "append-user"; message: QuickChatMessage }
  | { type: "remove-message"; id: string }
  | { type: "ensure-assistant"; runId: string }
  | { type: "assistant-delta"; runId: string; content: string }
  | { type: "assistant-completed"; runId: string; content: string }
  | { type: "reasoning-started"; runId: string }
  | { type: "reasoning-delta"; runId: string; content: string }
  | { type: "reasoning-completed"; runId: string }
  | { type: "tool-started"; runId: string; tool: string }
  | { type: "question-event"; runId: string; event: Extract<AgentHostEvent, { type: "tool.started" | "tool.completed" | "tool.failed" }> }
  | { type: "permission-requested"; runId: string; event: Extract<AgentHostEvent, { type: "permission.requested" }> }
  | { type: "permission-resolved"; runId: string; event: Extract<AgentHostEvent, { type: "permission.resolved" }> }
  | { type: "finish-run"; runId: string; fallback?: string };

let messageCounter = 0;

function nextMessageId(prefix: string): string {
  messageCounter += 1;
  return prefix + "-" + String(messageCounter);
}

function emptyAssistant(runId: string): QuickChatMessage {
  return {
    id: runId,
    role: "assistant",
    content: "",
    reasoning: "",
    reasoningStreaming: false,
    streaming: true
  };
}

function reduceQuickChat(state: QuickChatState, action: QuickChatAction): QuickChatState {
  if (action.type === "reset") return { messages: [] };
  if (action.type === "append-user") return { messages: [...state.messages, action.message] };
  if (action.type === "remove-message") return { messages: state.messages.filter((message) => message.id !== action.id) };

  const existingIndex = state.messages.findIndex((message) => message.id === action.runId);
  const withAssistant = existingIndex === -1
    ? [...state.messages, emptyAssistant(action.runId)]
    : state.messages.slice();
  const index = existingIndex === -1 ? withAssistant.length - 1 : existingIndex;
  const existing = withAssistant[index];
  if (!existing) return state;

  switch (action.type) {
    case "ensure-assistant":
      return { messages: withAssistant };
    case "assistant-delta":
      withAssistant[index] = { ...existing, content: existing.content + action.content, streaming: true };
      return { messages: withAssistant };
    case "assistant-completed":
      withAssistant[index] = { ...existing, content: action.content, streaming: false };
      return { messages: withAssistant };
    case "reasoning-started":
      withAssistant[index] = { ...existing, reasoningStreaming: true, streaming: true };
      return { messages: withAssistant };
    case "reasoning-delta":
      withAssistant[index] = {
        ...existing,
        reasoning: existing.reasoning + action.content,
        reasoningStreaming: true,
        streaming: true
      };
      return { messages: withAssistant };
    case "reasoning-completed":
      withAssistant[index] = { ...existing, reasoningStreaming: false };
      return { messages: withAssistant };
    case "tool-started":
      withAssistant[index] = { ...existing, activity: "正在调用 " + action.tool, streaming: true };
      return { messages: withAssistant };
    case "question-event": {
      const event = action.event;
      const questions = [...existing.questions ?? []];
      const previous = questions.findIndex((tool) => tool.id === event.toolCallId);
      const tool: TimelineTool = previous >= 0 ? { ...questions[previous]! } : { id: event.toolCallId, runId: event.runId, tool: "AskUserQuestion", status: "running", args: {}, updates: [] };
      if (event.type === "tool.started") tool.args = event.args;
      else {
        tool.result = event.result;
        tool.status = event.type === "tool.failed" ? "failed" : "success";
        if (event.type === "tool.failed") tool.error = event.error;
      }
      if (previous >= 0) questions[previous] = tool; else questions.push(tool);
      withAssistant[index] = { ...existing, questions, questionSessionId: event.sessionId, activity: undefined };
      return { messages: withAssistant };
    }
    case "permission-requested": {
      const event = action.event;
      const permissions = [...existing.permissions ?? []];
      const tool: TimelineTool = {
        id: event.request.toolCallId || event.requestId,
        runId: event.runId,
        tool: event.request.tool,
        status: "waiting",
        args: {},
        updates: [],
        permission: { requestId: event.requestId, resolved: false, request: event.request }
      };
      const existingPerm = permissions.findIndex((item) => item.permission?.requestId === event.requestId);
      if (existingPerm >= 0) permissions[existingPerm] = tool; else permissions.push(tool);
      withAssistant[index] = { ...existing, permissions, activity: undefined };
      return { messages: withAssistant };
    }
    case "permission-resolved": {
      const event = action.event;
      const permissions = (existing.permissions ?? []).map((item) => {
        if (item.permission?.requestId !== event.requestId) return item;
        return {
          ...item,
          status: event.approved ? "running" as const : "denied" as const,
          permission: { ...item.permission, resolved: true, approved: event.approved, action: event.action, message: event.message }
        };
      });
      withAssistant[index] = { ...existing, permissions };
      return { messages: withAssistant };
    }
    case "finish-run":
      withAssistant[index] = {
        ...existing,
        content: existing.content || action.fallback || "",
        activity: undefined,
        reasoningStreaming: false,
        streaming: false
      };
      return { messages: withAssistant };
  }
}

export function QuickChatApp(): React.JSX.Element {
  const [state, dispatch] = useReducer(reduceQuickChat, { messages: [] });
  const [input, setInput] = useState("");
  const [bootstrap, setBootstrap] = useState<DesktopBootstrap>();
  const [settings, setSettings] = useState<DesktopQuickChatSettings>();
  const [context, setContext] = useState<DesktopQuickChatScreenContext>({});
  const [clickThrough, setClickThrough] = useState(false);
  const [projectId, setProjectId] = useState<string | undefined>(undefined);
  const [modelAlias, setModelAlias] = useState<string | undefined>(undefined);
  const [thinking, setThinking] = useState<ThinkingSelection>("off");
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [thinkingMenu, setThinkingMenu] = useState<{ open: boolean; focus: boolean }>({ open: false, focus: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const appearance = useDesktopAppearance(setError);
  const bootstrapAppearance = appearance.bootstrap;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const scrollPinnedRef = useRef(true);
  const modelAnchorRef = useRef<HTMLDivElement>(null);
  const thinkingAnchorRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const projectIdRef = useRef<string | undefined>(undefined);
  const sessionIdRef = useRef<string | undefined>(undefined);
  const activeRunIdRef = useRef<string | undefined>(undefined);
  const [activeRunId, setActiveRunId] = useState<string | undefined>(undefined);
  const pendingSendRef = useRef<{ input: string } | undefined>(undefined);
  const runtimeModelAliasRef = useRef<string | undefined>(undefined);
  const runtimeThinkingRef = useRef<ThinkingSelection>("off");
  const settingsRef = useRef<DesktopQuickChatSettings | undefined>(undefined);
  const contextPreferenceRevisionRef = useRef(0);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    if (!bootstrap) return;
    bootstrapAppearance(bootstrap);
  }, [bootstrapAppearance, bootstrap]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [nextSettings, nextBootstrap, cachedContext, nextClickThrough] = await Promise.all([
          window.biny.quickChatSettings(),
          window.biny.bootstrap(),
          window.biny.quickChatScreenContext(),
          window.biny.getQuickChatClickThrough()
        ]);
        if (cancelled) return;
        setSettings(nextSettings);
        settingsRef.current = nextSettings;
        setBootstrap(nextBootstrap);
        setContext(cachedContext);
        setClickThrough(nextClickThrough);
        const projectId = nextBootstrap.activeProjectId ?? nextBootstrap.projects.at(0)?.id;
        projectIdRef.current = projectId;
        setProjectId(projectId);
        const runtimeInfo = nextBootstrap.workspace?.runtime?.info;
        const initialModel = runtimeInfo?.modelAlias
          ? nextBootstrap.workspace?.pickerModels.find((model) => model.alias === runtimeInfo.modelAlias)
          : nextBootstrap.workspace?.pickerModels.at(0);
        const initialAlias = runtimeInfo?.modelAlias ?? initialModel?.alias;
        const initialThinking = runtimeInfo?.thinking ?? initialModel?.defaultThinking ?? "off";
        setModelAlias(initialAlias);
        setThinking(initialThinking);
        runtimeModelAliasRef.current = initialAlias;
        runtimeThinkingRef.current = initialThinking;
      } catch (nextError) {
        if (!cancelled) setError(errorText(nextError));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => window.biny.onQuickChatContext(setContext), []);

  useEffect(() => {
    const unsubscribe = window.biny.onQuickChatFocusInput(() => inputRef.current?.focus());
    inputRef.current?.focus();
    return unsubscribe;
  }, []);

  useEffect(() => window.biny.onQuickChatClickThroughChanged(setClickThrough), []);

  useEffect(() => {
    const batcher = createDesktopEventBatcher((batch) => {
      const projectId = projectIdRef.current;
      if (!projectId) return;
      for (const envelope of batch) {
        const event = envelope.event;
        if (!event || envelope.projectId !== projectId) continue;

        const sessionId = sessionIdRef.current;
        if (!sessionId) {
          const pending = pendingSendRef.current;
          if (!pending || event.type !== "run.started" || event.input !== pending.input) continue;
          sessionIdRef.current = event.sessionId;
          activeRunIdRef.current = event.runId;
          setActiveRunId(event.runId);
        }
        if (event.sessionId !== sessionIdRef.current) continue;
        if (activeRunIdRef.current && event.runId !== activeRunIdRef.current) continue;
        if (isTerminalRunEvent(event)) pendingSendRef.current = undefined;
        handleQuickChatEvent(event, dispatch, setBusy, activeRunIdRef, setActiveRunId);
      }
    });
    const unsubscribe = window.biny.onAgentEvent(batcher.push);
    return () => { unsubscribe(); batcher.dispose(); };
  }, []);

  useEffect(() => {
    const node = inputRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = String(Math.min(node.scrollHeight, 132)) + "px";
  }, [input]);

  useEffect(() => {
    if (!scrollPinnedRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      const node = scrollRef.current;
      if (node && scrollPinnedRef.current) node.scrollTop = node.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [state.messages]);

  const handleOpenExternal = useCallback((url: string) => { void window.biny.openExternal(url); }, []);
  const handlePreviewFile = useCallback((path: string) => {
    const currentProjectId = projectIdRef.current;
    if (currentProjectId) void window.biny.openWorkspaceFile(currentProjectId, path);
  }, []);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || composingRef.current || event.keyCode === 229) return;
      if (event.key === "Escape") {
        if (modelMenuOpen || thinkingMenu.open) return;
        event.preventDefault();
        void window.biny.hideQuickChat();
      } else if (event.key === " " && (event.metaKey || event.ctrlKey) && event.shiftKey) {
        event.preventDefault();
        void window.biny.hideQuickChat();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [modelMenuOpen, thinkingMenu.open]);

  const models = useMemo(() => bootstrap?.workspace?.pickerModels ?? [], [bootstrap]);
  const selectedModel = useMemo(
    () => models.find((model) => model.alias === modelAlias) ?? models.at(0),
    [modelAlias, models]
  );
  const selectedAlias = selectedModel?.alias;
  const thinkingLevels = useMemo(
    () => selectedModel ? modelThinkingSelections(selectedModel) : [],
    [selectedModel]
  );
  const currentThinking = selectedModel?.efforts.length ? thinking : "off";
  const hasModel = selectedAlias !== undefined && models.length > 0;
  // 推理强度悬停展开；模型面板开着时不抢占。
  const thinkingHover = useHoverMenu((open) => {
    if (open && modelMenuOpen) return;
    setThinkingMenu((current) => open ? { open: true, focus: current.open && current.focus } : { open: false, focus: false });
  }, !busy);
  const noProject = projectId === undefined;
  const includeContext = settings?.injectScreenContext ?? true;
  const contextAttached = includeContext && Boolean(context.promptContext);
  const windowTitle = context.frontApp?.url
    ? safeUrlHost(context.frontApp.url) ?? context.frontApp.windowTitle
    : context.frontApp?.windowTitle;

  const send = useCallback(async (): Promise<void> => {
    const text = input.trim();
    const currentProjectId = projectIdRef.current;
    if (!text || busy || !currentProjectId || !hasModel) return;
    setBusy(true);
    setError(undefined);
    const pending = { input: text };
    pendingSendRef.current = pending;
    try {
      const nextThinking = selectedModel?.efforts.length ? thinking : "off";
      if (runtimeModelAliasRef.current !== selectedAlias || runtimeThinkingRef.current !== nextThinking) {
        const info = await window.biny.switchModel(currentProjectId, selectedAlias!, nextThinking);
        runtimeModelAliasRef.current = info.modelAlias;
        runtimeThinkingRef.current = info.thinking;
      }
      const committedSettings = contextAttached ? await window.biny.quickChatSettings() : undefined;
      const attachContext = contextAttached
        && committedSettings?.injectScreenContext === true
        && settingsRef.current?.injectScreenContext === true;
      const userMessageId = nextMessageId("user");
      scrollPinnedRef.current = true;
      dispatch({
        type: "append-user",
        message: {
          id: userMessageId,
          role: "user",
          content: text,
          reasoning: "",
          reasoningStreaming: false,
          streaming: false,
          withScreenContext: attachContext
        }
      });
      setInput("");
      let receipt;
      try {
        receipt = await window.biny.sendPrompt(
          currentProjectId,
          sessionIdRef.current,
          text,
          [],
          undefined,
          undefined,
          undefined,
          attachContext ? context.promptContext : undefined
        );
      } catch (sendPromptError) {
        dispatch({ type: "remove-message", id: userMessageId });
        setInput(text);
        throw sendPromptError;
      }
      if (pendingSendRef.current !== pending) return;
      sessionIdRef.current = receipt.sessionId;
      activeRunIdRef.current = receipt.runId;
      setActiveRunId(receipt.runId);
      pendingSendRef.current = undefined;
      dispatch({ type: "ensure-assistant", runId: receipt.runId });
    } catch (sendError) {
      if (pendingSendRef.current !== pending) return;
      pendingSendRef.current = undefined;
      activeRunIdRef.current = undefined;
      setActiveRunId(undefined);
      setBusy(false);
      setError(errorText(sendError));
    }
  }, [busy, context.promptContext, contextAttached, hasModel, input, selectedAlias, selectedModel, thinking]);

  const chooseModel = useCallback((alias: string): void => {
    const next = models.find((model) => model.alias === alias);
    if (!next) return;
    setModelAlias(alias);
    setThinking((current) => thinkingSelectionForModel(current, next) ?? "off");
    setModelMenuOpen(false);
  }, [models]);

  const chooseThinking = useCallback((next: ThinkingSelection): void => {
    setThinking(next);
    setThinkingMenu({ open: false, focus: false });
  }, []);

  const updateIncludeContext = useCallback(async (enabled: boolean): Promise<void> => {
    const current = settingsRef.current;
    if (!current) return;
    const revision = ++contextPreferenceRevisionRef.current;
    const next = { ...current, injectScreenContext: enabled };
    setSettings(next);
    settingsRef.current = next;
    try {
      await window.biny.setQuickChatSettings(next);
    } catch (settingsError) {
      if (contextPreferenceRevisionRef.current === revision) {
        setError(`${errorText(settingsError)}。保存尚未确认，当前选择仅在本窗口保留。`);
      }
    }
  }, []);

  const loadTraversal = useCallback(async (): Promise<void> => {
    const pid = context.frontApp?.pid;
    if (!pid) return;
    try {
      setContext(await window.biny.traverseQuickChatApp(pid));
    } catch (traversalError) {
      setError(errorText(traversalError));
    }
  }, [context.frontApp?.pid]);

  const setRuntimeClickThrough = useCallback(async (): Promise<void> => {
    try {
      setClickThrough(await window.biny.setQuickChatClickThrough(!clickThrough));
    } catch (clickThroughError) {
      setError(errorText(clickThroughError));
    }
  }, [clickThrough]);

  const stop = useCallback(async (): Promise<void> => {
    const currentProjectId = projectIdRef.current;
    const runId = activeRunIdRef.current;
    if (!currentProjectId || !runId) return;
    try {
      await window.biny.cancelRun(currentProjectId, runId);
    } catch (stopError) {
      setError(errorText(stopError));
    }
  }, []);

  const resolvePermission = useCallback(async (requestId: string, decision: PermissionResult): Promise<void> => {
    const currentProjectId = projectIdRef.current;
    if (!currentProjectId) return;
    try {
      await window.biny.resolvePermission(currentProjectId, requestId, decision);
    } catch (permError) {
      setError(errorText(permError));
    }
  }, []);

  const openInMainWindow = useCallback((): void => {
    const currentProjectId = projectIdRef.current;
    if (!currentProjectId) return;
    void window.biny.openQuickChatInMain(currentProjectId, sessionIdRef.current);
  }, []);

  const startNewChat = useCallback((): void => {
    if (busy) return;
    sessionIdRef.current = undefined;
    activeRunIdRef.current = undefined;
    setActiveRunId(undefined);
    pendingSendRef.current = undefined;
    dispatch({ type: "reset" });
    setError(undefined);
  }, [busy]);

  return (
    <AppearanceProvider snapshot={appearance.snapshot}><div className="quickchat-root">
      <header className="quickchat-titlebar">
        <div className="quickchat-title" aria-label="Quick Chat">
          <span className="quickchat-title-mark"><Icon name="spark" size={14} /></span>
          <span>快速对话{clickThrough ? " · ambient（按快捷键唤醒）" : ""}</span>
        </div>
        <div className="quickchat-title-actions">
          {selectedModel?.efforts.length ? (
            <div className="quickchat-model-anchor" onPointerEnter={thinkingHover.onPointerEnter} onPointerLeave={thinkingHover.onPointerLeave} ref={thinkingAnchorRef}>
              <button
                aria-expanded={thinkingMenu.open}
                aria-haspopup="menu"
                aria-label={`推理强度 ${thinkingLabel(currentThinking)}`}
                className="quickchat-model-button"
                disabled={busy}
                onClick={() => setThinkingMenu({ open: true, focus: true })}
                type="button"
              >
                <Icon name="lightbulb" size={14} />
                <span>{thinkingLabel(currentThinking)}</span>
              </button>
              <ThinkingPickerMenu
                anchorRef={thinkingAnchorRef}
                current={currentThinking}
                focusOnOpen={thinkingMenu.focus}
                hover={thinkingHover}
                levels={thinkingLevels}
                onClose={() => setThinkingMenu({ open: false, focus: false })}
                onSelect={chooseThinking}
                open={thinkingMenu.open && !busy}
              />
            </div>
          ) : null}
          <div className="quickchat-model-anchor" ref={modelAnchorRef}>
            <button
              aria-expanded={modelMenuOpen}
              aria-haspopup="menu"
              className="quickchat-model-button"
              title={selectedModel?.displayName}
              disabled={!hasModel || busy}
              onClick={() => setModelMenuOpen((open) => !open)}
              type="button"
            >
              <span>{selectedModel?.displayName ?? "无可用模型"}</span>
              <Icon name="chevron" size={12} />
            </button>
            <ModelPickerMenu
              anchorRef={modelAnchorRef}
              currentAlias={selectedAlias}
              models={models}
              onClose={() => setModelMenuOpen(false)}
              onSelectModel={chooseModel}
              open={modelMenuOpen}
            />
          </div>
          <button
            aria-label={clickThrough ? "关闭点击穿透" : "开启点击穿透"}
            className="quickchat-icon-button"
            onClick={() => void setRuntimeClickThrough()}
            title={clickThrough ? "关闭点击穿透" : "开启点击穿透"}
            type="button"
          >
            <Icon name={clickThrough ? "eye-off" : "eye"} size={16} />
          </button>
          {projectId ? (
            <button
              aria-label="在主窗口打开"
              className="quickchat-icon-button"
              onClick={openInMainWindow}
              title={state.messages.length > 0 ? "在主窗口中打开当前会话" : "切换到主窗口"}
              type="button"
            >
              <Icon name="external" size={16} />
            </button>
          ) : null}
          <button
            aria-label="新建快速对话"
            className="quickchat-icon-button"
            disabled={busy}
            onClick={startNewChat}
            title={busy ? "等待当前回复完成后可新建对话" : "新建对话"}
            type="button"
          >
            <Icon name="add" size={16} />
          </button>
          <button aria-label="隐藏快速对话" className="quickchat-icon-button" onClick={() => void window.biny.hideQuickChat()} title="隐藏窗口（Esc）" type="button">
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      {context.frontApp ? (
        <section className="quickchat-context-chip" aria-label="当前前台应用上下文">
          {context.appIconDataUrl ? <img alt="" className="quickchat-context-icon" src={context.appIconDataUrl} /> : <span className="quickchat-context-icon quickchat-context-icon-placeholder"><Icon name="display" size={16} /></span>}
          <div className="quickchat-context-copy">
            <strong>{context.frontApp.appName || "前台应用"}</strong>
            <span>{windowTitle || "当前窗口"}</span>
          </div>
          <div className="quickchat-context-actions">
            {context.traversal?.source === "ax" ? <span className="quickchat-context-status" title="已读取窗口文本">·✓</span> : null}
            {!context.traversal?.content && !context.frontApp.permissionDenied ? (
              <button className="quickchat-context-read" onClick={() => void loadTraversal()} type="button">读取内容</button>
            ) : null}
            {context.frontApp.permissionDenied ? (
              <button className="quickchat-context-read" onClick={() => void window.biny.openSystemSettings("accessibility")} type="button">授权辅助功能</button>
            ) : null}
            <button
              aria-label={includeContext ? "不附带前台上下文" : "附带前台上下文"}
              className="quickchat-context-toggle"
              onClick={() => void updateIncludeContext(!includeContext)}
              title={includeContext ? "本轮会附带前台应用上下文" : "本轮不附带前台应用上下文"}
              type="button"
            >
              <Icon name={includeContext ? "eye" : "eye-off"} size={14} />
            </button>
          </div>
        </section>
      ) : null}

      <main
        className="quickchat-messages"
        onScroll={(event) => {
          const el = event.currentTarget;
          scrollPinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        ref={scrollRef}
      >
        {state.messages.length === 0 ? (
          <div className="quickchat-empty">
            <strong>{noProject ? "先在主窗口打开一个项目" : !hasModel ? "先配置一个可用模型" : "问点什么…"}</strong>
            <span>{context.frontApp ? "已识别 " + context.frontApp.appName + "，可选择是否附带当前窗口上下文。" : "按 Command+Shift+Space 可再次唤起并刷新上下文。"}</span>
          </div>
        ) : (
          state.messages.map((message) => (
            <article className={["quickchat-message", "quickchat-message-" + message.role].join(" ")} key={message.id}>
              {message.role === "user" ? (
                <>
                  {message.withScreenContext ? <span className="quickchat-message-context">已附带前台上下文</span> : null}
                  <div className="quickchat-user-text">{message.content}</div>
                </>
              ) : (
                <>
                  {message.reasoning ? (
                    <QuickChatReasoning reasoning={message.reasoning} streaming={message.reasoningStreaming} />
                  ) : null}
                  {message.activity ? <div className="quickchat-activity">{message.activity}</div> : null}
                  {message.permissions?.map((tool) => (
                    <ToolPermission key={tool.permission?.requestId ?? tool.id} tool={tool} onResolvePermission={resolvePermission} />
                  ))}
                  {message.questions?.map((tool) => <UserInputCard key={tool.id} tool={tool} projectId={projectId ?? ""} sessionId={message.questionSessionId} running={message.id === activeRunId} />)}
                  {message.content ? (
                    <MarkdownContent
                      content={message.content}
                      streaming={message.streaming}
                      onOpenExternal={handleOpenExternal}
                      onPreviewFile={handlePreviewFile}
                      projectId={projectId ?? ""}
                    />
                  ) : message.streaming ? (
                    <span className="quickchat-typing" aria-label="正在生成"><i /><i /><i /></span>
                  ) : null}
                </>
              )}
            </article>
          ))
        )}
      </main>

      {error ? <div className="quickchat-error" role="alert">{error}</div> : null}
      {noProject ? <div className="quickchat-banner">还没有可用项目，请先在主窗口打开一个项目。</div> : null}
      {!noProject && !hasModel ? <div className="quickchat-banner">当前项目没有可用模型，请先在主窗口配置连接。</div> : null}

      <footer className="quickchat-composer">
        <textarea
          aria-label="快速对话输入"
          autoFocus
          className="quickchat-input"
          disabled={noProject || !hasModel}
          maxLength={MAX_INPUT_LENGTH}
          onChange={(event) => setInput(event.target.value)}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={() => { composingRef.current = false; }}
          onKeyDown={(event) => {
            if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={context.frontApp ? "和 " + context.frontApp.appName + " 对话…" : "发消息…（Enter 发送，Shift+Enter 换行）"}
          ref={inputRef}
          rows={1}
          value={input}
        />
        <div className="quickchat-composer-footer">
          <span className="quickchat-composer-hint">{includeContext ? "当前窗口上下文已开启" : "仅发送输入内容"}</span>
          <button
            aria-label={busy ? "停止生成" : "发送"}
            className="quickchat-send"
            disabled={busy ? activeRunId === undefined : !input.trim() || noProject || !hasModel}
            onClick={() => void (busy ? stop() : send())}
            type="button"
          >
            <Icon name={busy ? "stop" : "arrow-up"} size={16} />
          </button>
        </div>
      </footer>
    </div></AppearanceProvider>
  );
}

function handleQuickChatEvent(
  event: AgentHostEvent,
  dispatch: Dispatch<QuickChatAction>,
  setBusy: (busy: boolean) => void,
  activeRunIdRef: { current: string | undefined },
  setActiveRunId: (runId: string | undefined) => void
): void {
  if (event.type === "run.started") {
    activeRunIdRef.current = event.runId;
    setActiveRunId(event.runId);
    dispatch({ type: "ensure-assistant", runId: event.runId });
    return;
  }
  if (event.type === "assistant.delta") {
    dispatch({ type: "assistant-delta", runId: event.runId, content: event.content });
    return;
  }
  if (event.type === "assistant.completed") {
    dispatch({ type: "assistant-completed", runId: event.runId, content: event.content });
    return;
  }
  if (event.type === "reasoning.started") {
    dispatch({ type: "reasoning-started", runId: event.runId });
    return;
  }
  if (event.type === "reasoning.delta") {
    dispatch({ type: "reasoning-delta", runId: event.runId, content: event.content });
    return;
  }
  if (event.type === "reasoning.completed") {
    dispatch({ type: "reasoning-completed", runId: event.runId });
    return;
  }
  if ((event.type === "tool.started" || event.type === "tool.completed" || event.type === "tool.failed") && event.tool === "AskUserQuestion") {
    dispatch({ type: "question-event", runId: event.runId, event });
    return;
  }
  if (event.type === "permission.requested") {
    dispatch({ type: "permission-requested", runId: event.runId, event });
    return;
  }
  if (event.type === "permission.resolved") {
    dispatch({ type: "permission-resolved", runId: event.runId, event });
    return;
  }
  if (event.type === "tool.started") {
    dispatch({ type: "tool-started", runId: event.runId, tool: event.tool });
    return;
  }
  if (!isTerminalRunEvent(event)) return;
  const fallback = event.type === "run.failed"
    ? event.error
    : event.type === "run.blocked"
      ? event.summary
      : event.type === "run.incomplete" || event.type === "run.cancelled" || event.type === "run.aborted"
        ? event.reason
        : undefined;
  dispatch({ type: "finish-run", runId: event.runId, fallback });
  setBusy(false);
  activeRunIdRef.current = undefined;
  setActiveRunId(undefined);
}

function QuickChatReasoning({ reasoning, streaming }: { reasoning: string; streaming: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(streaming);
  return (
    <details
      className="quickchat-reasoning"
      onToggle={(event) => setOpen(event.currentTarget.open)}
      open={open}
    >
      <summary>{streaming ? "正在思考" : "思考过程"}</summary>
      <div>{reasoning}</div>
    </details>
  );
}

function safeUrlHost(value: string): string | undefined {
  try {
    return new URL(value).host || undefined;
  } catch {
    return undefined;
  }
}

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
