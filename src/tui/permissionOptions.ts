import type { PermissionChoice, TuiPermissionRequest } from "./types.js";
import { isFullYesConfirmation } from "../permission/confirmation.js";

export interface PermissionOption {
  label: string;
  description: string;
  choice: PermissionChoice;
  dangerous?: boolean;
}

export interface PermissionPromptInteractionState {
  request?: TuiPermissionRequest;
  selectedIndex: number;
  confirmation: string;
  confirmationAttempted: boolean;
  denialReason: string;
  denialReasonAttempted: boolean;
}

export const DEFAULT_PERMISSION_SELECTION = 2;

export const permissionOptions: PermissionOption[] = [
  { label: "拒绝", description: "不执行本次操作", choice: "deny", dangerous: true },
  { label: "拒绝并说明理由", description: "拒绝本次操作，并把原因交给 Agent", choice: "deny_with_reason", dangerous: true },
  { label: "允许一次", description: "只允许本次操作", choice: "allow_once" },
  { label: "本会话允许", description: "记住本会话相同命令、路径或工具的授权", choice: "allow_always" }
];

export function movePermissionSelection(currentIndex: number, direction: -1 | 1, canRemember = true): number {
  const count = canRemember ? permissionOptions.length : permissionOptions.length - 1;
  return (currentIndex + direction + count) % count;
}

export function permissionChoiceAt(index: number): PermissionChoice {
  return permissionOptions[normalizePermissionSelection(index)]?.choice ?? "allow_once";
}

export function confirmedPermissionChoice(
  index: number,
  requireFullYes: boolean,
  confirmation: string,
  denialReason = ""
): PermissionChoice | undefined {
  const choice = permissionChoiceAt(index);
  if (choice === "deny") return choice;
  if (choice === "deny_with_reason") return denialReason.trim() ? choice : undefined;
  if (!requireFullYes || isFullYesConfirmation(confirmation)) return choice;
  return undefined;
}

export function appendPermissionConfirmation(current: string, input: string): string {
  const printable = input.replace(/[\u0000-\u001F\u007F]/gu, "");
  return `${current}${printable}`.slice(0, 16);
}

export function appendPermissionReason(current: string, input: string): string {
  const printable = input.replace(/[\u0000-\u001F\u007F]/gu, "");
  return `${current}${printable}`.slice(0, 240);
}

export function createPermissionPromptInteractionState(
  request?: TuiPermissionRequest
): PermissionPromptInteractionState {
  return {
    request,
    selectedIndex: DEFAULT_PERMISSION_SELECTION,
    confirmation: "",
    confirmationAttempted: false,
    denialReason: "",
    denialReasonAttempted: false
  };
}

export function permissionPromptStateForRequest(
  state: PermissionPromptInteractionState,
  request?: TuiPermissionRequest
): PermissionPromptInteractionState {
  return state.request === request ? state : createPermissionPromptInteractionState(request);
}

export function normalizePermissionSelection(index: number): number {
  if (!Number.isInteger(index)) return 0;
  return (index + permissionOptions.length) % permissionOptions.length;
}
