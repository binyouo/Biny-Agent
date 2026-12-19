import type { LocalReferenceResult } from "../../../../session/localReferences.js";
import { useTooltip } from "@astryxdesign/core/Tooltip";
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ModelRuntimeInfo } from "../../../../llm/ModelManager.js";
import type { AgentCapabilitySelection, CapabilitySelectionValue, SessionToolSelection } from "../../../../agent/capabilitySelection.js";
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
import { skillSelectionCount, toolSelectionCount } from "./composer/capabilitySelectionView.js";
import { compareCapabilitySkills, menuToolNames } from "./composer/capabilityVisibility.js";
import { ModelPickerMenu } from "./composer/ModelPickerMenu.js";
import { ThinkingPickerMenu } from "./composer/ThinkingPickerMenu.js";
import { useHoverMenu } from "./composer/useHoverMenu.js";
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
import { ComposerDraftState, hasComposerDraftContent } from "./composer/composerDraft.js";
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
  /** 个人助手主对话里输入框左下角的「N 个在运行」。 */
  footerAccessory?: React.ReactNode;
  /** 用户改动了输入内容。 */
  onTyping?(): void;
  ref?: React.Ref<ComposerHandle>;
  project?: DesktopProject;
  draftProjectId?: string;
  sessionId?: string;
  drafts: Map<string, ComposerDraftState>;
  draftKey: string;
  isSubmissionCurrent?(): boolean;
  runtimeInfo?: ModelRuntimeInfo;
  models: ModelChoice[];
  connections?: readonly DesktopModelConnection[];
  fastMode?: boolean;
  onChangeFastMode(fastMode: boolean): void;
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
  /** 运行时资源就绪状态；降级时在工具与技能入口保留可检查的提示。 */
  resourceState?: "loading" | "ready" | "degraded";
  resourceRevision?: number;
  sessionWriterConflict: boolean;
  modelSetupRequired: boolean;
  focusToken: number;
  prefillInput?: string;
  capabilityDefaults: DesktopCapabilityDefaults;
  /** 会话保存的工具选择；未设置时按默认值。 */
  toolSelection?: SessionToolSelection;
  onChangeToolSelection(next: SessionToolSelection): void;
  skills: DesktopSkillCatalogEntry[];
  toolCatalog: DesktopToolCatalogEntry[];
  onPrepare?(): Promise<void>;
  onSend(input: string, attachments: DesktopAttachment[], delivery?: "steer" | "queue", idempotencyKey?: string, capabilitySelection?: AgentCapabilitySelection, fastMode?: boolean, expectedRunId?: string, submittedDraft?: ComposerDraftState): Promise<void>;
  onMutateQueuedMessage(action: "update" | "remove" | "move" | "steer" | "send-all", mutation?: { messageId?: string; input?: string; targetMessageId?: string; placeAfter?: boolean }): Promise<void>;
  editingMessage?: { nonce: number; value: string };
  onSubmitEdit(input: string): Promise<void>;
  onCancelEdit(): void;
  onSlashCommand(command: string): Promise<void>;
  onStop(): Promise<void>;
  onToggleMemory(): Promise<void>;
  onSwitchModel(alias: string, thinking: ThinkingSelection): Promise<void>;
  onSaveAttachment(file: File): Promise<DesktopAttachment>;
  onOpenMcpSettings?(): void;
  onOpenModelSettings?(): void;
  onRefreshCatalog?(): void;
  onInspectReference?(reference: Pick<LocalReferenceResult, "projectId" | "uri">): void;
  onWarning(message: string): void;
  onSubmitError(message: string): void;
}

type ComposerMenu = "model" | "thinking" | "capabilities" | null;
type PendingModelSelection = { alias: string; thinking: ThinkingSelection };

const MAX_COMPOSER_ATTACHMENTS = 8;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function defaultSelection(mode: DesktopCapabilityDefaults["tools"]): CapabilitySelectionValue {
  return mode === "none" ? [] : mode;
}

