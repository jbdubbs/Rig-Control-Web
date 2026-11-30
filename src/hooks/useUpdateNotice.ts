import { useState, useEffect, useLayoutEffect, useCallback } from "react";
import type { Socket } from "socket.io-client";
import { isNewerVersion } from "../utils/version";

/** Payload of the admin-only `admin:update-info` event (server/updateCheck.ts). */
export interface UpdateInfo {
  enabled: boolean;
  currentVersion: string;
  available: boolean;
  latestVersion: string | null;
  url: string | null;
  checkedAt: number | null;
  error: string | null;
  /** Present only on a throttled "Check now" reply: ms until another check is allowed. */
  throttledForMs?: number;
}

export const UPDATE_DISMISSED_KEY = "update-dismissed-version";

function readDismissed(ns: (key: string) => string): string | null {
  try {
    return localStorage.getItem(ns(UPDATE_DISMISSED_KEY));
  } catch {
    return null;
  }
}

/** The header notice shows only for a release newer than whatever the admin last dismissed. */
export function shouldShowUpdateNotice(info: UpdateInfo | null, dismissed: string | null): boolean {
  if (!info || !info.enabled || !info.available || !info.latestVersion || !info.url) return false;
  return dismissed === null || isNewerVersion(info.latestVersion, dismissed);
}

/**
 * Admin-only "update available" header notice (#139). The server pushes `admin:update-info` only to
 * admin sockets; this asks for the current state once authenticated. The dismissed version lives in
 * per-callsign localStorage (the header X only; the Admin tab always shows status). Like
 * usePersistedCollapsed, the first read can run before the callsign is known, so it is repeated
 * once the callsign resolves and nothing is written until then.
 */
export function useUpdateNotice(
  socket: Socket | null,
  ns: (key: string) => string,
  callsign: string,
  isAdmin: boolean,
  authenticated: boolean,
) {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => readDismissed(ns));

  useLayoutEffect(() => {
    if (!callsign) return;
    setDismissed(readDismissed(ns));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callsign]);

  useEffect(() => {
    if (!socket || !isAdmin || !authenticated) {
      setInfo(null);
      return;
    }
    const onInfo = (payload: UpdateInfo) => setInfo(payload);
    socket.on("admin:update-info", onInfo);
    socket.emit("admin:get-update-info");
    return () => { socket.off("admin:update-info", onInfo); };
  }, [socket, isAdmin, authenticated]);

  const dismiss = useCallback(() => {
    if (!callsign || !info?.latestVersion) return;
    try {
      localStorage.setItem(ns(UPDATE_DISMISSED_KEY), info.latestVersion);
    } catch { /* storage unavailable: the notice just comes back next load */ }
    setDismissed(info.latestVersion);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callsign, info?.latestVersion]);

  return {
    info,
    show: shouldShowUpdateNotice(info, dismissed),
    dismiss,
  };
}
