import type { LocalReferenceResult } from "../../../../session/localReferences.js";
/**
 * 桌面端聊天输入区。
 *
 * 用原生表单组合附件、多行编辑器和底部工具栏；模型切换、附件保存和
 * Agent 执行仍沿用原有数据流。输入与补全的局部交互由 PromptInput 负责。
 */
import { useTooltip } from "@astryxdesign/core/Tooltip";
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ModelRuntimeInfo } from "../../../../llm/ModelManager.js";
import type { AgentCapabilitySelection } from "../../../../agent/capabilitySelection.js";
import type { ModelChoice } from "../../../../llm/ModelManager.js";
import { modelThinkingSelections, thinkingSelectionForModel, type ThinkingSelection } from "../../../../llm/modelThinking.js";
import type { DesktopAttachment, DesktopBackgroundProcessOutputOptions, DesktopBackgroundProcessOutputResult, DesktopModelConnection, DesktopCapabilityDefaults, DesktopProject, DesktopSessionDocument, DesktopSkillCatalogEntry, DesktopToolCatalogEntry } from "../../../protocol.js";
import { DESKTOP_SLASH_COMMANDS } from "../../../protocol.js";
import { catalogForConnection } from "../providerCatalog.js";
import { formatContextUsage, type ContextUsage } from "../usagePresentation.js";
import { AttachmentList } from "./composer/AttachmentList.js";
import type { PendingAttachment } from "./composer/AttachmentList.js";
import { ComposerActionButton } from "./composer/ComposerActionButton.js";
import { CapabilitiesMenu } from "./composer/CapabilitiesMenu.js";
import { capabilitySelectionBadge } from "./composer/capabilitySelectionView.js";
import { ModelPickerMenu } from "./composer/ModelPickerMenu.js";
import { thinkingLabel } from "./composer/composerLabels.js";
import { Icon } from "./Icon.js";
import { ProviderBrandGlyph } from "./ProviderBrandGlyph.js";
import { ProviderBrandIcon } from "./ProviderBrandIcon.js";
import { modelFamilyIconId, resolveProviderIconId } from "../providerIconIds.js";
import { isResumeInput } from "./composer/resumeInput.js";
import { SendOrStopButton } from "./composer/SendOrStopButton.js";
import { PromptInput } from "./composer/PromptInput.js";
import { desktopCommandAllowsNoModel } from "./composer/desktopSlashCommands.js";
import { insertDraftReference, materializeDraftReferences, normalizeDraftReferences, reconcileDraftReferenceChange,
  referenceDraftHistoryStep, type ReferenceDraft, type ReferenceDraftTransition } from "./composer/referenceCompletion.js";
import type { BackgroundProcessSnapshot, QueuedRunMessageSnapshot } from "../../../../runtime/agentEvents.js";
import { ComposerDraftState } from "./composer/composerDraft.js";
import { QueuedMessages } from "./composer/QueuedMessages.js";
import { BackgroundTasksBar } from "./composer/BackgroundTasksBar.js";

export type ComposerMemoryState = "unknown" | "enabled" | "disabled";

export interface ComposerHandle {
  submitSuggestion(text: string): Promise<void>;
  appendText(text: string): void;
  appendReference(reference: Pick<LocalReferenceResult, "kind" | "label" | "uri">): void;
}

interface ComposerProps {
  externalAgent?: boolean;
  ref?: React.Ref<ComposerHandle>;
  project?: DesktopProject;
  /** 未发送草稿的附件与引用目标；能力目录和模型仍使用工作区项目。 */
  draftProjectId?: string;
  sessionId?: string;
  drafts: Map<string, ComposerDraftState>;
  draftKey: string;
  /** 导航引用可早于 React 卸载更新，派发前同步确认提交仍属于当前聊天。 */
  isSubmissionCurrent?(): boolean;
  runtimeInfo?: ModelRuntimeInfo;
  models: ModelChoice[];
  connections?: readonly DesktopModelConnection[];
  fastMode?: boolean;
  onChangeFastMode(fastMode: boolean): void;
  /** 已解析好的上下文用量；取不到真实数字时为空，此时不展示用量。 */
  contextUsage?: ContextUsage;
  memoryState: ComposerMemoryState;
  memoryToggleBusy: boolean;
  memoryToggleDisabled: boolean;
  memoryToggleDisabledReason?: string;
  running: boolean;
  compacting?: boolean;
  recovery?: DesktopSessionDocument["recovery"];
  onResume(): Promise<void>;
  runtimeBusy: boolean;
  activeRunId?: string;
  queuedMessages: readonly QueuedRunMessageSnapshot[];
  backgroundProcesses?: readonly BackgroundProcessSnapshot[];
  onReadBackgroundProcessOutput?(processId: string, options?: DesktopBackgroundProcessOutputOptions): Promise<DesktopBackgroundProcessOutputResult>;
  onStopBackgroundProcess?(processId: string): Promise<BackgroundProcessSnapshot>;
  onOpenExternal?(url: string): void;
  resourceState?: "loading" | "ready" | "degraded";
  resourceRevision?: number;
  skillWarnings?: string[];
  sessionWriterConflict: boolean;
  modelSetupRequired: boolean;
  focusToken: number;
  prefillInput?: string;
  capabilityDefaults: DesktopCapabilityDefaults;
  skills: DesktopSkillCatalogEntry[];
  toolCatalog: DesktopToolCatalogEntry[];
  onPrepare?(): Promise<void>;
  onSend(input: string, attachments: DesktopAttachment[], delivery?: "steer" | "queue", idempotencyKey?: string, capabilitySelection?: AgentCapabilitySelection, fastMode?: boolean, expectedRunId?: string): Promise<void>;
  onMutateQueuedMessage(action: "update" | "remove" | "move" | "steer" | "send-all", mutation?: { messageId?: string; input?: string; targetMessageId?: string; placeAfter?: boolean }): Promise<void>;
  /** 正在编辑的历史消息；nonce 变化时把 value 回填进输入框并聚焦。 */
  editingMessage?: { nonce: number; value: string };
  /** 提交编辑：原位替换该消息并重新生成回复。 */
  onSubmitEdit(input: string): Promise<void>;
  /** 取消编辑（横幅 X / 退出编辑态）。 */
  onCancelEdit(): void;
  onSlashCommand(command: string): Promise<void>;
  onStop(): Promise<void>;
  onToggleMemory(): Promise<void>;
  onSwitchModel(alias: string, thinking: ThinkingSelection): Promise<void>;
  onSaveAttachment(file: File): Promise<DesktopAttachment>;
  /** 打开 MCP 设置页（能力菜单的 MCP 区跳转入口）。 */
  onOpenMcpSettings?(): void;
  /** 打开模型供应商设置页（未配置模型时的直达引导）。 */
  onOpenModelSettings?(): void;
  /** 重新拉取工具目录与技能目录（能力菜单的刷新入口）。 */
  onRefreshCatalog?(): void;
  onInspectReference?(reference: Pick<LocalReferenceResult, "projectId" | "uri">): void;
  onWarning(message: string): void;
  onSubmitError(message: string): void;
}

