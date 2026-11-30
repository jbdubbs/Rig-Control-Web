// Definitions for the configurable Controls buttons and RF Levels sliders (#134).
//
// "Builtin" items are the ones that existed before this was configurable: they are always listed
// in the settings dialog (the panels already render them disabled on rigs that lack them) and are
// shown by default. Every other item is shown only when the connected rig advertises it, and is
// hidden by default. Pure data and helpers, no React, so it can be unit tested.
//
// The Hamlib names here must stay in step with the allow-lists in server/rigCaps.ts.

import type { RigExtraCapabilities } from "../types";

export type PanelVariant = "compact" | "phone";

export type ButtonGroup = "Transmit" | "Receive" | "Other";

export interface ControlButtonDef {
  key: string;
  /** Name shown in the settings dialog. */
  label: string;
  group: ButtonGroup;
  builtin: boolean;
  /** Hamlib function a registry (non-builtin) button toggles. */
  func?: string;
  /** Shown by default on the phone layout (builtins only; registry buttons are always off by default). */
  defaultPhone?: boolean;
}

export const CONTROL_BUTTONS: ControlButtonDef[] = [
  { key: "power", label: "Power", group: "Other", builtin: true, defaultPhone: true },
  { key: "ptt", label: "PTT", group: "Transmit", builtin: true, defaultPhone: false },
  { key: "tune", label: "Tune", group: "Transmit", builtin: true, defaultPhone: true },
  { key: "atten", label: "Attenuator", group: "Receive", builtin: true, defaultPhone: true },
  { key: "preamp", label: "Preamp", group: "Receive", builtin: true, defaultPhone: true },
  { key: "nb", label: "NB (noise blanker)", group: "Receive", builtin: true, defaultPhone: true },
  { key: "anf", label: "ANF (auto notch)", group: "Receive", builtin: true, defaultPhone: true },
  { key: "agc", label: "AGC", group: "Receive", builtin: true, defaultPhone: true },
  { key: "nr", label: "DNR (noise reduction)", group: "Receive", builtin: true, defaultPhone: true },

  { key: "vox", label: "VOX", group: "Transmit", builtin: false, func: "VOX" },
  { key: "proc", label: "PROC (speech processor)", group: "Transmit", builtin: false, func: "COMP" },
  { key: "mon", label: "MON (monitor)", group: "Transmit", builtin: false, func: "MON" },
  { key: "fbkin", label: "QSK (full break-in)", group: "Transmit", builtin: false, func: "FBKIN" },
  { key: "nb2", label: "NB2 (second blanker)", group: "Receive", builtin: false, func: "NB2" },
  { key: "mn", label: "MN (manual notch)", group: "Receive", builtin: false, func: "MN" },
  { key: "apf", label: "APF (audio peak filter)", group: "Receive", builtin: false, func: "APF" },
  { key: "lock", label: "Lock (dial lock)", group: "Other", builtin: false, func: "LOCK" },
  { key: "rit", label: "RIT", group: "Other", builtin: false, func: "RIT" },
  { key: "xit", label: "XIT", group: "Other", builtin: false, func: "XIT" },
  { key: "tone", label: "TONE (CTCSS encode)", group: "Other", builtin: false, func: "TONE" },
  { key: "tsql", label: "TSQL (tone squelch)", group: "Other", builtin: false, func: "TSQL" },
];

/**
 * Left-to-right button order per layout. The two layouts historically differ (AGC and ANF are
 * swapped on phone), and the defaults must keep looking exactly as before. New buttons follow.
 */
const NEW_BUTTON_ORDER = ["vox", "proc", "mon", "fbkin", "nb2", "mn", "apf", "lock", "rit", "xit", "tone", "tsql"];
export const BUTTON_ORDER: Record<PanelVariant, string[]> = {
  compact: ["power", "ptt", "tune", "atten", "preamp", "nb", "anf", "agc", "nr", ...NEW_BUTTON_ORDER],
  phone: ["power", "ptt", "tune", "atten", "preamp", "nb", "agc", "anf", "nr", ...NEW_BUTTON_ORDER],
};

export type LevelKind = "level" | "offset" | "tone";
export type LevelGroup = "Transmit" | "Receive" | "CW" | "Offsets & tone";
export type LevelUnit = "percent" | "hz" | "signedHz" | "wpm" | "ms" | "tenthsSec";

