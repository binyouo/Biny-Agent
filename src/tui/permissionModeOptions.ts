import type { PermissionMode } from "../permission/PermissionManager.js";

export interface PermissionModeOption {
  mode: Extract<PermissionMode, "ask" | "auto" | "full-access">;
  label: string;
  description: string;
}

export const permissionModeOptions: PermissionModeOption[] = [
  {
    mode: "ask",
    label: "Ask for approval",
    description: "Ask before file edits, shell commands, and other write actions."
  },
  {
    mode: "auto",
    label: "Approve for me",
    description: "Only ask for actions detected as potentially unsafe."
  },
  {
    mode: "full-access",
    label: "Full Access",
    description: "Run tools without approval, including critical operations; denied paths still apply."
  }
];
