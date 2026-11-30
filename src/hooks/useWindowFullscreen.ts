import { useCallback, useEffect, useState } from "react";

// Native window full screen for the desktop (Electron) app, issue #135. State
// lives in the main process (the same flag F11 toggles) and is pushed here, so
// the header menu label stays right however full screen was entered or left.
// In a plain browser `available` is false and the menu shows no row: browsers
// have their own F11, and the Fullscreen API can't see it.
export function useWindowFullscreen(): { available: boolean; isFullscreen: boolean; toggle: () => void } {
  const available = !!window.electron?.toggleFullscreen;
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const api = window.electron;
    if (!api?.toggleFullscreen) return;
    let cancelled = false;
    api.isFullscreen?.().then(
      (value) => { if (!cancelled) setIsFullscreen(!!value); },
      () => {},
    );
    const unsubscribe = api.onFullscreenChange?.((value) => setIsFullscreen(value));
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const toggle = useCallback(() => {
    window.electron?.toggleFullscreen?.();
  }, []);

  return { available, isFullscreen, toggle };
}
