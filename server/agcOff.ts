// AGC OFF through the AGC time constant (issue #140).
//
// Hamlib sends plain `L AGC 0` as CI-V `16 12 00`, which the IC-7300 family rejects: those radios only
// know FAST/MID/SLOW there, and "OFF" is a time constant of 0 (`1A 04 00`, Hamlib level AGC_TIME).
// The time constant is stored per mode class (SSB, CW/RTTY, AM) and per preset (FAST/MID/SLOW), so
// writing 0 zeroes exactly one slot until it is restored. OFF is therefore a state of the *current*
// slot: entering saves its old value, leaving writes it back first. Pure logic plus a tiny JSON
// store; rigComm.ts wires it to the rig queue.

import fs from "fs";
import path from "path";
import type { ServerContext } from "./context.ts";
import { parseRigIdentity, nbLevelScale } from "./rigCaps.ts";
import type { RigIdentity } from "./rigCaps.ts";

/** Hamlib RIG_AGC_* numbers as printed by `AGC levels:` in dump_caps. */
export const AGC_OFF = 0;
export const AGC_FAST = 2;
export const AGC_SLOW = 3;
export const AGC_MEDIUM = 5;

export type ModeClass = "SSB" | "CWRTTY" | "AM";

/**
 * How the AGC OFF button reaches the radio:
 * - plain: `L AGC 0` (every rig that was never reported broken: Yaesu, Kenwood, most Icoms)
 * - timeConstant: `L AGC_TIME 0`, with the old value saved and restored
 * - unavailable: the rig rejects plain OFF and has no AGC_TIME, so OFF is not offered
 */
export type AgcOffMode = "plain" | "timeConstant" | "unavailable";

// Icom rigs whose Hamlib agc_levels table carries the note "handled by AGC time constant instead"
// (ic7300.c). IC-7300 and IC-7300MK2 are confirmed on hardware by the reporter of #140; the IC-9700
// is by Hamlib's own table only.
const TIME_CONSTANT_OFF_MODELS = new Set(["IC-7300", "IC-7300MK2", "IC-9700"]);

export function initialAgcOffMode(id: RigIdentity): AgcOffMode {
  const known = id.mfg.trim().toLowerCase() === "icom" && TIME_CONSTANT_OFF_MODELS.has(id.model.trim());
  if (!known) return "plain";
  return id.agcTimeSettable ? "timeConstant" : "unavailable";
}

/** True for a rejection by the rig/Hamlib (`RPRT -n: "cmd"`), false for timeouts and dead sockets. */
export function isRigRejection(err: unknown): boolean {
  return typeof err === "string" && /^RPRT -\d+/.test(err);
}

/** Drops "0=OFF" from the AGC list dump_caps produced. */
export function withoutAgcOff(levels: string[]): string[] {
  return levels.filter((l) => parseInt(l.split("=")[0], 10) !== AGC_OFF);
}

export function modeClassOf(mode: string | undefined): ModeClass | null {
  switch ((mode ?? "").toUpperCase()) {
    case "USB": case "LSB": case "PKTUSB": case "PKTLSB":
      return "SSB";
    case "CW": case "CWR": case "RTTY": case "RTTYR":
      return "CWRTTY";
    case "AM": case "PKTAM":
      return "AM";
    default:
      return null;
  }
}

export function presetName(agc: number): string | null {
  switch (agc) {
    case AGC_FAST: return "FAST";
    case AGC_MEDIUM: return "MID";
    case AGC_SLOW: return "SLOW";
    default: return null;
  }
}

export function slotKey(model: string, modeClass: ModeClass, preset: string): string {
  return `${model.trim()}|${modeClass}|${preset}`;
}

/**
 * Last-resort value when the saved one is lost (file deleted, never seen). Taken from the IC-7300
 * manual's default table; other sources disagree, which is why a saved value is always preferred.
 */
export function fallbackSeconds(modeClass: ModeClass, preset: string): number {
  if (modeClass === "AM") return preset === "FAST" ? 0.3 : preset === "SLOW" ? 8.0 : 5.0;
  if (modeClass === "CWRTTY") return preset === "FAST" ? 0.1 : preset === "SLOW" ? 6.0 : 0.5;
  return preset === "FAST" ? 0.3 : preset === "SLOW" ? 6.0 : 2.0;
}