export const Composer = memo(function Composer({
  ref,
  footerAccessory,
  onTyping,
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
  sessionWriterConflict,
  modelSetupRequired,
  focusToken,
  prefillInput,
  capabilityDefaults,
  toolSelection,
  onChangeToolSelection,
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
    onTyping?.();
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
  const [skillSelection, setSkillSelection] = useState<CapabilitySelectionValue>(() => defaultSelection(capabilityDefaults.skills));
  const [menu, setMenu] = useState<ComposerMenu>(null);
  const [localBusy, setBusy] = useState(false);
  const [awaitingAdmission, setAwaitingAdmission] = useState(false);
  const busy = compacting || localBusy || snapshot.submitting || (!editing && snapshot.pendingAttachments.some((item) => item.status === "uploading"));
  const [stopPending, setStopPending] = useState(false);
  const [optimisticModel, setOptimisticModel] = useState<PendingModelSelection>();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastQueuedRef = useRef<HTMLButtonElement>(null);
  const cancelReferenceFocusRef = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => cancelReferenceFocusRef.current?.(), [editingMessage?.nonce]);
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
  const thinkingAnchorRef = useRef<HTMLDivElement>(null);
  const [thinkingFocusOnOpen, setThinkingFocusOnOpen] = useState(false);
  const [capabilityFocusOnOpen, setCapabilityFocusOnOpen] = useState(false);
  const modelSwitchPromiseRef = useRef<Promise<void> | undefined>(undefined);
  const modelSwitchRequestRef = useRef(0);
  const submitFlightRef = useRef(false);
  const addingFiles = useRef(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const defaultToolSelection = capabilityDefaults.tools;
  const defaultSkillSelection = capabilityDefaults.skills;

  const resolvedToolSelection = useMemo<SessionToolSelection>(
    () => toolSelection ?? { tools: defaultSelection(defaultToolSelection), mcpServers: [] },
    [defaultToolSelection, toolSelection]
  );
  const capabilitySelection: AgentCapabilitySelection = { tools: resolvedToolSelection.tools, skills: skillSelection };

  useEffect(() => {
    setSkillSelection(defaultSelection(defaultSkillSelection));
  }, [defaultSkillSelection]);

  useEffect(() => {
    if (focusToken) inputRef.current?.focus();
  }, [focusToken]);

  useEffect(() => {
    if (prefillInput === undefined) return;
    draftState.update({ history: [], draft: normalizeDraftReferences(prefillInput, []) });
    inputRef.current?.focus();
  }, [prefillInput, draftState]);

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
        window.requestAnimationFrame(() => inputRef.current?.focus());
      }
      return;
    }
    submitFlightRef.current = true;
    draftState.update({ submitting: true });
    try {
      const pendingModelSwitch = modelSwitchPromiseRef.current;
      if (pendingModelSwitch) {
        try {
          await pendingModelSwitch;
        } catch {
          return;
        }
      }
      if (!mounted.current || isSubmissionCurrent?.() === false) return;
      const [slashName] = value.split(/\s+/, 1);
      const slashCommand = DESKTOP_SLASH_COMMANDS.find((command) => command.name === slashName);
      if (sessionWriterConflict) return;
      try { if (slashName !== "/memories") await onPrepare?.(); }
      catch (error) { if (mounted.current) onSubmitError(errorMessage(error)); return; }
      if (!mounted.current || isSubmissionCurrent?.() === false) return;
      const preparedSnapshot = draftState.getSnapshot();
      if (suggestion === undefined && (preparedSnapshot.draft !== originalSnapshot.draft
        || preparedSnapshot.history !== originalSnapshot.history
        || preparedSnapshot.attachments !== originalSnapshot.attachments
        || preparedSnapshot.pendingAttachments !== originalSnapshot.pendingAttachments)) {
        onWarning("准备期间草稿已更新，内容已保留，请重新发送。");
        return;
      }
      if (!resume && slashCommand && (value === slashCommand.name || slashCommand.acceptsArgs)) {
        await runSlash(value, suggestion === undefined);
        return;
      }
      setBusy(true);
      try {
        if (suggestion === undefined) {
          draftState.update({ draft: { value: "", tokens: [] }, history: [], attachments: [] });
        }
        if (resume) {
          if (!recovery?.canContinue) throw new Error(recovery?.message ?? "当前任务无法继续。");
          await onResume();
        } else {
          if (suggestion === undefined) setAwaitingAdmission(true);
          await onSend(value, sentAttachments, delivery ?? (running ? "queue" : undefined), globalThis.crypto.randomUUID(), capabilitySelection,
            fastMode, delivery === "steer" ? activeRunId : undefined, suggestion === undefined ? draftState : undefined);
          // 技能手选只作用于这一轮回复；工具选择随会话保存，不在发送后重置。
          if (mounted.current) setSkillSelection(defaultSelection(defaultSkillSelection));
        }
      } catch (submitError) {
        if (suggestion === undefined && !resume) {
          const rejected = { draft: originalDraft, attachments, history: originalSnapshot.history };
          draftState.update(current => hasComposerDraftContent(current)
            ? { rejected: [...current.rejected, rejected] }
            : rejected);
        }
        if (mounted.current) onSubmitError(errorMessage(submitError));
      } finally {
        setAwaitingAdmission(false);
        setBusy(false);
      }
    } finally {
      draftState.update({ submitting: false });
      submitFlightRef.current = false;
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
    const nextThinking = thinkingSelectionForModel(currentThinking ?? runtimeThinking, nextModel) ?? "off";
    startModelSwitch(alias, nextThinking);
  };
  const usage = useMemo(() => formatContextUsage(contextUsage), [contextUsage]);
  const contextUsageTooltip = useTooltip({
    alignment: "end",
    delay: 150,
    isEnabled: Boolean(usage),
    placement: "above"
  });
  const inputDisabled = sessionWriterConflict || compacting || (busy && (!awaitingAdmission || editing));
  const canRestoreRejected = !busy && !sessionWriterConflict && !hasComposerDraftContent(snapshot);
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
  const capabilityCount = useMemo(
    () => toolSelectionCount(resolvedToolSelection.tools, resolvedToolSelection.mcpServers, menuToolNames(toolCatalog, resolvedToolSelection.mcpServers))
      + skillSelectionCount(skillSelection, [...skills].sort(compareCapabilitySkills).map((skill) => skill.ref)),
    [resolvedToolSelection.mcpServers, resolvedToolSelection.tools, skillSelection, skills, toolCatalog]
  );
  const modelSwitchPending = Boolean(optimisticModel);
  const modelSwitchDisabled = !project || sessionWriterConflict || busy;
  const modelSwitchDisabledReason = !project
    ? "请先打开一个项目。"
    : sessionWriterConflict
      ? "会话已在另一个应用中打开。"
      : busy
        ? "当前附件或命令正在处理，请稍候。"
        : undefined;
  // 回复进行中不可修改，排队消息沿用当前选择。
  const capabilitySwitchDisabled = externalAgent || !project || busy || sessionWriterConflict || running;
  // 工具与技能和推理强度一样悬停展开；其它菜单开着时不抢占，离开后只关闭自己。
  const capabilityHover = useHoverMenu((next) => {
    if (next) setCapabilityFocusOnOpen(false);
    setMenu((current) => next
      ? current === null ? "capabilities" : current
      : current === "capabilities" ? null : current);
  }, toolsSupported && !capabilitySwitchDisabled);
  // 推理强度悬停展开；其它菜单开着时不抢占，离开后只关闭自己。
  const thinkingHover = useHoverMenu((next) => {
    if (next) setThinkingFocusOnOpen(false);
    setMenu((current) => next
      ? current === null ? "thinking" : current
      : current === "thinking" ? null : current);
  }, thinkingAvailable && !modelSwitchDisabled);
  useEffect(() => {
    if (modelSwitchDisabled && (menu === "model" || menu === "thinking")) setMenu(null);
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
      {draggingFiles ? <div className="attachment-drop-hint" role="status"><Icon name="paperclip" size={24} /><strong>松开以添加附件</strong><span>图片、PDF 和文件 · 最多 8 个，每个 50 MB</span></div> : null}
      {editing ? (
        <div className="composer-edit-banner" role="status">
          <Icon name="edit" size={14} />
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
            <Icon name="close" size={14} />
          </button>
        </div>
      ) : null}
      {!editing && snapshot.rejected.length > 0 ? (
        <div className="composer-failed-draft">
          <span role="status">{snapshot.rejected.length} 条未发送消息</span>
          <ComposerActionButton
            className="biny-model-pill"
            disabled={!canRestoreRejected}
            disabledReason={hasComposerDraftContent(snapshot) ? "请先发送或清空当前草稿" : undefined}
            label="取回未发送消息"
            onClick={() => {
              const current = draftState.getSnapshot();
              const [first, ...rest] = current.rejected;
              if (!first || hasComposerDraftContent(current)) return;
              draftState.update({ ...first, rejected: rest });
              inputRef.current?.focus();
            }}
          >取回草稿</ComposerActionButton>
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
          onEditLastQueued={!busy && !inputDisabled && !editing && !attachmentCount && queuedMessages.length ? () => lastQueuedRef.current?.click() : undefined}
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
                <Icon name="add" size={16} />
              </ComposerActionButton>
            </div>
            {toolsSupported ? (
              <div className="composer-menu-anchor" onPointerEnter={capabilityHover.onPointerEnter} onPointerLeave={capabilityHover.onPointerLeave} ref={capabilityAnchorRef}>
                <ComposerActionButton
                  active={menu === "capabilities"}
                  aria-expanded={menu === "capabilities"}
                  aria-haspopup="dialog"
                  className="biny-capabilities-pill"
                  data-composer-menu="capabilities"
                  data-selected={capabilityCount > 0 ? "true" : undefined}
                  disabled={capabilitySwitchDisabled}
                  label={resourceState === "degraded" ? "工具与技能，部分能力不可用" : "工具与技能"}
                  onClick={() => {
                    // 悬停已展开时点击不收起，只把焦点交给搜索框。
                    setCapabilityFocusOnOpen(true);
                    setMenu("capabilities");
                  }}
                >
                  <Icon name="sliders" size={16} />
                  {resourceState === "degraded" ? <span className="capabilities-status-dot" /> : null}
                  {capabilityCount > 0 ? <span className="biny-capabilities-count">{capabilityCount}</span> : null}
                </ComposerActionButton>
                <CapabilitiesMenu
                  key={project?.id}
                  anchorRef={capabilityAnchorRef}
                  focusOnOpen={capabilityFocusOnOpen}
                  hover={capabilityHover}
                  onChangeSkills={setSkillSelection}
                  onChangeTools={onChangeToolSelection}
                  onOpenMcpSettings={onOpenMcpSettings}
                  onRefreshCatalog={onRefreshCatalog}
                  open={menu === "capabilities" && !capabilitySwitchDisabled}
                  projectId={project?.id}
                  resourceRevision={resourceRevision}
                  skillSelection={skillSelection}
                  skills={skills}
                  toolSelection={resolvedToolSelection}
                  tools={toolCatalog}
                />
              </div>
            ) : null}
            {thinkingAvailable && currentThinking ? (
              <div className="composer-menu-anchor" onPointerEnter={thinkingHover.onPointerEnter} onPointerLeave={thinkingHover.onPointerLeave} ref={thinkingAnchorRef}>
                <ComposerActionButton
                  className="biny-model-pill biny-thinking-pill"
                  data-composer-menu="thinking"
                  disabled={modelSwitchDisabled}
                  disabledReason={modelSwitchDisabledReason}
                  loading={modelSwitchPending}
                  active={menu === "thinking"}
                  aria-expanded={menu === "thinking"}
                  aria-haspopup="menu"
                  label={`推理强度 ${thinkingLabel(currentThinking)}`}
                  onClick={() => {
                    // 悬停已展开时点击不收起，只把焦点交给档位列表。
                    setThinkingFocusOnOpen(true);
                    setMenu("thinking");
                  }}
                  tooltip={menu === "thinking" ? undefined : running ? "推理强度用于后续回合" : undefined}
                >
                  <Icon name="lightbulb" size={14} />
                  <span>{thinkingLabel(currentThinking)}</span>
                </ComposerActionButton>
                <ThinkingPickerMenu
                  anchorRef={thinkingAnchorRef}
                  current={currentThinking}
                  focusOnOpen={thinkingFocusOnOpen}
                  hover={thinkingHover}
                  levels={thinkingLevels}
                  onClose={() => setMenu((current) => current === "thinking" ? null : current)}
                  onSelect={(thinking) => {
                    setMenu(null);
                    if (currentAlias) startModelSwitch(currentAlias, thinking);
                  }}
                  open={menu === "thinking" && !modelSwitchDisabled}
                />
              </div>
            ) : null}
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
                label={modelName}
                onClick={() => setMenu(menu === "model" ? null : "model")}
                tooltip={menu === "model" ? undefined : running ? "模型选择用于后续回合" : "选择模型"}
              >
                {selectedModel ? (
                  <span className="model-trigger-brand">
                    <ProviderBrandIcon
                      className="provider-logo"
                      fallback={<ProviderBrandGlyph type={selectedModelCatalog?.iconTone ?? selectedModel.providerType} />}
                      iconId={resolveProviderIconId(connections?.find((connection) => connection.providerAlias === selectedModel.provider)?.icon, selectedModelCatalog?.id, selectedModel.provider) ?? modelFamilyIconId(selectedModel.model)}
                    />
                  </span>
                ) : null}
                <span>{modelName}</span>
                <Icon name="chevron" size={12} />
              </ComposerActionButton>
              <ModelPickerMenu
                anchorRef={modelAnchorRef}
                currentAlias={currentAlias}
                models={models}
                onClose={() => setMenu(null)}
                onOpenModelSettings={onOpenModelSettings}
                onSelectModel={chooseModel}
                open={menu === "model" && !modelSwitchDisabled}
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
            {footerAccessory}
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