export interface LevelDef {
  /** Persistence key. For registry levels this is also the Hamlib level name (or RIT / XIT / CTCSS). */
  key: string;
  label: string;
  group: LevelGroup;
  builtin: boolean;
  kind: LevelKind;
  unit?: LevelUnit;
}

export const CONTROL_LEVELS: LevelDef[] = [
  { key: "rfpower", label: "RF Power", group: "Transmit", builtin: true, kind: "level" },
  { key: "rflevel", label: "RF Level", group: "Receive", builtin: true, kind: "level" },
  { key: "dnr", label: "DNR Level", group: "Receive", builtin: true, kind: "level" },
  { key: "nblevel", label: "NB Level", group: "Receive", builtin: true, kind: "level" },

  { key: "MICGAIN", label: "Mic Gain", group: "Transmit", builtin: false, kind: "level", unit: "percent" },
  { key: "COMP", label: "Processor (PROC)", group: "Transmit", builtin: false, kind: "level", unit: "percent" },
  { key: "MONITOR_GAIN", label: "Monitor Gain", group: "Transmit", builtin: false, kind: "level", unit: "percent" },
  { key: "VOXGAIN", label: "VOX Gain", group: "Transmit", builtin: false, kind: "level", unit: "percent" },
  { key: "VOXDELAY", label: "VOX Delay", group: "Transmit", builtin: false, kind: "level", unit: "tenthsSec" },
  { key: "ANTIVOX", label: "Anti-VOX", group: "Transmit", builtin: false, kind: "level", unit: "percent" },
  { key: "AF", label: "AF Gain", group: "Receive", builtin: false, kind: "level", unit: "percent" },
  { key: "SQL", label: "Squelch", group: "Receive", builtin: false, kind: "level", unit: "percent" },
  { key: "IF", label: "IF Shift", group: "Receive", builtin: false, kind: "level", unit: "signedHz" },
  { key: "NOTCHF", label: "Notch Frequency", group: "Receive", builtin: false, kind: "level", unit: "hz" },
  { key: "CWPITCH", label: "CW Pitch", group: "CW", builtin: false, kind: "level", unit: "hz" },
  { key: "KEYSPD", label: "Keyer Speed", group: "CW", builtin: false, kind: "level", unit: "wpm" },
  { key: "BKINDL", label: "Break-in Delay", group: "CW", builtin: false, kind: "level", unit: "ms" },
  { key: "RIT", label: "RIT Offset", group: "Offsets & tone", builtin: false, kind: "offset", unit: "signedHz" },
  { key: "XIT", label: "XIT Offset", group: "Offsets & tone", builtin: false, kind: "offset", unit: "signedHz" },
  { key: "CTCSS", label: "CTCSS Tone", group: "Offsets & tone", builtin: false, kind: "tone" },
];

/** Explicit user choices only (key -> visible). Anything absent falls back to the item's default. */
export type VisibilityOverrides = Record<string, boolean>;

export function defaultButtonVisible(def: ControlButtonDef, variant: PanelVariant): boolean {
  if (!def.builtin) return false;
  return variant === "phone" ? def.defaultPhone !== false : true;
}

export function defaultLevelVisible(def: LevelDef): boolean {
  return def.builtin;
}

export function isButtonVisible(def: ControlButtonDef, overrides: VisibilityOverrides, variant: PanelVariant): boolean {
  const o = overrides[def.key];
  return typeof o === "boolean" ? o : defaultButtonVisible(def, variant);
}

export function isLevelVisible(def: LevelDef, overrides: VisibilityOverrides): boolean {
  const o = overrides[def.key];
  return typeof o === "boolean" ? o : defaultLevelVisible(def);
}

/** A registry button is only usable when the rig advertises its Hamlib function. */
export function isButtonSupported(def: ControlButtonDef, caps: RigExtraCapabilities): boolean {
  return def.builtin || (!!def.func && caps.funcs.includes(def.func));
}

/** A registry level is only usable when the rig advertises it (the tone list for CTCSS). */
export function isLevelSupported(def: LevelDef, caps: RigExtraCapabilities): boolean {
  if (def.builtin) return true;
  if (def.kind === "tone") return caps.ctcssTones.length > 0;
  return def.key in caps.levels;
}

