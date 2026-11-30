import { useState, useEffect, useLayoutEffect, useCallback } from "react";
import type { VisibilityOverrides } from "../utils/controlsRegistry";

export interface ItemPrefs {
  /** Explicit show/hide choices; absent keys use the item's default. */
  overrides: VisibilityOverrides;
  setVisible: (key: string, visible: boolean) => void;
  reset: () => void;
}

/** Parses stored JSON into overrides, ignoring anything that isn't a plain key -> boolean map. */
export function parseOverrides(raw: string | null): VisibilityOverrides {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: VisibilityOverrides = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "boolean") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function read(ns: (key: string) => string, key: string): VisibilityOverrides {
  try {
    return parseOverrides(localStorage.getItem(ns(key)));
  } catch {
    return {};
  }
}

/**
 * Per-user show/hide choices for the Controls buttons and RF Levels sliders (#134). Only explicit
 * choices are stored, so an item added in a later release still gets its own default instead of
 * being hidden by an old saved list. Follows usePersistedCollapsed's callsign handling: the first
 * read can run before the callsign is known, so it is repeated once the callsign resolves.
 */
export function useItemPrefs(
  ns: (key: string) => string,
  key: string,
  callsign: string,
): ItemPrefs {
  const [overrides, setOverrides] = useState<VisibilityOverrides>(() => read(ns, key));

  useLayoutEffect(() => {
    if (!callsign) return;
    setOverrides(read(ns, key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callsign]);

  useEffect(() => {
    if (!callsign) return;
    try {
      if (Object.keys(overrides).length === 0) localStorage.removeItem(ns(key));
      else localStorage.setItem(ns(key), JSON.stringify(overrides));
    } catch {
      // Storage unavailable (private window, blocked site data): the choices just won't persist.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overrides, callsign]);

  const setVisible = useCallback((k: string, visible: boolean) => {
    setOverrides((prev) => ({ ...prev, [k]: visible }));
  }, []);
  const reset = useCallback(() => setOverrides({}), []);

  return { overrides, setVisible, reset };
}
