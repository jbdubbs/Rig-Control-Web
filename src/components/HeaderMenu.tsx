import React, { useEffect, useRef, useState } from "react";
import { LayoutGrid, LogOut, Maximize, Menu, Minimize, Moon, Plug, Settings, Sun, Unplug, ZoomIn } from "lucide-react";
import { cn } from "../utils";
import UiScaleControl, { type UiScaleControlProps } from "./UiScaleControl";

export interface HeaderMenuProps {
  variant: "collapsed" | "expanded";
  uiConnected: boolean;
  onToggleConnect: () => void;
  rigctldRunning: boolean;
  onOpenSettings: () => void;
  isEditMode: boolean;
  onToggleEditMode: () => void;
  isFullscreenActive?: boolean;
  // Phone-only (wake lock): the row is hidden when omitted.
  onToggleFullscreen?: () => void;
  // Desktop app only (issue #135): native window full screen, no wake lock.
  // The row is hidden when omitted.
  isWindowFullscreen?: boolean;
  onToggleWindowFullscreen?: () => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  uiScale: UiScaleControlProps;
  onLogout: () => void;
  callsign: string;
}

// Header hamburger menu shared by the Compact and Phone layouts. Phone (issue
// #61) has no room for a 6th icon at any realistic width (measured: the icon
// cluster's trailing margin stays ~21px from 360px up, while a 6th icon needs
// ~40px); Compact (issue #132) got too cluttered. So every action besides the
// collapse/expand chevron lives here instead of inline.
function HeaderMenu({
  variant,
  uiConnected,
  onToggleConnect,
  rigctldRunning,
  onOpenSettings,
  isEditMode,
  onToggleEditMode,
  isFullscreenActive,
  onToggleFullscreen,
  isWindowFullscreen,
  onToggleWindowFullscreen,
  theme,
  onToggleTheme,
  uiScale,
  onLogout,
  callsign,
}: HeaderMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current?.contains(e.target as Node)) return;
      setIsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  // Connect/Settings used to double as at-a-glance status icons (red/green)
  // in the header before they moved into this menu — the trigger button
  // itself picks up the same coloring so that status is still visible
  // without opening the menu.
  const statusOk = uiConnected && rigctldRunning;

  const triggerClass = variant === "collapsed"
    ? "p-1 rounded transition-all flex-shrink-0"
    : "p-1.5 sm:p-2 bg-app border border-line rounded-lg transition-all flex-shrink-0";
  const iconSize = variant === "collapsed" ? 14 : 18;

  const rowClass = (active: boolean, danger?: boolean) => cn(
    "w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-all",
    active
      ? "text-emerald-400 bg-emerald-500/10"
      : danger
        ? "text-muted hover:text-red-400 hover:bg-red-500/10"
        : "text-ink hover:bg-ink/5"
  );

  return (
    <div ref={containerRef} className="relative flex-shrink-0">
      <button
        onClick={() => setIsOpen((v) => !v)}
        className={cn(triggerClass, statusOk ? "text-emerald-500 hover:bg-emerald-500/10" : "text-red-500 hover:bg-red-500/10")}
        title="Menu"
      >
        <Menu size={iconSize} />
      </button>
      {isOpen && (
        <div className="absolute right-0 top-full mt-1 w-56 bg-panel border border-line rounded-lg shadow-2xl py-1 z-50">
          <button
            onClick={() => { setIsOpen(false); onToggleConnect(); }}
            className={rowClass(false)}
          >
            {uiConnected ? <Unplug size={16} className="text-red-500" /> : <Plug size={16} className="text-emerald-500" />}
            {uiConnected ? "Disconnect" : "Connect"}
          </button>
          <button
            onClick={() => { setIsOpen(false); onOpenSettings(); }}
            className={rowClass(false)}
          >
            <Settings size={16} className={rigctldRunning ? "text-emerald-500" : "text-red-500"} />
            Settings
          </button>
          <button
            onClick={() => { setIsOpen(false); onToggleEditMode(); }}
            className={rowClass(isEditMode)}
          >
            <LayoutGrid size={16} />
            {isEditMode ? "Exit Layout Editor" : "Edit Layout"}
          </button>
          {onToggleFullscreen && (
            <button
              onClick={() => { setIsOpen(false); onToggleFullscreen(); }}
              className={rowClass(!!isFullscreenActive)}
            >
              {isFullscreenActive ? <Minimize size={16} /> : <Maximize size={16} />}
              {isFullscreenActive ? "Exit Full Screen" : "Full Screen & Stay Awake"}
            </button>
          )}
          {onToggleWindowFullscreen && (
            <button
              onClick={() => { setIsOpen(false); onToggleWindowFullscreen(); }}
              className={rowClass(!!isWindowFullscreen)}
            >
              {isWindowFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
              {isWindowFullscreen ? "Exit Full Screen" : "Full Screen"}
            </button>
          )}
          <button
            onClick={() => { setIsOpen(false); onToggleTheme(); }}
            className={rowClass(false)}
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            {theme === "dark" ? "Light Theme" : "Dark Theme"}
          </button>
          <div className="flex flex-col gap-1.5 px-3 py-2 text-sm text-ink">
            <span className="flex items-center gap-2"><ZoomIn size={16} />UI Scale</span>
            <UiScaleControl {...uiScale} compact />
          </div>
          <button
            onClick={() => { setIsOpen(false); onLogout(); }}
            className={rowClass(false, true)}
          >
            <LogOut size={16} />
            {`Sign out (${callsign})`}
          </button>
        </div>
      )}
    </div>
  );
}

export default React.memo(HeaderMenu);