/** Buttons that should appear in the dialog for this rig. */
export function listButtons(caps: RigExtraCapabilities): ControlButtonDef[] {
  return CONTROL_BUTTONS.filter((d) => isButtonSupported(d, caps));
}

/** Levels that should appear in the dialog for this rig. */
export function listLevels(caps: RigExtraCapabilities): LevelDef[] {
  return CONTROL_LEVELS.filter((d) => isLevelSupported(d, caps));
}

/** The buttons to render, in layout order: visible and (for registry buttons) supported. */
export function visibleButtons(variant: PanelVariant, overrides: VisibilityOverrides, caps: RigExtraCapabilities): ControlButtonDef[] {
  const byKey = new Map(CONTROL_BUTTONS.map((d) => [d.key, d]));
  return BUTTON_ORDER[variant]
    .map((k) => byKey.get(k))
    .filter((d): d is ControlButtonDef => !!d && isButtonSupported(d, caps) && isButtonVisible(d, overrides, variant));
}

/** The sliders/selects to render, in registry order: visible and (for registry levels) supported. */
export function visibleLevels(overrides: VisibilityOverrides, caps: RigExtraCapabilities): LevelDef[] {
  return CONTROL_LEVELS.filter((d) => isLevelSupported(d, caps) && isLevelVisible(d, overrides));
}

export function formatLevelValue(unit: LevelUnit | undefined, value: number): string {
  switch (unit) {
    case "percent": return `${Math.round(value * 100)}%`;
    case "hz": return `${Math.round(value)} Hz`;
    case "signedHz": return `${value > 0 ? "+" : ""}${Math.round(value)} Hz`;
    case "wpm": return `${Math.round(value)} WPM`;
    case "ms": return `${Math.round(value)} ms`;
    // Hamlib reports VOX delay in tenths of a second.
    case "tenthsSec": return `${(value / 10).toFixed(1)} s`;
    default: return String(Math.round(value));
  }
}

/** 1000 -> "100.0" */
export function formatCtcss(tenthsHz: number): string {
  return (tenthsHz / 10).toFixed(1);
}

/**
 * The configurable functions and levels the server needs to poll for what this client shows
 * (sent as `set-watched-controls`). Buttons whose label shows a related value (RIT/XIT offset,
 * CTCSS tone) also watch that value. `buttons` / `levels` say whether the matching panel is
 * actually in the current layout.
 */
export function watchedControls(
  variant: PanelVariant,
  buttonOverrides: VisibilityOverrides,
  levelOverrides: VisibilityOverrides,
  caps: RigExtraCapabilities,
  present: { buttons: boolean; levels: boolean },
): { funcs: string[]; levels: string[] } {
  const funcs = new Set<string>();
  const levels = new Set<string>();

  if (present.buttons) {
    for (const d of visibleButtons(variant, buttonOverrides, caps)) {
      if (d.builtin || !d.func) continue;
      funcs.add(d.func);
      if (d.key === "rit" && "RIT" in caps.levels) levels.add("RIT");
      if (d.key === "xit" && "XIT" in caps.levels) levels.add("XIT");
      if ((d.key === "tone" || d.key === "tsql") && caps.ctcssTones.length > 0) levels.add("CTCSS");
    }
  }
  if (present.levels) {
    for (const d of visibleLevels(levelOverrides, caps)) {
      if (!d.builtin) levels.add(d.key);
    }
  }
  return { funcs: [...funcs].sort(), levels: [...levels].sort() };
}

/**
 * The funcs map after the user flips one function, applied optimistically before the radio's
 * answer arrives. TONE and TSQL share one radio setting (CT: off / TSQL / TONE), so turning one on
 * turns the other off; the radio enforces this, the UI just mirrors it without waiting for a poll.
 */
export function applyFuncChange(funcs: Record<string, boolean> | undefined, func: string, state: boolean): Record<string, boolean> {
  const name = func.toUpperCase();
  const next = { ...(funcs ?? {}), [name]: state };
  if (state && name === "TONE") next.TSQL = false;
  if (state && name === "TSQL") next.TONE = false;
  return next;
}

export const EMPTY_RIG_EXTRA_CAPABILITIES: RigExtraCapabilities = { funcs: [], levels: {}, ctcssTones: [] };