type ComposerMenu = "model" | "capabilities" | null;
type PendingModelSelection = { alias: string; thinking: ThinkingSelection };

const MAX_COMPOSER_ATTACHMENTS = 8;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function selectionFromDefaults(defaults: DesktopCapabilityDefaults): AgentCapabilitySelection {
  return {
    tools: defaults.tools === "none" ? [] : defaults.tools,
    skills: defaults.skills === "none" ? [] : defaults.skills
  };
}

export const Composer = memo(function Composer({
  ref,
  project,
  draftProjectId = project?.id,
  drafts,
  draftKey,
  isSubmissionCurrent,
  runtimeInfo,
  models,
  connections,
  fastMode = false,
  onChangeFastMode,
  contextUsage,
  memoryState,
  memoryToggleBusy,
  memoryToggleDisabled,
  memoryToggleDisabledReason,
  running,
  runtimeBusy: _runtimeBusy,
  activeRunId,
  compacting = false,
  recovery,
  onResume,
  queuedMessages,
  backgroundProcesses,
  onReadBackgroundProcessOutput,
  onStopBackgroundProcess,
  onOpenExternal,
  resourceState,
  resourceRevision,
  skillWarnings,
  sessionWriterConflict,
  modelSetupRequired,
  focusToken,
  prefillInput,
  capabilityDefaults,
  skills,
  toolCatalog,
  sessionId,
  onPrepare,
  onSend,
  onMutateQueuedMessage,
  editingMessage,
  onSubmitEdit,
  onCancelEdit,
  onSlashCommand,
  onStop,
  onToggleMemory,
  onSwitchModel,
  onSaveAttachment,
  onOpenMcpSettings,
  onOpenModelSettings,
  onRefreshCatalog,
  onInspectReference,
  onWarning,
  externalAgent = false,
  onSubmitError
}: ComposerProps): React.JSX.Element {
  const [draftState] = useState(() => ComposerDraftState.forKey(drafts, draftKey));
  const snapshot = useSyncExternalStore(draftState.subscribe, draftState.getSnapshot, draftState.getSnapshot);
  const [editDraft, setEditDraft] = useState<ReferenceDraft>({ value: "", tokens: [] });
  const editDraftRef = useRef(editDraft);
  const editingMessageRef = useRef(editingMessage);
  useLayoutEffect(() => { editingMessageRef.current = editingMessage; }, [editingMessage]);
  const editHistory = useRef<ReferenceDraftTransition[]>([]);
  const editing = editingMessage !== undefined;
  const input = editing ? editDraft.value : snapshot.draft.value;
  const referenceTokens = editing ? editDraft.tokens : snapshot.draft.tokens;
  const currentDraft = (): ReferenceDraft => editing ? editDraftRef.current : draftState.getSnapshot().draft;
  const clearHistory = (): void => {
    if (editing) editHistory.current = [];
    else draftState.update({ history: [] });
  };
  const setDraft = useCallback((draft: ReferenceDraft): void => {
    if (editing) { editDraftRef.current = draft; setEditDraft(draft); }
    else draftState.update({ draft });
  }, [draftState, editing]);
  const rememberDraft = useCallback((draft: ReferenceDraft): void => {
    if (editing) {
      editHistory.current = [...editHistory.current, { before: editDraftRef.current, after: draft }].slice(-100);
      editDraftRef.current = draft;
      setEditDraft(draft);
    } else {
      draftState.update((current) => ({ draft, history: [...current.history, { before: current.draft, after: draft }].slice(-100) }));
    }
  }, [draftState, editing]);
  const changeDraft = (value: string, inputType?: string): void => {
    const previous = currentDraft();
    if (inputType === "historyUndo" || inputType === "historyRedo") {
      const history = editing ? editHistory.current : draftState.getSnapshot().history;
      const restored = referenceDraftHistoryStep(previous, value, inputType === "historyUndo" ? "undo" : "redo", history);
      if (restored) { setDraft(restored); return; }
    }
    const tokens = reconcileDraftReferenceChange(previous.value, value, previous.tokens);
    rememberDraft(normalizeDraftReferences(value, tokens));
  };
  const attachments = editing ? [] : snapshot.attachments;
  const pendingAttachments = editing ? [] : snapshot.pendingAttachments;
  const setAttachments = (change: DesktopAttachment[] | ((current: DesktopAttachment[]) => DesktopAttachment[])): void => {
    draftState.update((current) => ({ attachments: typeof change === "function" ? change(current.attachments) : change }));
  };
  const setPendingAttachments = (change: PendingAttachment[] | ((current: PendingAttachment[]) => PendingAttachment[])): void => {
    draftState.update((current) => ({ pendingAttachments: typeof change === "function" ? change(current.pendingAttachments) : change }));
  };
  const [capabilitySelection, setCapabilitySelection] = useState<AgentCapabilitySelection>(() => selectionFromDefaults(capabilityDefaults));
  const [menu, setMenu] = useState<ComposerMenu>(null);
  const [localBusy, setBusy] = useState(false);
  const busy = compacting || localBusy || snapshot.submitting || (!editing && snapshot.pendingAttachments.some((item) => item.status === "uploading"));
  const [stopPending, setStopPending] = useState(false);
  const [optimisticModel, setOptimisticModel] = useState<PendingModelSelection>();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastQueuedRef = useRef<HTMLButtonElement>(null);
  const cancelReferenceFocusRef = useRef<(() => void) | undefined>(undefined);
  // 新编辑目标与卸载都终止旧输入目标的下一帧副作用。
  useLayoutEffect(() => () => cancelReferenceFocusRef.current?.(), [editingMessage?.nonce]);
  // 侧栏引用只追加到当前草稿，不经过回填或提交路径。
  useImperativeHandle(ref, () => ({
    async submitSuggestion(text) {
      if (!editing) await submit(undefined, text);
    },
    appendText(text) {
      const current = editing ? editDraftRef.current : draftState.getSnapshot().draft;
      const value = `${current.value}${current.value && !/\s$/u.test(current.value) ? " " : ""}${text} `;
      rememberDraft(normalizeDraftReferences(value, current.tokens));
      window.requestAnimationFrame(() => inputRef.current?.focus());
    },
    appendReference(reference) {
      const current = editing ? editDraftRef.current : draftState.getSnapshot().draft;
      const value = `${current.value}${current.value && !/\s$/u.test(current.value) ? " " : ""}`;
      const position = value.length;
      const next = insertDraftReference(value, { start: position, end: position, query: "" }, reference, current.tokens);
      rememberDraft({ value: next.value, tokens: next.tokens });
      // 内容已经追加；后来的输入意图只撤销下一帧的聚焦和光标移动。
      cancelReferenceFocusRef.current?.();
      const input = inputRef.current;
      if (!input) return;
      const ownerDocument = input.ownerDocument;
      const ownerWindow = ownerDocument.defaultView;
      const intentEvents = ["pointerdown", "keydown", "input", "compositionstart", "focusin"] as const;
      const scheduled: { frame?: number } = {};
      const cancel = (): void => {
        if (cancelReferenceFocusRef.current !== cancel) return;
        cancelReferenceFocusRef.current = undefined;
        if (scheduled.frame !== undefined) window.cancelAnimationFrame(scheduled.frame);
        for (const event of intentEvents) ownerDocument.removeEventListener(event, cancel, true);
        ownerWindow?.removeEventListener("blur", cancel);
      };
      cancelReferenceFocusRef.current = cancel;
      // 捕获阶段也能观察被输入框补全菜单 stopPropagation 的按键。
      // 不监听 select/selectionchange：受控 value 提交本身也可能发出它们。
      for (const event of intentEvents) ownerDocument.addEventListener(event, cancel, true);
      ownerWindow?.addEventListener("blur", cancel);
      scheduled.frame = window.requestAnimationFrame(() => {
        if (cancelReferenceFocusRef.current !== cancel) return;
        cancel();
        if (inputRef.current !== input || !input.isConnected || input.disabled || input.closest("[inert]")) return;
        input.focus();
        input.setSelectionRange(next.cursor, next.cursor);
      });
    }
  }));
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const capabilityAnchorRef = useRef<HTMLDivElement>(null);
  const modelAnchorRef = useRef<HTMLDivElement>(null);
  const modelSwitchPromiseRef = useRef<Promise<void> | undefined>(undefined);
  const modelSwitchRequestRef = useRef(0);
  const submitFlightRef = useRef(false);
  const addingFiles = useRef(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const defaultToolSelection = capabilityDefaults.tools;
  const defaultSkillSelection = capabilityDefaults.skills;

  useEffect(() => {
    setCapabilitySelection(selectionFromDefaults({ tools: defaultToolSelection, skills: defaultSkillSelection }));
  }, [defaultSkillSelection, defaultToolSelection]);

  useEffect(() => {
    if (focusToken) inputRef.current?.focus();
  }, [focusToken]);

  useEffect(() => {
    if (prefillInput === undefined) return;
    draftState.update({ history: [], draft: normalizeDraftReferences(prefillInput, []) });
    inputRef.current?.focus();
  }, [prefillInput, draftState]);

  // 编辑模式：横幅常驻 + 新的编辑请求（nonce）到达时回填一次文本并聚焦。
  const editNonce = editingMessage?.nonce;
  useEffect(() => {
    if (editNonce === undefined) return;
    clearHistory();
    setDraft(normalizeDraftReferences(editingMessage?.value ?? "", []));
    inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只对新的编辑请求响应，回填取当帧闭包
  }, [editNonce, setDraft]);

  useEffect(() => {
    if (!running) setStopPending(false);
  }, [running]);

  useEffect(() => {
    if (!menu) return;
    const isInsideOpenMenu = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      if (target.closest(".composer-popover")) return true;
      return Boolean(target.closest(`[data-composer-menu="${menu}"]`));
    };
    const close = (event: PointerEvent): void => {
      if (!isInsideOpenMenu(event.target)) setMenu(null);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
      const anchor = menu === "capabilities" ? capabilityAnchorRef : modelAnchorRef;
      anchor.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [menu]);

  const runSlash = async (command: string, consumeDraft: boolean): Promise<void> => {
    if (!project || busy) return;
    if (consumeDraft) {
      clearHistory();
      setDraft({ value: "", tokens: [] });
    }
    setBusy(true);
    try {
      await onSlashCommand(command);
    } catch (slashError) {
      if (consumeDraft) setDraft({ value: command, tokens: [] });
      onWarning(errorMessage(slashError));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (delivery?: "steer" | "queue", suggestion?: string): Promise<void> => {
    if (externalAgent && (running || editing || attachments.length || delivery)) {
      onWarning("ACP 当前支持文本新回合，请等待运行结束；附件、插话和历史改写暂不可用。");
      return;
    }
    const originalSnapshot = draftState.getSnapshot();
    const originalDraft = currentDraft();
    const draft = suggestion === undefined ? originalDraft : { value: suggestion, tokens: [] };
    const sentAttachments = suggestion === undefined ? attachments : [];
    const value = materializeDraftReferences(draft.value, draft.tokens).trim() || (sentAttachments.length ? "请分析这些附件。" : "");
    const resume = suggestion === undefined && recovery?.paused === true && !running && !editing && isResumeInput(draft.value, attachments.length + pendingAttachments.length);
    if (!project || (!value && !resume) || busy || submitFlightRef.current || sessionWriterConflict
      || (modelSetupRequired && (editing || !desktopCommandAllowsNoModel(value))) || memoryToggleBusy || pendingAttachments.length) return;
    // 编辑模式：提交直接走「替换原消息并重新生成」，不携带附件，也不走斜杠命令链路。
    if (editing) {
      submitFlightRef.current = true;
      setBusy(true);
      try {
        const pendingModelSwitch = modelSwitchPromiseRef.current;
        if (pendingModelSwitch) {
          try { await pendingModelSwitch; } catch { return; }
        }
        await onPrepare?.();
        if (!mounted.current || isSubmissionCurrent?.() === false || editingMessageRef.current !== editingMessage) return;
        clearHistory();
        setDraft({ value: "", tokens: [] });
        await onSubmitEdit(value);
      } catch (submitError) {
        if (mounted.current && editingMessageRef.current === editingMessage) {
          setDraft(draft);
          onSubmitError(errorMessage(submitError));
        }
      } finally {
        setBusy(false);
        submitFlightRef.current = false;
        // 提交期间 Composer 会短暂禁用并让编辑器失焦；恢复后主动把
        // 光标交还输入框，用户可以在 Agent 运行时直接继续输入补充要求。
        window.requestAnimationFrame(() => inputRef.current?.focus());
      }
      return;
    }
    submitFlightRef.current = true;
    draftState.update({ submitting: true });
    try {
      const pendingModelSwitch = modelSwitchPromiseRef.current;
      if (pendingModelSwitch) {
        // 斜杠命令也应看到已确认的 Runtime 状态；否则紧接着执行 `/status` 或再次切模
        // 时，命令可能与上一轮切换并发竞争。
        try {
          await pendingModelSwitch;
        } catch {
          // startModelSwitch 已提示具体错误；保留输入，避免继续操作旧模型。
          return;
        }
      }
      // 模型保存属于 App，可跨会话继续；尚未派发的输入只属于原 Composer。
      // 导航卸载后保留原草稿，不把迟到的提交交给新会话的动态回调。
      if (!mounted.current || isSubmissionCurrent?.() === false) return;
      const [slashName] = value.split(/\s+/, 1);
      const slashCommand = DESKTOP_SLASH_COMMANDS.find((command) => command.name === slashName);
      if (sessionWriterConflict) return;
      try { if (slashName !== "/memories") await onPrepare?.(); }
      catch (error) { if (mounted.current) onSubmitError(errorMessage(error)); return; }
      if (!mounted.current || isSubmissionCurrent?.() === false) return;
      // 引用、预填和截图回调仍可在准备期间更新草稿。此时旧提交不再拥有
      // 当前草稿：既不能清空新内容，也不能未经确认把它加入本次发送。
      const preparedSnapshot = draftState.getSnapshot();
      if (suggestion === undefined && (preparedSnapshot.draft !== originalSnapshot.draft
        || preparedSnapshot.history !== originalSnapshot.history
        || preparedSnapshot.attachments !== originalSnapshot.attachments
        || preparedSnapshot.pendingAttachments !== originalSnapshot.pendingAttachments)) {
        onWarning("准备期间草稿已更新，内容已保留，请重新发送。");
        return;
      }
      if (!resume && slashCommand && (value === slashCommand.name || slashCommand.acceptsArgs && slashName !== "/compare")) {
        await runSlash(value, suggestion === undefined);
        return;
      }
      const sentHistory = draftState.getSnapshot().history;
      setBusy(true);
      try {
        // /skills:name 技能调用不再展开正文：原文提交，模型按 <available_skills> 指引
        // 调用 Skill 工具按需加载全文（渐进式披露）。
        // 模型标签已经即时更新，但真正的 Runtime 切换仍需完成后才能发送，
        // 否则用户紧接着按 Enter 时可能把消息发给旧模型。
        // 建议不携带当前草稿，也不能清空或回滚它。
        if (suggestion === undefined) {
          clearHistory();
          setDraft({ value: "", tokens: [] });
          setAttachments([]);
        }
        if (resume) {
          if (!recovery?.canContinue) throw new Error(recovery?.message ?? "当前任务无法继续。");
          await onResume();
        } else {
          await onSend(value, sentAttachments, delivery ?? (running ? "queue" : undefined), globalThis.crypto.randomUUID(), capabilitySelection, fastMode, delivery === "steer" ? activeRunId : undefined);
          // 能力选择文案声明“本条消息生效”，发送成功后自动恢复默认值，避免续轮静默保持禁用。
          if (mounted.current) {
            setCapabilitySelection(selectionFromDefaults({ tools: defaultToolSelection, skills: defaultSkillSelection }));
          }
        }
      } catch (submitError) {
        if (suggestion === undefined) draftState.update({ draft: originalDraft, attachments, history: sentHistory });
        if (mounted.current) onSubmitError(errorMessage(submitError));
      } finally {
        setBusy(false);
      }
    } finally {
      draftState.update({ submitting: false });
      submitFlightRef.current = false;
      // 等 busy 状态提交到 DOM 后再聚焦，避免 focus 落在仍被禁用的编辑器上。
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const addFiles = async (files: File[]): Promise<void> => {
    if (externalAgent) { onWarning("ACP 暂不发送附件，请提供项目内文件路径。"); return; }
    if (editing || !project || !files.length || busy || addingFiles.current || submitFlightRef.current || sessionWriterConflict) return;
    addingFiles.current = true;
    setBusy(true);
    try {
      const existing = new Set([
        ...attachments.map((attachment) => `${attachment.name}:${String(attachment.size)}:${attachment.mimeType}`),
        ...pendingAttachments.map((attachment) => `${attachment.name}:${String(attachment.size)}:${attachment.mimeType}`)
      ]);
      const incoming: File[] = [];
      const skippedReasons: string[] = [];
      for (const file of files) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          skippedReasons.push(`${file.name} 超过 50 MB`);
          continue;
        }
        const key = `${file.name}:${String(file.size)}:${file.type}`;
        if (existing.has(key) || incoming.some((item) => `${item.name}:${String(item.size)}:${item.type}` === key)) {
          skippedReasons.push(`${file.name} 已经添加`);
          continue;
        }
        incoming.push(file);
      }
      if (!incoming.length) {
        if (skippedReasons.length) throw new Error(`${skippedReasons.join("；")}。`);
        return;
      }
      const remainingSlots = MAX_COMPOSER_ATTACHMENTS - attachments.length - pendingAttachments.length;
      if (remainingSlots <= 0) {
        throw new Error(`最多添加 ${String(MAX_COMPOSER_ATTACHMENTS)} 个附件。`);
      }
      if (incoming.length > remainingSlots) {
        skippedReasons.push(`最多添加 ${String(MAX_COMPOSER_ATTACHMENTS)} 个附件，已跳过超出部分`);
        incoming.splice(remainingSlots);
      }
      if (skippedReasons.length) onWarning(`${skippedReasons.join("；")}。`);
      const uploadItems = incoming.map((file) => ({
        file,
        pending: {
          id: globalThis.crypto.randomUUID(),
          mimeType: file.type,
          name: file.name,
          size: file.size,
          status: "uploading" as const
        }
      }));
      setPendingAttachments((current) => [...current, ...uploadItems.map((item) => item.pending)]);
      const results = await Promise.all(uploadItems.map(async ({ file, pending }) => {
        let unsubscribe = (): void => {};
        try {
          // 移除附件只结束此草稿的等待；底层保存可继续，但不能占住下一次操作。
          const canceled = new Promise<undefined>((resolve) => {
            const checkCanceled = (): void => {
              if (!draftState.getSnapshot().pendingAttachments.some((item) => item.id === pending.id)) resolve(undefined);
            };
            unsubscribe = draftState.subscribe(checkCanceled);
            checkCanceled();
          });
          const saved = await Promise.race([onSaveAttachment(file), canceled]);
          if (!saved || !draftState.getSnapshot().pendingAttachments.some((item) => item.id === pending.id)) return { pending };
          return { pending, saved };
        } catch (uploadError) {
          if (!draftState.getSnapshot().pendingAttachments.some((item) => item.id === pending.id)) return { pending };
          const message = errorMessage(uploadError);
          setPendingAttachments((current) => current.map((item) => item.id === pending.id ? { ...item, error: message, status: "error" } : item));
          return { error: message, pending };
        } finally {
          unsubscribe();
        }
      }));
      const activeResults = results.filter((result) => draftState.getSnapshot().pendingAttachments.some((item) => item.id === result.pending.id));
      const completedIds = new Set<string>(activeResults.filter((result) => "saved" in result).map((result) => result.pending.id));
      setPendingAttachments((current) => current.filter((item) => !completedIds.has(item.id)));
      const saved = activeResults.flatMap((result): DesktopAttachment[] => {
        const uploaded = "saved" in result ? result.saved : undefined;
        return uploaded ? [uploaded] : [];
      });
      if (saved.length) setAttachments((current) => [...current, ...saved].slice(0, MAX_COMPOSER_ATTACHMENTS));
      const failed = activeResults.flatMap((result) => "error" in result ? [result.error] : []);
      if (failed.length) onWarning(failed.join("；"));
    } catch (attachmentError) {
      onWarning(errorMessage(attachmentError));
    } finally {
      addingFiles.current = false;
      setBusy(false);
    }
  };

  const requestStop = async (): Promise<void> => {
    setStopPending(true);
    try {
      await onStop();
    } catch (stopError) {
      setStopPending(false);
      onWarning(errorMessage(stopError));
    }
  };

  const activeModel = models.find((model) => model.alias === (optimisticModel?.alias ?? runtimeInfo?.modelAlias));
  const selectedModel = activeModel ?? models[0];
  const currentAlias = activeModel?.alias ?? selectedModel?.alias;
  const runtimeThinking = optimisticModel?.thinking ?? runtimeInfo?.thinking ?? selectedModel?.defaultThinking ?? "off";
  const thinkingLevels: ThinkingSelection[] = selectedModel ? modelThinkingSelections(selectedModel) : [];
  const currentThinking = selectedModel
    ? thinkingSelectionForModel(runtimeThinking, selectedModel)
    : undefined;
  const thinkingAvailable = Boolean(currentThinking && thinkingLevels.length);
  const selectedModelCatalog = selectedModel
    ? catalogForConnection(
      { provider: selectedModel.provider, providerType: selectedModel.providerType },
      selectedModel.baseUrl
    )
    : undefined;
  const toolsSupported = selectedModel?.supportsTools !== false;
  const fastModeSupported = selectedModel?.capabilities?.serviceTiers?.includes("priority") === true;
  const modelName = selectedModel?.displayName ?? runtimeInfo?.modelLabel ?? "未配置模型";
  const startModelSwitch = (alias: string, thinking: ThinkingSelection): void => {
    // An already-open menu must respect the same admission boundary as its trigger.
    if (!project || sessionWriterConflict || busy || submitFlightRef.current) return;
    const requestId = modelSwitchRequestRef.current + 1;
    modelSwitchRequestRef.current = requestId;
    setOptimisticModel({ alias, thinking });
    const request = (async () => await onSwitchModel(alias, thinking))();
    modelSwitchPromiseRef.current = request;
    void request.then(
      () => {
        if (modelSwitchRequestRef.current !== requestId) return;
        modelSwitchPromiseRef.current = undefined;
        setOptimisticModel(undefined);
      },
      (modelError) => {
        if (modelSwitchRequestRef.current !== requestId) return;
        modelSwitchPromiseRef.current = undefined;
        setOptimisticModel(undefined);
        onWarning(errorMessage(modelError));
      }
    );
  };
  const chooseModel = (alias: string): void => {
    const nextModel = models.find((model) => model.alias === alias);
    if (!nextModel) return;
    // 切换模型保留当前档位；新模型不支持时降到它支持的最近较低档。
    const nextThinking = thinkingSelectionForModel(currentThinking ?? runtimeThinking, nextModel) ?? "off";
    // 选中模型后保留模型设置面板，用户可以继续悬停“推理强度”选择档位。
    startModelSwitch(alias, nextThinking);
  };
  const usage = formatContextUsage(contextUsage);
  const contextUsageTooltip = useTooltip({
    alignment: "end",
    delay: 150,
    isEnabled: Boolean(usage),
    placement: "above"
  });
  // 上传附件、压缩或提交（含编辑提交）期间禁用输入框，避免重复提交或在写入前丢字。
  const inputDisabled = sessionWriterConflict || busy;
  const attachmentCount = attachments.length + pendingAttachments.length;
  const hasDraft = Boolean(input.trim() || attachments.length);
  const resumeAction = recovery?.paused === true && !running && !editing && isResumeInput(input, attachmentCount);
  const modelConnectionRequired = modelSetupRequired && (editing || !desktopCommandAllowsNoModel(input));
  const sendDisabled = (externalAgent && (running || editing || attachmentCount > 0 || resumeAction)) || (resumeAction && !recovery?.canContinue) || memoryToggleBusy
    || (!hasDraft && !resumeAction) || !project || sessionWriterConflict || modelConnectionRequired || busy || pendingAttachments.length > 0;
  const sendDisabledReason = externalAgent && (running || editing || attachmentCount > 0 || resumeAction)
    ? "ACP 仅支持运行结束后的文本新回合。" : !project
    ? "请先打开一个项目。"
      : modelConnectionRequired
        ? "还没有可用的模型连接，请先配置模型。"
        : memoryToggleBusy
          ? "正在确认当前聊天的记忆状态，请稍候。"
        : sessionWriterConflict
          ? "会话已在另一个应用中打开，请先在那里关闭后重试。"
        : compacting
          ? "正在压缩上下文，请稍候。"
        : busy
          ? "当前附件或命令正在处理，请稍候。"
          : pendingAttachments.length
            ? "请等待附件处理完成，或移除失败附件。"
          : resumeAction && !recovery?.canContinue
            ? recovery?.message
          : !resumeAction && !input.trim() && !attachments.length
            ? "输入消息或添加附件后发送。"
            : undefined;
  const placeholder = externalAgent && running
    ? "等待 Agent 完成，可先撰写下一条消息…"
    : resumeAction && recovery?.canContinue
      ? "任务已暂停 · 按 Enter 继续，或输入新指令…"
      : running ? "输入下一条消息…" : "输入消息…";
  const capabilityBadge = capabilitySelectionBadge(capabilitySelection, capabilityDefaults);
  const modelSwitchPending = Boolean(optimisticModel);
  const modelSwitchDisabled = !project || sessionWriterConflict || busy;
  const modelSwitchDisabledReason = !project
    ? "请先打开一个项目。"
    : sessionWriterConflict
      ? "会话已在另一个应用中打开。"
      : busy
        ? "当前附件或命令正在处理，请稍候。"
        : undefined;
  // MCP 重连会令 Runtime 暂忙；菜单仍需保持可见，才能展示连接进度。选择用于后续新回合。
  const capabilitySwitchDisabled = externalAgent || !project || busy || sessionWriterConflict;
  const capabilitySwitchDisabledReason = externalAgent ? "此聊天使用外部 Agent 的工具；MCP 在 ACP 连接中配置。" : !project
    ? "请先打开一个项目。"
    : sessionWriterConflict
      ? "会话已在另一个应用中打开。"
      : busy
        ? "当前附件或命令正在处理，请稍候。"
        : undefined;
  useEffect(() => {
    if (modelSwitchDisabled && menu === "model") setMenu(null);
  }, [modelSwitchDisabled, menu]);
  useEffect(() => {
    if (capabilitySwitchDisabled && menu === "capabilities") setMenu(null);
  }, [capabilitySwitchDisabled, menu]);

  return (
    <div
      className={`composer-container biny-composer-frame${running ? " is-running" : ""}${draggingFiles ? " is-file-dragging" : ""}`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        if (!editing && project && !busy && !sessionWriterConflict) setDraggingFiles(true);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDraggingFiles(false);
      }}
      onDrop={(event) => {
        setDraggingFiles(false);
        if (event.defaultPrevented || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        void addFiles([...event.dataTransfer.files]);
      }}
    >
      {draggingFiles ? <div className="attachment-drop-hint" role="status"><Icon name="paperclip" size={22} /><strong>松开以添加附件</strong><span>图片、PDF 和文件 · 最多 8 个，每个 50 MB</span></div> : null}
      {editing ? (
        <div className="composer-edit-banner" role="status">
          <Icon name="edit" size={13} />
          <span>编辑消息{editingMessage?.value ? `「${editingMessage.value.replace(/\s+/gu, " ").trim().slice(0, 28)}${editingMessage.value.trim().length > 28 ? "…" : ""}」` : ""} · 发送后重新生成回复</span>
          <button
            aria-label="取消编辑"
            onClick={() => {
              onCancelEdit();
              inputRef.current?.focus();
            }}
            title="取消编辑（Esc）"
            type="button"
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      ) : null}
      <QueuedMessages
        lastQueuedRef={lastQueuedRef}
        onReturnToDraft={() => inputRef.current?.focus()}
        messages={queuedMessages}
        running={running}
        onError={onWarning}
        onMove={async (messageId, targetMessageId, placeAfter) => await onMutateQueuedMessage("move", { messageId, targetMessageId, placeAfter })}
        onRemove={async (messageId) => await onMutateQueuedMessage("remove", { messageId })}
        onSteer={async (messageId) => await onMutateQueuedMessage("steer", { messageId })}
        onSendNow={async () => await onMutateQueuedMessage("send-all")}
        onUpdate={async (messageId, input) => await onMutateQueuedMessage("update", { messageId, input })}
      />
      <form
        className={`biny-composer${running ? " is-running" : ""}`}
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
      >
        {attachmentCount ? (
          <div className="biny-prompt-attachments">
            <AttachmentList
              projectId={draftProjectId ?? ""}
              attachments={attachments}
              onRemove={(index) => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
              onRemovePending={(id) => {
                setPendingAttachments((current) => current.filter((attachment) => attachment.id !== id));
              }}
              pending={pendingAttachments}
            />
          </div>
        ) : null}
        <PromptInput
          inputRef={inputRef}
          projectId={draftProjectId}
          sessionId={sessionId}
          value={input}
          onChange={changeDraft}
          onReferenceChange={(value, tokens) => rememberDraft({ value, tokens })}
          onInspectReference={onInspectReference}
          referenceTokens={referenceTokens}
          onSubmit={() => void submit()}
          onSteer={running && !editing ? () => { if (!externalAgent && !sendDisabled) void submit("steer"); } : undefined}
          onEditLastQueued={!inputDisabled && !editing && !attachmentCount && queuedMessages.length ? () => lastQueuedRef.current?.click() : undefined}
          onCancelEdit={editing ? onCancelEdit : undefined}
          onFiles={(files) => void addFiles(files)}
          disabled={inputDisabled}
          placeholder={placeholder}
          skills={skills}
        />
        <div className="biny-prompt-toolbar">
          <div className="biny-composer-footer-start">
            <input
              hidden
              multiple
              onChange={(event) => {
                void addFiles([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
              ref={fileInputRef}
              type="file"
            />
            <div className="composer-menu-anchor">
              <ComposerActionButton
                className="biny-composer-add"
                disabled={externalAgent || editing || !project || busy || sessionWriterConflict}
                disabledReason={editing ? "编辑历史消息时保留原草稿附件" : !project ? "请先打开项目" : sessionWriterConflict ? "会话已在另一个应用中打开" : busy ? "正在处理附件，请稍候" : undefined}
                label="添加附件"
                onClick={() => { setMenu(null); fileInputRef.current?.click(); }}
                tooltip="添加附件"
              >
                <Icon name="add" size={15} />
              </ComposerActionButton>
            </div>
            <div className="composer-menu-anchor" ref={capabilityAnchorRef}>
              <ComposerActionButton
                active={menu === "capabilities" || Boolean(capabilityBadge)}
                aria-expanded={menu === "capabilities"}
                aria-haspopup="dialog"
                className="biny-capabilities-pill"
                data-composer-menu="capabilities"
                disabled={capabilitySwitchDisabled}
                disabledReason={capabilitySwitchDisabledReason}
                label={resourceState === "degraded" ? "工具与技能，部分能力不可用" : capabilityBadge ? `工具与技能（本条消息：${capabilityBadge}）` : "工具与技能"}
                onClick={() => setMenu(menu === "capabilities" ? null : "capabilities")}
                tooltip={menu === "capabilities" ? undefined : running ? "工具与技能选择用于后续回合" : resourceState === "degraded" ? "部分能力不可用，点击查看" : capabilityBadge ? `本条消息能力覆盖：${capabilityBadge}` : "工具与技能"}
              >
                <span className="capabilities-trigger-icon">
                  <Icon name="sliders" size={15} />
                  {resourceState === "degraded" ? <span className="capabilities-status-dot" /> : null}
                </span>
                {/* 偏离默认选择（含不使用、全部或手动指定）时显示清晰角标。 */}
                {capabilityBadge ? <span className="biny-capabilities-count">{capabilityBadge}</span> : null}
              </ComposerActionButton>
              <CapabilitiesMenu
                key={project?.id}
                resourceState={resourceState}
                resourceRevision={resourceRevision}
                skillWarnings={skillWarnings}
                anchorRef={capabilityAnchorRef}
                onChange={setCapabilitySelection}
                onOpenMcpSettings={onOpenMcpSettings}
                onRefreshCatalog={onRefreshCatalog}
                onWarning={onWarning}
                open={menu === "capabilities"}
                projectId={project?.id}
                selection={capabilitySelection}
                skills={skills}
                tools={toolCatalog}
                toolsSupported={toolsSupported}
              />
            </div>
            <div className="composer-menu-anchor" ref={modelAnchorRef}>
              <ComposerActionButton
                className="biny-model-pill"
                data-composer-menu="model"
                disabled={modelSwitchDisabled}
                disabledReason={modelSwitchDisabledReason}
                loading={modelSwitchPending}
                active={menu === "model"}
                aria-expanded={menu === "model"}
                aria-haspopup="menu"
                label={thinkingAvailable && currentThinking ? `${modelName} · ${thinkingLabel(currentThinking)}` : modelName}
                onClick={() => setMenu(menu === "model" ? null : "model")}
                tooltip={menu === "model" ? undefined : running ? "模型与推理强度用于后续回合" : "模型与推理强度"}
              >
                {selectedModel ? (
                  <span className="model-trigger-brand">
                    <ProviderBrandIcon
                      className="provider-logo"
                      fallback={<ProviderBrandGlyph type={selectedModelCatalog?.iconTone ?? selectedModel.providerType} />}
                      iconId={resolveProviderIconId(connections?.find((connection) => connection.providerAlias === selectedModel.provider)?.icon, selectedModelCatalog?.id) ?? modelFamilyIconId(selectedModel.model)}
                    />
                  </span>
                ) : null}
                <span>{modelName}</span>
                {thinkingAvailable && currentThinking ? <span className="model-trigger-thinking">{thinkingLabel(currentThinking)}</span> : null}
                <Icon name="chevron" size={11} />
              </ComposerActionButton>
              <ModelPickerMenu
                anchorRef={modelAnchorRef}
                currentAlias={currentAlias}
                currentThinking={currentThinking}
                models={models}
                onClose={() => setMenu(null)}
                onOpenModelSettings={onOpenModelSettings}
                onSelectModel={chooseModel}
                onSelectThinking={(thinking) => {
                  setMenu(null);
                  if (currentAlias) startModelSwitch(currentAlias, thinking);
                }}
                open={menu === "model" && !modelSwitchDisabled}
                thinkingLevels={thinkingLevels}
              />
            </div>
            {fastModeSupported ? (
              <ComposerActionButton
                aria-pressed={fastMode}
                className="biny-model-pill"
                data-fast-mode={fastMode ? "enabled" : "disabled"}
                disabled={running || compacting || modelSwitchPending}
                disabledReason={running ? "当前回合正在运行，结束后可切换快速档位。" : compacting ? "正在压缩上下文，请稍候。" : modelSwitchPending ? "正在切换模型，请稍候。" : undefined}
                active={fastMode}
                label="快速"
                onClick={() => onChangeFastMode(!fastMode)}
                tooltip={fastMode ? "使用优先服务档位" : "启用优先服务档位"}
              >
                快速
              </ComposerActionButton>
            ) : null}
          </div>
          <div className="biny-composer-footer-end">
            <div className="composer-menu-anchor">
              <ComposerActionButton
                aria-pressed={memoryState === "unknown" ? undefined : memoryState === "enabled"}
                className="biny-memory-toggle"
                data-memory-enabled={memoryState === "unknown" ? undefined : memoryState === "enabled" ? "true" : "false"}
                disabled={memoryToggleDisabled}
                disabledReason={memoryToggleDisabledReason}
                label={memoryState === "unknown"
                  ? "当前聊天记忆状态确认中"
                  : memoryState === "enabled" ? "关闭当前聊天记忆" : "开启当前聊天记忆"}
                loading={memoryToggleBusy}
                onClick={() => { void onToggleMemory(); }}
                tooltip={memoryState === "unknown"
                  ? undefined
                  : memoryState === "enabled" ? "关闭聊天记忆" : "开启聊天记忆"}
              >
                <Icon name={memoryState === "unknown" || memoryState === "enabled" ? "memory" : "memory-off"} size={20} />
              </ComposerActionButton>
            </div>
            {usage ? (
              <>
                <span
                  aria-describedby={contextUsageTooltip.describedBy}
                  aria-label={usage.contextWindowIsFallback ? `模型容量未知，最近请求输入 ${usage.used} tokens` : `上下文已使用 ${usage.percent}%`}
                  className="context-usage"
                  ref={contextUsageTooltip.ref}
                  role="status"
                  tabIndex={0}
                >
                  {!usage.contextWindowIsFallback && <svg className="context-usage-ring" viewBox="0 0 20 20" aria-hidden="true">
                    <circle className="context-usage-ring-track" cx="10" cy="10" r="7.5" />
                    <circle className="context-usage-ring-fill" cx="10" cy="10" r="7.5" pathLength="100" strokeDasharray={`${usage.fillPercent} 100`} />
                  </svg>}
                  <span>{usage.contextWindowIsFallback ? `${usage.estimated ? "≈ " : ""}${usage.compactUsed} tokens` : `${usage.percent}%`}</span>
                </span>
                {contextUsageTooltip.renderTooltip(
                  <span className="context-usage-tip">
                    <span className="context-usage-tip-heading">
                      <strong>{usage.contextWindowIsFallback ? "上下文容量未知" : "上下文容量"}</strong>
                      <span title={usage.contextWindowIsFallback ? `最近请求输入 ${usage.used} tokens` : `最近请求输入 ${usage.used} / ${usage.max} tokens`}>{usage.estimated ? "≈ " : ""}{usage.compactUsed}{usage.contextWindowIsFallback ? " tokens" : <> / {usage.compactMax} <span>({usage.percent}%)</span></>}</span>
                    </span>
                    {(!usage.contextWindowIsFallback || usage.categories.length > 0) && <span className="context-usage-bar" aria-label={usage.contextWindowIsFallback ? "最近请求输入构成" : `已用 ${usage.used} / ${usage.max} tokens`}>
                      {usage.categories.length ? usage.categories.map((category) => (
                        <span key={category.id} className={`context-category-${category.id}`} style={{ width: `${category.width}%` }} />
                      )) : <span className="context-category-messages" style={{ width: `${usage.fillPercent}%` }} />}
                    </span>}
                    <span className="context-usage-categories">
                      {usage.categories.map((category) => (
                        <span key={category.id} className="context-usage-row">
                          <span><i className={`context-category-${category.id}`} aria-hidden="true" />{category.label}</span>
                          <strong>{category.percent}%</strong>
                        </span>
                      ))}
                    </span>
                    <span className="context-usage-note">
                      {usage.categories.length ? "最近请求输入；分类按发送内容估算" : "发送消息后更新上下文组成"}
                      {usage.contextWindowIsFallback ? " · 容量未知，无法计算占用比例" : ""}
                      {usage.contextWindowIsFallback && usage.categories.length > 0 ? "；分类占比以输入总量为分母" : ""}
                    </span>
                    <span className="context-usage-row context-usage-cache"><span>平均缓存命中率</span><strong>{usage.cacheHitRate}</strong></span>
                  </span>
                )}
              </>
            ) : null}
            <SendOrStopButton
              resume={resumeAction}
              resumePending={resumeAction && busy}
              editing={editing}
              disabled={sendDisabled}
              disabledReason={sendDisabledReason}
              hasDraft={hasDraft}
              onSend={() => void submit()}
              onStop={() => void requestStop()}
              running={running}
              stopPending={stopPending}
            />
          </div>
        </div>
      </form>
      {!editing && !externalAgent && backgroundProcesses && backgroundProcesses.length > 0 ? (
        <BackgroundTasksBar
          onError={onWarning}
          onOpenExternal={onOpenExternal}
          onReadOutput={onReadBackgroundProcessOutput}
          onStopProcess={onStopBackgroundProcess}
          processes={backgroundProcesses}
          sessionId={sessionId}
        />
      ) : null}
    </div>
  );
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
