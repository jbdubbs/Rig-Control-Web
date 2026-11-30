import type { ServerContext, UpdateInfo } from "./context.ts";
import { getAppVersion } from "./context.ts";

// Issue #139: admin-only check for a newer GitHub release.

const RELEASES_API = "https://api.github.com/repos/jbdubbs/Rig-Control-Web/releases/latest";
const RELEASE_URL_PREFIX = "https://github.com/jbdubbs/Rig-Control-Web/";
const INITIAL_DELAY_MS = 30_000;
const CHECK_INTERVAL_MS = 24 * 3_600_000;
/** Minimum gap between admin-triggered "Check now" requests (RCW_UPDATE_CHECK_MIN_GAP_MS lets e2e shrink it). */
export function manualCheckMinGapMs(): number {
  const override = Number(process.env.RCW_UPDATE_CHECK_MIN_GAP_MS);
  return process.env.RCW_UPDATE_CHECK_MIN_GAP_MS !== undefined && Number.isFinite(override) && override >= 0
    ? override
    : 60_000;
}

export interface ParsedVersion {
  core: [number, number, number];
  prerelease: string | null;
}

/** "v1.5.2" / "1.5.3-test-129" -> parsed; anything else (date-style legacy tags, "unknown") -> null. */
export function parseVersion(raw: unknown): ParsedVersion | null {
  if (typeof raw !== "string") return null;
  // No leading zeros (per semver): that is what keeps legacy date tags like "06.15.2026-BetaFinal" out.
  const m = raw.trim().replace(/^v/i, "").match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(.+))?$/);
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], prerelease: m[4] ?? null };
}

/** True when `remote` is a strictly newer release than `local`. Unparseable input is never newer. */
export function isNewerVersion(remote: string, local: string): boolean {
  const r = parseVersion(remote);
  const l = parseVersion(local);
  if (!r || !l) return false;
  for (let i = 0; i < 3; i++) {
    if (r.core[i] !== l.core[i]) return r.core[i] > l.core[i];
  }
  // Same core: a prerelease build (1.5.3-test) precedes its release (1.5.3).
  return l.prerelease !== null && r.prerelease === null;
}

/** Validates the GitHub `releases/latest` payload. The URL is rendered as a link, so it must stay on this repo. */
export function parseLatestRelease(json: unknown): UpdateInfo | null {
  if (!json || typeof json !== "object") return null;
  const { tag_name, html_url } = json as { tag_name?: unknown; html_url?: unknown };
  const parsed = parseVersion(tag_name);
  if (!parsed || typeof html_url !== "string" || !html_url.startsWith(RELEASE_URL_PREFIX)) return null;
  return { latestVersion: (tag_name as string).trim().replace(/^v/i, ""), url: html_url };
}

/** Ms until a manual check may run again; 0 when one may run now. */
export function manualCheckWaitMs(ctx: ServerContext, now = Date.now()): number {
  if (!ctx.updateLastChecked) return 0;
  return Math.max(0, ctx.updateLastChecked + manualCheckMinGapMs() - now);
}

export interface UpdateInfoPayload {
  enabled: boolean;
  currentVersion: string;
  available: boolean;
  latestVersion: string | null;
  url: string | null;
  checkedAt: number | null;
  error: string | null;
  /** Set only on a "Check now" reply that was throttled: ms until the next check is allowed. */
  throttledForMs?: number;
}

export function buildUpdateInfoPayload(ctx: ServerContext): UpdateInfoPayload {
  const info = ctx.updateChecksEnabled ? ctx.updateInfo : null;
  return {
    enabled: ctx.updateChecksEnabled,
    currentVersion: getAppVersion(ctx.baseDir),
    available: info !== null,
    latestVersion: info?.latestVersion ?? null,
    url: info?.url ?? null,
    checkedAt: ctx.updateLastChecked || null,
    error: ctx.updateCheckError,
  };
}

/** Admin-only broadcast. There is no admin room, and settings-data goes to everyone, so iterate. */
export function emitUpdateInfoToAdmins(ctx: ServerContext): void {
  const payload = buildUpdateInfoPayload(ctx);
  ctx.authenticatedSockets.forEach((info, socketId) => {
    if (info.role === "admin") ctx.io.to(socketId).emit("admin:update-info", payload);
  });
}

/** One check. Never throws; a failure keeps the previous result and records the error. */
export async function checkForUpdate(ctx: ServerContext): Promise<void> {
  if (!ctx.updateChecksEnabled) return;
  try {
    const res = await fetch(process.env.RCW_UPDATE_CHECK_URL ?? RELEASES_API, {
      signal: AbortSignal.timeout(15_000),
      headers: { "User-Agent": "RigControlWeb", Accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`);
    const latest = parseLatestRelease(await res.json());
    if (!latest) throw new Error("Unrecognized release response");
    // The toggle may have been switched off while the request was in flight.
    if (!ctx.updateChecksEnabled) return;
    ctx.updateInfo = isNewerVersion(latest.latestVersion, getAppVersion(ctx.baseDir)) ? latest : null;
    ctx.updateCheckError = null;
  } catch (e) {
    if (!ctx.updateChecksEnabled) return;
    ctx.updateCheckError = e instanceof Error ? e.message : String(e);
    console.error("[UpdateCheck] failed:", ctx.updateCheckError);
  }
  ctx.updateLastChecked = Date.now();
  emitUpdateInfoToAdmins(ctx);
}

export function stopUpdateChecks(ctx: ServerContext): void {
  if (ctx.updateInitialTimer) clearTimeout(ctx.updateInitialTimer);
  if (ctx.updateCheckTimer) clearInterval(ctx.updateCheckTimer);
  ctx.updateInitialTimer = null;
  ctx.updateCheckTimer = null;
}

/** First check after a short delay (keeps startup quiet), then daily. Safe to call repeatedly. */
export function startUpdateChecks(ctx: ServerContext): void {
  stopUpdateChecks(ctx);
  if (!ctx.updateChecksEnabled) return;
  ctx.updateInitialTimer = setTimeout(() => {
    ctx.updateInitialTimer = null;
    void checkForUpdate(ctx);
  }, INITIAL_DELAY_MS);
  ctx.updateInitialTimer.unref();
  ctx.updateCheckTimer = setInterval(() => { void checkForUpdate(ctx); }, CHECK_INTERVAL_MS);
  ctx.updateCheckTimer.unref();
}

/** Applies the admin toggle: persist is the caller's job. Disabling drops any cached result. */
export function setUpdateChecksEnabled(ctx: ServerContext, enabled: boolean): void {
  ctx.updateChecksEnabled = enabled;
  if (enabled) {
    startUpdateChecks(ctx);
  } else {
    stopUpdateChecks(ctx);
    ctx.updateInfo = null;
    ctx.updateCheckError = null;
  }
  emitUpdateInfoToAdmins(ctx);
}
