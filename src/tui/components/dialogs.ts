/**
 * 弹层组件。
 *
 * 选择器、权限确认和长文本查看都以叠层形式出现在输入框之上：
 * 顶部一条分隔线加标题，中间是内容，底部是键位提示。键盘输入由终端框架的
 * 焦点机制直接投递给组件的 `handleInput`。
 */
import { permissionPresentation } from "../../permission/presentation.js";
import {
  Container,
  Input,
  matchesKey,
  SelectList,
  Text,
  truncateToWidth,
  wrapTextWithAnsi,
  type Component,
  type SelectItem
} from "@earendil-works/pi-tui";
import { selectListTheme, theme } from "../theme/index.js";
import {
  appendPermissionReason,
  appendPermissionConfirmation,
  confirmedPermissionChoice,
  DEFAULT_PERMISSION_SELECTION,
  movePermissionSelection,
  permissionChoiceAt,
  permissionOptions
} from "../permissionOptions.js";
import type { PermissionChoice, TuiPermissionRequest } from "../types.js";

/** 弹层外框：上下分隔线 + 标题 + 提示。 */
class DialogFrame implements Component {
  constructor(
    private readonly title: string,
    private readonly hint: string,
    private readonly position: "top" | "bottom"
  ) {}

  invalidate(): void {
    // 无缓存。
  }

  render(width: number): string[] {
    const rule = theme.fg("border", "─".repeat(Math.max(1, width)));
    if (this.position === "bottom") {
      return this.hint ? [` ${theme.fg("dim", truncateToWidth(this.hint, width - 1, "…"))}`, rule] : [rule];
    }
    const lines = [rule, ` ${theme.fg("accent", theme.bold(truncateToWidth(this.title, width - 1, "…")))}`];
    return lines;
  }
}

/** 通用列表选择弹层。 */
export class SelectDialog extends Container {
  private list: SelectList;
  private readonly search?: Input;
  private readonly listContainer = new Container();

  get focused(): boolean { return this.search?.focused ?? false; }
  set focused(value: boolean) { if (this.search) this.search.focused = value; }

  constructor(private readonly options: {
    title: string;
    hint?: string;
    items: SelectItem[];
    selectedIndex?: number;
    maxVisible?: number;
    searchable?: boolean;
    onSelect: (item: SelectItem) => void;
    onCancel: () => void;
  }) {
    super();
    this.list = this.createList(options.items);
    this.list.setSelectedIndex(options.selectedIndex ?? 0);
    this.addChild(new DialogFrame(options.title, "", "top"));
    if (options.searchable ?? options.items.length > 7) {
      this.search = new Input();
      this.addChild(new Text(theme.fg("muted", "Type to filter by name or description"), 1, 0));
      this.addChild(this.search);
    }
    this.addChild(new Text("", 0, 0));
    this.listContainer.addChild(this.list);
    this.addChild(this.listContainer);
    this.addChild(new DialogFrame("", options.hint ?? "↑↓ navigate · enter select · esc/ctrl+c cancel", "bottom"));
  }

  handleInput(data: string): void {
    if (!this.search || (["up", "down", "pageUp", "pageDown", "enter", "escape", "ctrl+c"] as const).some((key) => matchesKey(data, key))) {
      this.list.handleInput(data);
      return;
    }
    const previous = this.search.getValue();
    this.search.handleInput(data);
    if (this.search.getValue() === previous) return;
    const terms = this.search.getValue().toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
    const items = this.options.items.filter((item) => {
      const text = `${item.value} ${item.label} ${item.description ?? ""}`.toLocaleLowerCase();
      return terms.every((term) => text.includes(term));
    });
    this.list = this.createList(items);
    this.listContainer.clear();
    this.listContainer.addChild(items.length ? this.list : new Text(theme.fg("muted", "No matches · change the search or press Esc"), 1, 0));
  }

  private createList(items: SelectItem[]): SelectList {
    const list = new SelectList(items, this.options.maxVisible ?? 10, selectListTheme());
    list.onSelect = this.options.onSelect;
    list.onCancel = this.options.onCancel;
    return list;
  }
}

/** 权限确认：选项列表 + 强确认输入行。 */
export class PermissionDialog extends Container {
  private selectedIndex = DEFAULT_PERMISSION_SELECTION;
  private confirmation = "";
  private confirmationAttempted = false;
  private denialReason = "";
  private denialReasonAttempted = false;
  private detailsExpanded = false;
  private readonly body: Text;
  private renderWidth = 80;