/** Hamlib picks the largest table entry <= the value, so nudge up to survive float truncation. */
export function formatSeconds(seconds: number): string {
  return (seconds + 0.005).toFixed(3);
}

export type SavedSlots = Record<string, number>;

export function loadSavedSlots(file: string): SavedSlots {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const out: SavedSlots = {};
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 10) out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveSavedSlots(file: string, slots: SavedSlots): void {
  try {
    if (Object.keys(slots).length === 0) {
      fs.rmSync(file, { force: true });
    } else {
      fs.writeFileSync(file, JSON.stringify(slots, null, 2));
    }
  } catch (err) {
    console.warn("[RIG] Could not persist AGC time constants:", err);
  }
}

/** Extended-protocol command sender (priority queue). Resolves with the value text, rejects on error. */
export type RigSend = (cmd: string) => Promise<string>;

export interface AgcSlotContext {
  model: string;
  mode: string | undefined;
  slots: SavedSlots;
  file: string;
}

interface Slot {
  key: string;
  modeClass: ModeClass;
  preset: string;
}

async function currentSlot(send: RigSend, c: AgcSlotContext): Promise<Slot> {
  const modeClass = modeClassOf(c.mode);
  if (!modeClass) throw new Error(`AGC OFF is not available in ${c.mode || "this"} mode`);
  const preset = presetName(parseInt(await send("l AGC"), 10));
  if (!preset) throw new Error("Could not read the radio's AGC speed");
  return { key: slotKey(c.model, modeClass, preset), modeClass, preset };
}

async function readSeconds(send: RigSend): Promise<number> {
  const v = parseFloat(await send("l AGC_TIME"));
  if (!Number.isFinite(v)) throw new Error("Could not read the radio's AGC time constant");
  return v;
}

export function isOffSeconds(seconds: number): boolean {
  return seconds < 0.0001;
}

/** Turns AGC off for the radio's current mode and speed, remembering the time constant it replaces. */
export async function enterAgcOff(send: RigSend, c: AgcSlotContext): Promise<void> {
  const slot = await currentSlot(send, c);
  const seconds = await readSeconds(send);
  if (isOffSeconds(seconds)) return; // already off, the saved value (if any) stays valid
  c.slots[slot.key] = seconds;
  saveSavedSlots(c.file, c.slots); // before the write, so a crash can't strand a zeroed slot
  await send("L AGC_TIME 0");
}

/** True when the current slot's time constant is 0 (the radio is in AGC OFF). */
export async function isAgcOff(send: RigSend): Promise<boolean> {
  return isOffSeconds(await readSeconds(send));
}

/**
 * Brings the current slot back from OFF (saved value, else the fallback default) so no slot is left
 * zeroed behind the user's back. Does nothing when AGC is not off.
 */
export async function leaveAgcOff(send: RigSend, c: AgcSlotContext): Promise<void> {
  if (!(await isAgcOff(send))) return;
  const slot = await currentSlot(send, c);
  const seconds = c.slots[slot.key] ?? fallbackSeconds(slot.modeClass, slot.preset);
  await send(`L AGC_TIME ${formatSeconds(seconds)}`);
  delete c.slots[slot.key];
  saveSavedSlots(c.file, c.slots);
}

const SAVED_FILE = "agc-time-saved.json";

export function savedSlotsPath(ctx: ServerContext): string {
  return path.join(ctx.dataDir, SAVED_FILE);
}

/**
 * Per-rig behaviour derived from dump_caps, shared by both capability parsers (socket dump_caps and
 * the `rigctld -u` fallback). Call after the NB range has been parsed.
 */
export function applyRigIdentity(ctx: ServerContext, lines: string[]): void {
  const id = parseRigIdentity(lines);
  const s = ctx.rigctldSettings;
  s.nbLevelScale = s.nbLevelSupported ? nbLevelScale(id.mfg, s.nbLevelRange.max) : 1;
  ctx.agcModel = id.model;
  ctx.agcTimeSettable = id.agcTimeSettable;
  ctx.agcOffMode = initialAgcOffMode(id);
  ctx.agcSavedSlots = loadSavedSlots(savedSlotsPath(ctx));
  if (ctx.agcOffMode === "unavailable") s.agcCapabilities = withoutAgcOff(s.agcCapabilities);
}
