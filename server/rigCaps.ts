// Pure parsing and command-building for the configurable Controls / RF Levels panels (#134).
// Kept free of sockets so it can be unit tested; rigComm.ts and rigctld.ts consume it.
//
// The allow-lists below are the Hamlib functions and levels the UI can show as buttons/sliders
// beyond the original fixed set. NB/NR/ANF/TUNER and the NB/NR/RF/RFPOWER levels keep their own
// dedicated status fields and are intentionally absent. Keep these in step with
// src/utils/controlsRegistry.ts (the frontend filters again against its own registry).

import type { ServerContext } from "./context.ts";

export interface LevelRange {
  min: number;
  max: number;
  step: number;
}

export interface RigExtraCapabilities {
  /** Allow-listed on/off functions the rig can both get and set. */
  funcs: string[];
  /** Allow-listed levels the rig can get and set, plus the pseudo-levels RIT / XIT when supported. */
  levels: Record<string, LevelRange>;
  /** CTCSS tones the rig accepts, in tenths of Hz (1000 = 100.0 Hz). Empty when unsupported. */
  ctcssTones: number[];
}

export const CONTROL_FUNCS = [
  "COMP", "VOX", "MON", "LOCK", "MN", "APF", "NB2", "RIT", "XIT", "TONE", "TSQL", "FBKIN",
] as const;

export const CONTROL_LEVELS = [
  "MICGAIN", "COMP", "MONITOR_GAIN", "VOXGAIN", "VOXDELAY", "ANTIVOX",
  "AF", "SQL", "IF", "NOTCHF", "CWPITCH", "KEYSPD", "BKINDL",
] as const;

/** Pseudo-levels that are not `L`/`l` levels in Hamlib but are exposed to the UI as sliders/selects. */
export const RIT_LEVEL = "RIT";
export const XIT_LEVEL = "XIT";
export const CTCSS_LEVEL = "CTCSS";

const RIT_XIT_STEP_HZ = 10;

export function emptyRigExtraCapabilities(): RigExtraCapabilities {
  return { funcs: [], levels: {}, ctcssTones: [] };
}

function findLine(lines: string[], prefix: string): string | undefined {
  return lines.find((l) => l.trim().startsWith(prefix));
}

function parseFuncList(line: string | undefined, prefix: string): string[] | null {
  if (!line) return null;
  return line.trim().slice(prefix.length).trim().split(/\s+/).filter(Boolean);
}

/** `Max RIT: -9.999kHz/+9.999kHz` -> 9999 (Hz). 0 when absent or zero. */
function parseMaxOffsetHz(lines: string[], label: "RIT" | "XIT"): number {
  const line = findLine(lines, `Max ${label}:`);
  const m = line?.match(/\+?([\d.]+)\s*kHz\s*$/i);
  if (!m) return 0;
  const hz = Math.round(parseFloat(m[1]) * 1000);
  return Number.isFinite(hz) && hz > 0 ? hz : 0;
}

/** `CTCSS: 67.0 69.3 ... 254.1 Hz, 50 tones` -> [670, 693, ... 2541]. */
function parseCtcssTones(lines: string[]): number[] {
  const line = findLine(lines, "CTCSS:");
  if (!line) return [];
  const body = line.trim().slice("CTCSS:".length).replace(/Hz.*$/i, "");
  return body
    .split(/\s+/)
    .map((t) => Math.round(parseFloat(t) * 10))
    .filter((n) => Number.isFinite(n) && n > 0);
}

