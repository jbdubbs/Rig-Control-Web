import { POTA_BANDS } from "../constants";

/** What identifies the contact a hunted mark was made for. A mark only holds while this is unchanged. */
export interface HuntedCurrent {
  band: string;
  mode: string;
  ref: string;
}

export interface HuntedEntry extends HuntedCurrent {
  /** UTC date (YYYY-MM-DD) the station was marked. */
  day: string;
}

export type HuntedMap = Record<string, HuntedEntry>;

/** UTC calendar day as YYYY-MM-DD. */
export function utcDay(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Band label (as in POTA_BANDS) for a frequency in kHz, or "" when it is outside every band. */
export function bandOfKhz(khz: number): string {
  const band = POTA_BANDS.find((b) => khz >= b.min && khz < b.max);
  return band ? band.label : "";
}

/** True while the mark is from today (UTC) and the band, mode and reference are unchanged. */
export function isStillHunted(
  entry: HuntedEntry | undefined,
  current: HuntedCurrent,
  today: string,
): boolean {
  return (
    !!entry &&
    entry.day === today &&
    entry.band === current.band &&
    entry.mode === current.mode &&
    entry.ref === current.ref
  );
}

/**
 * Drops marks from an earlier UTC day, and marks for a station currently in the list whose band,
 * mode or reference no longer matches. Without this a mark would reappear if the station changed
 * back. Marks for stations not in the list are kept (they may be briefly absent between polls).
 * Returns the same object when nothing was dropped, so callers can skip a state update.
 */
export function pruneHunted(
  map: HuntedMap,
  currentByKey: ReadonlyMap<string, HuntedCurrent>,
  today: string,
): HuntedMap {
  let out: HuntedMap | null = null;
  for (const [key, entry] of Object.entries(map)) {
    const current = currentByKey.get(key);
    const stale = entry.day !== today || (current !== undefined && !isStillHunted(entry, current, today));
    if (stale) {
      if (!out) out = { ...map };
      delete out[key];
    }
  }
  return out ?? map;
}

/** Parses stored JSON into a HuntedMap, ignoring anything that isn't a well-formed entry. */
export function parseHunted(raw: string | null): HuntedMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: HuntedMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const e = v as Record<string, unknown>;
      if (
        typeof e.day === "string" &&
        typeof e.band === "string" &&
        typeof e.mode === "string" &&
        typeof e.ref === "string"
      ) {
        out[k] = { day: e.day, band: e.band, mode: e.mode, ref: e.ref };
      }
    }
    return out;
  } catch {
    return {};
  }
}