  constructor(
    private request: TuiPermissionRequest,
    private readonly onAnswer: (choice: PermissionChoice, denialReason?: string) => void,
    private readonly onToggleDetails: () => void,
    private readonly maxBodyLines: number | (() => number) = Number.POSITIVE_INFINITY
  ) {
    super();
    this.body = new Text("", 1, 0);
    this.addChild(new DialogFrame("需要你的确认", "", "top"));
    this.addChild(this.body);
    this.addChild(new DialogFrame(
      "",
      "↑↓ 选择 · Enter 确认 · Ctrl+O 详情 · Esc 拒绝",
      "bottom"
    ));
    this.refresh();
  }

  override render(width: number): string[] {
    this.renderWidth = width;
    this.refresh();
    return super.render(width);
  }

  setRequest(request: TuiPermissionRequest): void {
    this.request = request;
    this.selectedIndex = DEFAULT_PERMISSION_SELECTION;
    this.confirmation = "";
    this.confirmationAttempted = false;
    this.denialReason = "";
    this.denialReasonAttempted = false;
    this.refresh();
  }

  setDetailsExpanded(expanded: boolean): void {
    this.detailsExpanded = expanded;
    this.refresh();
  }

  handleInput(data: string): void {
    if (matchesKey(data, "up")) {
      this.selectedIndex = movePermissionSelection(this.selectedIndex, -1, this.request.canRemember !== false);
      this.refresh();
      return;
    }
    if (matchesKey(data, "down")) {
      this.selectedIndex = movePermissionSelection(this.selectedIndex, 1, this.request.canRemember !== false);
      this.refresh();
      return;
    }
    if (matchesKey(data, "ctrl+o")) {
      this.onToggleDetails();
      return;
    }
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.onAnswer("deny");
      return;
    }
    if (matchesKey(data, "enter")) {
      const choice = confirmedPermissionChoice(this.selectedIndex, this.request.requireFullYes, this.confirmation, this.denialReason);
      if (choice) {
        this.onAnswer(choice, choice === "deny_with_reason" ? this.denialReason.trim() : undefined);
        return;
      }
      if (permissionChoiceAt(this.selectedIndex) === "deny_with_reason") this.denialReasonAttempted = true;
      else this.confirmationAttempted = true;
      this.refresh();
      return;
    }
    const choice = permissionChoiceAt(this.selectedIndex);
    if (matchesKey(data, "backspace")) {
      if (choice === "deny_with_reason") this.denialReason = [...this.denialReason].slice(0, -1).join("");
      else this.confirmation = [...this.confirmation].slice(0, -1).join("");
      this.refresh();
      return;
    }
    if (matchesKey(data, "ctrl+u")) {
      if (choice === "deny_with_reason") this.denialReason = "";
      else this.confirmation = "";
      this.refresh();
      return;
    }
    if (matchesKey(data, "ctrl+w")) {
      if (choice === "deny_with_reason") this.denialReason = this.denialReason.replace(/\s*\S+\s*$/u, "");
      else this.confirmation = "";
      this.refresh();
      return;
    }
    // 非文本输入焦点下支持数字键 1-4 快速切换选项，与列表编号一致。
    const typingText = choice === "deny_with_reason" || (this.request.requireFullYes && (choice === "allow_once" || choice === "allow_always"));
    if (!typingText && /^[1-4]$/u.test(data)) {
      const targetIndex = Number(data) - 1;
      const optionCount = this.request.canRemember === false ? permissionOptions.length - 1 : permissionOptions.length;
      if (targetIndex < optionCount) {
        this.selectedIndex = targetIndex;
        this.refresh();
        return;
      }
    }
    // 拒绝理由与强确认接受多字符中文输入法上屏及粘贴文本，过滤掉控制序列。
    if (choice === "deny_with_reason" && isPrintableText(data)) {
      this.denialReason = appendPermissionReason(this.denialReason, data);
      this.refresh();
      return;
    }
    if (this.request.requireFullYes && (choice === "allow_once" || choice === "allow_always") && isPrintableText(data)) {
      this.confirmation = appendPermissionConfirmation(this.confirmation, data);
      this.refresh();
    }
  }

  private refresh(): void {
    const details: string[] = [];
    const view = permissionPresentation(this.request);
    if (this.request.command) details.push(theme.fg("accent", escapePermissionText(this.request.command)));
    if (this.request.targetPath && !this.request.secondaryTargetPath) details.push(theme.fg("accent", escapePermissionText(this.request.targetPath)));
    if (view.details) details.push(...escapePermissionText(view.details).split(/\r?\n/u));
    if (view.reason) details.push(escapePermissionText(view.reason));
    if (this.request.diff) {
      const diffLines = escapePermissionText(this.request.diff).split(/\r?\n/u);
      const visibleDiff = this.detailsExpanded ? diffLines : diffLines.slice(0, 6);
      details.push(...visibleDiff.map((line) => theme.fg(
        line.startsWith("+") ? "toolDiffAdded" : line.startsWith("-") ? "toolDiffRemoved" : "dim", line
      )));
      if (visibleDiff.length < diffLines.length) details.push("… diff 已收起，按 Ctrl+O 展开");
    } else if (!this.detailsExpanded && this.request.preview) {
      details.push("… 内容预览已收起，按 Ctrl+O 展开");
    }
    if (this.detailsExpanded && this.request.preview && this.request.preview !== this.request.diff) details.push(...escapePermissionText(this.request.preview).split(/\r?\n/u));

    const actionLines: string[] = [];
    const selectedChoice = permissionChoiceAt(this.selectedIndex);
    if (this.request.riskLevel === "critical") {
      actionLines.push(theme.fg("error", this.request.canRemember === false ? "此操作按设置需要逐次确认。" : "此操作涉及关键或敏感内容，请核对后确认。"));
    }
    actionLines.push("");
    permissionOptions.forEach((option, index) => {
      if (option.choice === "allow_always" && this.request.canRemember === false) return;
      const selected = index === this.selectedIndex;
      const prefix = selected ? "→ " : "  ";
      const label = `${prefix}${String(index + 1)}. ${option.label}`;
      const description = option.choice === "allow_always"
        ? (this.request.secondaryTargetPath
          ? "仅记住本会话此精确文件移动"
          : this.request.command
            ? "仅记住本会话此精确命令"
            : this.request.targetPath
              ? (this.request.actionType === "delete" ? "仅记住本会话删除此文件" : "仅记住本会话修改此文件（不含删除）")
              : "记住本会话此工具的全部调用（任意参数）")
        : option.description;
      actionLines.push(
        (selected ? theme.fg("accent", label) : label)
        + theme.fg("muted", `  ${description}`)
      );
    });
    if (selectedChoice === "deny_with_reason") {
      actionLines.push("");
      actionLines.push(theme.fg("warning", "输入拒绝理由，再按 Enter 提交。"));
      actionLines.push(`${theme.fg("muted", "> ")}${escapePermissionText(this.denialReason)}${theme.fg("warning", "█")}`);
      if (this.denialReasonAttempted && !this.denialReason.trim()) {
        actionLines.push(theme.fg("error", "请填写拒绝理由。"));
      }
    } else if (this.request.requireFullYes && (selectedChoice === "allow_once" || selectedChoice === "allow_always")) {
      actionLines.push("");
      actionLines.push(theme.fg("warning", "输入 yes，再按 Enter 批准。"));
      actionLines.push(`${theme.fg("muted", "> ")}${escapePermissionText(this.confirmation)}${theme.fg("warning", "█")}`);
      if (this.confirmationAttempted) {
        actionLines.push(theme.fg("error", "请输入完整的 yes。"));
      }
    }

    const contentWidth = Math.max(1, this.renderWidth - 2);
    const maxBodyLines = typeof this.maxBodyLines === "function" ? this.maxBodyLines() : this.maxBodyLines;
    const detailBudget = Math.max(0, maxBodyLines
      - wrapTextWithAnsi(view.title, contentWidth).length
      - wrapTextWithAnsi(actionLines.join("\n"), contentWidth).length);
    const detailRows = details.flatMap((line) => wrapTextWithAnsi(line, contentWidth));
    const visibleDetails = truncatePermissionDetails(detailRows, detailBudget, contentWidth, this.detailsExpanded);
    this.body.setText([
      theme.fg("warning", theme.bold(view.title)),
      ...visibleDetails.map((line) => theme.fg("muted", line)),
      ...actionLines
    ].join("\n"));
  }
}

/** 保留权限动作区，避免长预览把 Enter/yes 提示裁掉。 */
function truncatePermissionDetails(details: string[], maxLines: number, width: number, expanded = false): string[] {
  if (details.length <= maxLines) return details;
  if (maxLines <= 0) return [];
  const hint = expanded ? "… 部分详情超出视口已截断，按 Ctrl+O 收起" : "… 部分详情已收起，按 Ctrl+O 展开";
  const marker = theme.fg("dim", truncateToWidth(hint, width, "…"));
  if (maxLines === 1) return [marker];
  return [...details.slice(0, maxLines - 1), marker];
}

/** 可打印输入文本：支持单字符、中文输入法整词上屏与粘贴，过滤 C0/DEL 与 ESC 转义序列。 */
function isPrintableText(data: string): boolean {
  if (!data || data.includes("\u001b")) return false;
  for (const char of data) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Show control characters in approval text rather than silently hiding them.
 * LF/TAB retain layout; every CR reaching this boundary is visible, even in CRLF.
 * This is display notation, not reversible encoding: literal backslash-u text
 * can look identical. Never rewrite the request or filter already styled text.
 */
function escapePermissionText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