export function parseRigExtraCapabilities(lines: string[]): RigExtraCapabilities {
  const caps = emptyRigExtraCapabilities();

  const setFuncs = parseFuncList(findLine(lines, "Set functions:"), "Set functions:");
  const getFuncs = parseFuncList(findLine(lines, "Get functions:"), "Get functions:");
  if (setFuncs) {
    // Need both directions: the button reads its state back from the radio.
    caps.funcs = (CONTROL_FUNCS as readonly string[]).filter(
      (f) => setFuncs.includes(f) && (getFuncs ? getFuncs.includes(f) : true)
    );
  }

  const setLevelLine = findLine(lines, "Set level:");
  if (setLevelLine) {
    const getLevelLine = findLine(lines, "Get level:");
    const re = /\b([A-Z][A-Z0-9_]*)\((-?[\d.]+)\.\.(-?[\d.]+)\/(-?[\d.]+)\)/g;
    const readable = new Set<string>();
    if (getLevelLine) {
      for (const m of getLevelLine.matchAll(re)) readable.add(m[1]);
    }
    for (const m of setLevelLine.matchAll(re)) {
      const name = m[1];
      if (!(CONTROL_LEVELS as readonly string[]).includes(name)) continue;
      if (getLevelLine && !readable.has(name)) continue;
      const range = { min: parseFloat(m[2]), max: parseFloat(m[3]), step: parseFloat(m[4]) };
      // Degenerate ranges (e.g. AGC 0..0/0) can't drive a slider.
      if (!(range.max > range.min) || !(range.step > 0)) continue;
      caps.levels[name] = range;
    }
  }

  // RIT / XIT offsets only make sense for rigs that also expose the matching on/off func.
  const maxRit = parseMaxOffsetHz(lines, "RIT");
  if (maxRit > 0 && caps.funcs.includes("RIT")) {
    caps.levels[RIT_LEVEL] = { min: -maxRit, max: maxRit, step: RIT_XIT_STEP_HZ };
  }
  const maxXit = parseMaxOffsetHz(lines, "XIT");
  if (maxXit > 0 && caps.funcs.includes("XIT")) {
    caps.levels[XIT_LEVEL] = { min: -maxXit, max: maxXit, step: RIT_XIT_STEP_HZ };
  }

  // The tone dropdown belongs with the TONE/TSQL buttons.
  if (caps.funcs.includes("TONE") || caps.funcs.includes("TSQL")) {
    caps.ctcssTones = parseCtcssTones(lines);
  }

  return caps;
}

/** Every level name the rig supports as a control, plus CTCSS when the rig has a tone list. */
export function supportedLevelNames(caps: RigExtraCapabilities): string[] {
  const names = Object.keys(caps.levels);
  if (caps.ctcssTones.length > 0) names.push(CTCSS_LEVEL);
  return names;
}

/**
 * What the connected clients currently show. The server polls only these, so a function or level
 * nobody has enabled in the Controls / RF Levels panels costs no serial traffic.
 */
export interface WatchedControls {
  funcs: Set<string>;
  levels: Set<string>;
}

const MAX_WATCHED = 64;

/** Validates a client's `set-watched-controls` payload into upper-case name lists. */
export function parseWatchedControls(payload: unknown): { funcs: string[]; levels: string[] } {
  const clean = (v: unknown): string[] =>
    Array.isArray(v)
      ? Array.from(new Set(v.filter(isValidControlName).map((n) => n.toUpperCase()))).slice(0, MAX_WATCHED)
      : [];
  const p = (payload ?? {}) as { funcs?: unknown; levels?: unknown };
  return { funcs: clean(p.funcs), levels: clean(p.levels) };
}

/** Union of every client's watched set (a client that never reported watches nothing). */
export function unionWatched(
  all: Array<{ funcs: Iterable<string>; levels: Iterable<string> } | undefined>
): WatchedControls {
  const out: WatchedControls = { funcs: new Set(), levels: new Set() };
  for (const w of all) {
    if (!w) continue;
    for (const f of w.funcs) out.funcs.add(f);
    for (const l of w.levels) out.levels.add(l);
  }
  return out;
}

/** Supported functions that some client is showing. */
export function funcsToPoll(caps: RigExtraCapabilities, watched: WatchedControls): string[] {
  return caps.funcs.filter((f) => watched.funcs.has(f));
}

