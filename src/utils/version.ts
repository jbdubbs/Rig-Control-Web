// Client-side copy of the release-version comparison in server/updateCheck.ts (#139). The client
// never imports server code, so this is deliberately duplicated; keep the two in step.

function parse(raw: unknown): { core: number[]; prerelease: string | null } | null {
  if (typeof raw !== "string") return null;
  // No leading zeros (per semver): keeps legacy date tags like "06.15.2026-BetaFinal" out.
  const m = raw.trim().replace(/^v/i, "").match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(.+))?$/);
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], prerelease: m[4] ?? null };
}

/** True when `remote` is a strictly newer release than `local`. Unparseable input is never newer. */
export function isNewerVersion(remote: string, local: string): boolean {
  const r = parse(remote);
  const l = parse(local);
  if (!r || !l) return false;
  for (let i = 0; i < 3; i++) {
    if (r.core[i] !== l.core[i]) return r.core[i] > l.core[i];
  }
  return l.prerelease !== null && r.prerelease === null;
}
