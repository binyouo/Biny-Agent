import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { useEffect, useState } from "react";
import type { SidebarLayoutSnapshot } from "../../../sidebarLayout.js";
import type { DesktopThemePreference } from "../../../protocol.js";

interface DesktopShellProps {
  children: React.ReactNode;
  overlays?: React.ReactNode;
  rightPanel?: React.ReactNode;
  rightSidebar?: {
    open: boolean;
    focused?: boolean;
    resizing: boolean;
    width: number;
  };
  sideNav: React.ReactNode;
  sidebarLayout: SidebarLayoutSnapshot;
  starting?: boolean;
  theme: DesktopThemePreference;
}

function SidebarPinSpacer({ active }: { active: boolean }): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      className="biny-sidebar-pin-spacer"
      data-active={active ? "true" : undefined}
    />
  );
}

export function DesktopShell({ children, overlays, rightPanel, rightSidebar, sideNav, sidebarLayout, starting = false, theme }: DesktopShellProps): React.JSX.Element {
  const [revealed, setRevealed] = useState(!starting);
  useEffect(() => {
    if (revealed) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const skipMotion = (): void => {
      if (!starting && motion.matches) setRevealed(true);
    };
    skipMotion();
    motion.addEventListener("change", skipMotion);
    return () => motion.removeEventListener("change", skipMotion);
  }, [revealed, starting]);
  const rootStyle = {
    "--biny-sidebar-visual-width": `${sidebarLayout.visualWidth}px`,
    "--biny-sidebar-flow-width": `${sidebarLayout.flowWidth}px`,
    "--biny-sidebar-content-width": `${sidebarLayout.contentWidth}px`,
    "--biny-inspector-flow-width": `${rightSidebar?.open ? rightSidebar.width : 0}px`
  } as React.CSSProperties;
  return (
    <Theme mode={theme} theme={neutralTheme}>
      <div
        className="desktop-root biny-root"
        data-startup={revealed ? undefined : starting ? "loading" : "revealing"}
        data-sidebar-mode={sidebarLayout.mode}
        data-sidebar-resizing={sidebarLayout.resizing ? "true" : undefined}
        data-inspector-resizing={rightSidebar?.resizing ? "true" : undefined}
        data-inspector-focused={rightSidebar?.focused ? "true" : undefined}
        data-sidebar-transition={sidebarLayout.transition === "idle" ? undefined : sidebarLayout.transition}
        style={rootStyle}
        onAnimationEnd={(event) => {
          if (event.animationName !== "biny-startup-reveal" || !(event.target instanceof HTMLElement)) return;
          if (event.target.matches(".biny-chat-composer, .biny-content-shell")) setRevealed(true);
        }}
      >
        <div className="biny-app-shell" inert={starting}>
          <main className="biny-content-shell" aria-busy={starting} inert={rightSidebar?.focused} aria-hidden={rightSidebar?.focused}>{children}</main>
          <div className="biny-sidebar-block">
            <SidebarPinSpacer active={sidebarLayout.transition === "pinning"} />
            {sideNav}
          </div>
          {rightPanel}
        </div>
        {overlays}
      </div>
    </Theme>
  );
}