/** Supported levels (including RIT / XIT / CTCSS) that some client is showing. */
export function levelsToPoll(caps: RigExtraCapabilities, watched: WatchedControls): string[] {
  return supportedLevelNames(caps).filter((l) => watched.levels.has(l));
}

const NAME_RE = /^[A-Za-z0-9_]+$/;

export function isValidControlName(name: unknown): name is string {
  return typeof name === "string" && name.length <= 32 && NAME_RE.test(name);
}

function isFiniteNumeric(val: unknown): boolean {
  if (typeof val === "number") return Number.isFinite(val);
  return typeof val === "string" && val.trim() !== "" && Number.isFinite(Number(val));
}

/** rigctld command that reads a level, or null for an invalid name. */
export function buildGetLevelCommand(name: string): string | null {
  if (!isValidControlName(name)) return null;
  switch (name.toUpperCase()) {
    case RIT_LEVEL: return "j";
    case XIT_LEVEL: return "z";
    case CTCSS_LEVEL: return "c";
    default: return `l ${name}`;
  }
}

/** rigctld command that sets a level, or null for an invalid name/value. */
export function buildSetLevelCommand(name: string, val: unknown): string | null {
  if (!isValidControlName(name) || !isFiniteNumeric(val)) return null;
  const n = Number(val);
  switch (name.toUpperCase()) {
    case RIT_LEVEL: return `J ${Math.round(n)}`;
    case XIT_LEVEL: return `Z ${Math.round(n)}`;
    case CTCSS_LEVEL: return `C ${Math.round(n)}`;
    default: return `L ${name} ${val}`;
  }
}

/**
 * Functions whose state is changed as a side effect of another control. TONE and TSQL share the
 * radio's single CT setting (0 off, 1 TSQL, 2 TONE), and setting a CTCSS tone also turns TONE on.
 */
export function linkedFuncsToRefresh(changed: string): string[] {
  const up = changed.toUpperCase();
  if (up === "TONE" || up === "TSQL") return ["TONE", "TSQL"];
  if (up === CTCSS_LEVEL) return ["TONE", "TSQL"];
  return [];
}

/** What `dump_caps` says about the rig itself, used to pick per-vendor behaviour. */
export interface RigIdentity {
  /** `Mfg name:` (e.g. "Icom"), empty when absent. */
  mfg: string;
  /** `Model name:` (e.g. "IC-7300"), empty when absent. */
  model: string;
  /** The rig can both read and set the AGC_TIME level (Icom AGC time constant). */
  agcTimeSettable: boolean;
}

