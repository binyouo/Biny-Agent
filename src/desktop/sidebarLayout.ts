import { DEFAULT_SIDEBAR_WIDTH, SIDEBAR_RAIL_WIDTH } from "./sidebarSizing.js";

export type SidebarBaseMode = "expanded" | "rail" | "collapsed";
export type SidebarMode = SidebarBaseMode | "peek";
export type SidebarPeekPhase = "idle" | "peeking" | "peekClosing" | "peekExited" | "pinning";
export type SidebarTransition = "idle" | "peek-closing" | "peek-exited" | "pinning";

export interface SidebarLayoutSnapshot {
  mode: SidebarMode;
  visualWidth: number;
  flowWidth: number;
  contentWidth: number;
  transition: SidebarTransition;
  resizing: boolean;
}

export interface SidebarLayoutState {
  baseMode: SidebarBaseMode;
  peekPhase: SidebarPeekPhase;
  expandedWidth?: number;
  resizing?: boolean;
}

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayoutState = {
  baseMode: "expanded",
  peekPhase: "idle"
};

export function resolveSidebarLayout(input: SidebarLayoutState): SidebarLayoutSnapshot {
  const mode: SidebarMode = input.baseMode === "collapsed"
    && input.peekPhase !== "idle"
    && input.peekPhase !== "peekExited"
    ? "peek"
    : input.baseMode;
  const expandedWidth = input.expandedWidth ?? DEFAULT_SIDEBAR_WIDTH;
  const visualWidth = mode === "collapsed" ? 0 : mode === "rail" ? SIDEBAR_RAIL_WIDTH : expandedWidth;
  const isPeek = mode === "peek";
  const flowWidth = isPeek
    ? input.peekPhase === "pinning" ? expandedWidth : 0
    : visualWidth;
  const contentWidth = mode === "rail" ? SIDEBAR_RAIL_WIDTH : expandedWidth;
  const transition: SidebarTransition = input.peekPhase === "pinning"
    ? "pinning"
    : input.peekPhase === "peekClosing"
      ? "peek-closing"
      : input.peekPhase === "peekExited"
        ? "peek-exited"
      : "idle";
  return { mode, visualWidth, flowWidth, contentWidth, transition, resizing: input.resizing === true };
}