export function parseRigIdentity(lines: string[]): RigIdentity {
  const value = (prefix: string): string => {
    const line = findLine(lines, prefix);
    return line ? line.trim().slice(prefix.length).trim() : "";
  };
  const hasLevel = (prefix: string): boolean => {
    const line = findLine(lines, prefix);
    return !!line && /\bAGC_TIME\(/.test(line);
  };
  return {
    mfg: value("Mfg name:"),
    model: value("Model name:"),
    agcTimeSettable: hasLevel("Get level:") && hasLevel("Set level:"),
  };
}

/**
 * Factor that turns the NB slider value (the range dump_caps advertises) into the value Hamlib
 * really accepts. Hamlib's Icom backend advertises NB as 0..10 (level_gran_icom.h) but scales every
 * float level by 255 (icom.c), so the real range is 0..1 and anything above 1 overflows the radio's
 * 0..255 data and is rejected. Yaesu (newcat: unscaled 0..10) and Kenwood (val * 10: 0..1) are
 * truthful and must not be rescaled. Self-neutral once an Icom build advertises 0..1.
 */
export function nbLevelScale(mfg: string, advertisedMax: number): number {
  if (mfg.trim().toLowerCase() === "icom" && Number.isFinite(advertisedMax) && advertisedMax > 1) {
    return 1 / advertisedMax;
  }
  return 1;
}

/** UI slider value -> value sent to Hamlib, rounded so 3 * 0.1 doesn't become 0.30000000000000004. */
export function nbToHamlib(uiValue: number, scale: number): number {
  return Math.round(uiValue * scale * 1e6) / 1e6;
}

/** Hamlib reading -> UI slider value. */
export function nbFromHamlib(hamlibValue: number, scale: number): number {
  if (!Number.isFinite(hamlibValue)) return hamlibValue;
  return Math.round((hamlibValue / scale) * 1e4) / 1e4;
}

/** The VFO/split lines of `dump_caps`. `null` means the line was not present. */
export interface VfoCaps {
  canSetVfo: boolean | null;
  canGetVfo: boolean | null;
  canSetSplit: boolean | null;
  canGetSplit: boolean | null;
}

export function parseVfoCaps(lines: string[]): VfoCaps {
  const flag = (prefix: string): boolean | null => {
    const line = findLine(lines, prefix);
    if (!line) return null;
    const v = line.trim().slice(prefix.length).trim().toUpperCase();
    return v === "Y" ? true : v === "N" ? false : null;
  };
  return {
    canSetVfo: flag("Can set VFO:"),
    canGetVfo: flag("Can get VFO:"),
    canSetSplit: flag("Can set Split VFO:"),
    canGetSplit: flag("Can get Split VFO:"),
  };
}

export interface VfoSupport {
  /** VFO B can be selected. */
  vfoSupported: boolean;
  /** The active VFO can be read back (`v` works). */
  vfoReadable: boolean;
  /** The SPLIT button works. */
  splitSupported: boolean;
  /** Split on/off can be read back (`s` works). */
  splitReadable: boolean;
}

/**
 * Which VFO and split controls to offer (#140). A rig that cannot report its active VFO (the
 * IC-7300 family and most other Icoms: the radio has no such CI-V command, so Hamlib has no
 * get_vfo) can still select VFO A/B and use split, so the `v` probe alone must not turn the
 * controls off. Never disables anything the readable-VFO rule enabled before. Without
 * `Can set VFO` in dump_caps the old rule applies.
 */
export function resolveVfoSupport(readable: boolean, caps: VfoCaps): VfoSupport {
  if (readable || caps.canSetVfo === null) {
    return { vfoSupported: readable, vfoReadable: readable, splitSupported: readable, splitReadable: readable };
  }
  const vfoSupported = caps.canSetVfo === true;
  return {
    vfoSupported,
    vfoReadable: false,
    splitSupported: vfoSupported && caps.canSetSplit === true,
    splitReadable: vfoSupported && caps.canGetSplit === true,
  };
}

/**
 * Parses the VFO/split flags and stores the resolved controls on the context. Called from both
 * capability parsers (socket dump_caps and the `rigctld -u` fallback), after the `v` probe has set
 * `ctx.vfoReadable`.
 */
export function applyVfoCaps(ctx: ServerContext, lines: string[]): void {
  ctx.vfoCaps = parseVfoCaps(lines);
  const r = resolveVfoSupport(ctx.vfoReadable, ctx.vfoCaps);
  ctx.vfoSupported = r.vfoSupported;
  ctx.splitSupported = r.splitSupported;
  ctx.splitReadable = r.splitReadable;
  // A rig that can't report its VFO is shown on the one RigControl last selected (VFO A to begin
  // with, as Hamlib assumes), instead of the reset default.
  if (!ctx.vfoReadable && ctx.vfoSupported) {
    ctx.lastStatus = { ...ctx.lastStatus, vfo: ctx.trackedVfo };
  }
}

/** The payload every `rig-connected` emit carries, so no site can leave a capability flag out. */
export function rigConnectedPayload(ctx: ServerContext, host: string, port: number) {
  return {
    host,
    port,
    vfoSupported: ctx.vfoSupported,
    vfoReadable: ctx.vfoReadable,
    splitSupported: ctx.splitSupported,
    powerSupported: ctx.powerSupported,
  };
}
