// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  initialAgcOffMode,
  isRigRejection,
  withoutAgcOff,
  modeClassOf,
  presetName,
  slotKey,
  fallbackSeconds,
  formatSeconds,
  loadSavedSlots,
  saveSavedSlots,
  enterAgcOff,
  leaveAgcOff,
  isAgcOff,
  type RigSend,
  type SavedSlots,
} from "./agcOff.ts";

describe("initialAgcOffMode", () => {
  const id = (mfg: string, model: string, agcTimeSettable: boolean) => ({ mfg, model, agcTimeSettable });

  it("uses the time constant on the IC-7300 family that Hamlib flags as such", () => {
    expect(initialAgcOffMode(id("Icom", "IC-7300", true))).toBe("timeConstant");
    expect(initialAgcOffMode(id("Icom", "IC-7300MK2", true))).toBe("timeConstant");
    expect(initialAgcOffMode(id("Icom", "IC-9700", true))).toBe("timeConstant");
  });

  it("hides OFF on a flagged rig that has no AGC_TIME", () => {
    expect(initialAgcOffMode(id("Icom", "IC-7300", false))).toBe("unavailable");
  });

  it("leaves every other radio on plain OFF, across Icom, Yaesu and Kenwood generations", () => {
    for (const [mfg, model] of [
      ["Icom", "IC-7800"], ["Icom", "IC-7700"], ["Icom", "IC-7410"], ["Icom", "IC-746"],
      ["Icom", "IC-7200"], ["Icom", "IC-705"], ["Icom", "IC-7610"],
      ["Yaesu", "FT-710"], ["Yaesu", "FT-991"], ["Yaesu", "FT-450"], ["Yaesu", "FTDX-5000"],
      ["Kenwood", "TS-590S"], ["Kenwood", "TS-2000"], ["Kenwood", "TS-480"], ["Kenwood", "TS-890S"],
      ["Hamlib", "Dummy"],
    ]) {
      expect(initialAgcOffMode(id(mfg, model, true)), `${mfg} ${model}`).toBe("plain");
    }
  });

  it("does not match a same-named model from another manufacturer", () => {
    expect(initialAgcOffMode(id("Yaesu", "IC-7300", true))).toBe("plain");
  });
});

describe("helpers", () => {
  it("tells a rig rejection from a timeout or a dead socket", () => {
    expect(isRigRejection('RPRT -11: "L AGC 0"')).toBe(true);
    expect(isRigRejection('RPRT -8: "L AGC 0"')).toBe(true);
    expect(isRigRejection('Rig command timeout: "L AGC 0"')).toBe(false);
    expect(isRigRejection("Not connected to rig")).toBe(false);
    expect(isRigRejection(new Error("RPRT -11"))).toBe(false);
  });

  it("drops only OFF from an AGC list", () => {
    expect(withoutAgcOff(["0=OFF", "2=FAST", "5=MEDIUM", "3=SLOW"])).toEqual(["2=FAST", "5=MEDIUM", "3=SLOW"]);
    expect(withoutAgcOff(["2=FAST", "3=SLOW"])).toEqual(["2=FAST", "3=SLOW"]);
  });

  it("maps modes to the radio's time-constant classes", () => {
    expect(modeClassOf("USB")).toBe("SSB");
    expect(modeClassOf("lsb")).toBe("SSB");
    expect(modeClassOf("PKTUSB")).toBe("SSB");
    expect(modeClassOf("CW")).toBe("CWRTTY");
    expect(modeClassOf("RTTYR")).toBe("CWRTTY");
    expect(modeClassOf("AM")).toBe("AM");
    expect(modeClassOf("FM")).toBeNull();
    expect(modeClassOf(undefined)).toBeNull();
  });

  it("names presets and builds slot keys", () => {
    expect(presetName(2)).toBe("FAST");
    expect(presetName(5)).toBe("MID");
    expect(presetName(3)).toBe("SLOW");
    expect(presetName(0)).toBeNull();
    expect(slotKey(" IC-7300 ", "SSB", "FAST")).toBe("IC-7300|SSB|FAST");
  });

  it("nudges the value up so float truncation can't select the entry below", () => {
    expect(formatSeconds(0.3)).toBe("0.305");
    expect(formatSeconds(2)).toBe("2.005");
  });

  it("has a fallback for every slot", () => {
    for (const m of ["SSB", "CWRTTY", "AM"] as const) {
      for (const p of ["FAST", "MID", "SLOW"]) expect(fallbackSeconds(m, p)).toBeGreaterThan(0);
    }
  });
});

describe("saved slot store", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "agc-")); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it("round-trips and removes the file when empty", () => {
    const file = path.join(dir, "agc.json");
    saveSavedSlots(file, { "IC-7300|SSB|FAST": 0.3 });
    expect(loadSavedSlots(file)).toEqual({ "IC-7300|SSB|FAST": 0.3 });
    saveSavedSlots(file, {});
    expect(fs.existsSync(file)).toBe(false);
  });

  it("ignores a missing, corrupt or out-of-range file", () => {
    const file = path.join(dir, "agc.json");
    expect(loadSavedSlots(file)).toEqual({});
    fs.writeFileSync(file, "{not json");
    expect(loadSavedSlots(file)).toEqual({});
    fs.writeFileSync(file, JSON.stringify({ a: 0, b: -1, c: 99, d: "x", e: 0.5 }));
    expect(loadSavedSlots(file)).toEqual({ e: 0.5 });
  });
});

// An IC-7300-like radio: per (mode class, preset) time constants, OFF is constant 0, plain
// `L AGC 0` is rejected. Hamlib quantizes AGC_TIME to the largest table entry <= the value.
const TABLE = [0, 0.1, 0.2, 0.3, 0.5, 0.8, 1.2, 1.6, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0];
function makeRadio(mode: string) {
  const state = {
    mode,
    preset: 2, // FAST
    seconds: new Map<string, number>([
      ["SSB|2", 0.3], ["SSB|5", 2.0], ["SSB|3", 6.0],
      ["CWRTTY|2", 0.1], ["CWRTTY|5", 0.5], ["CWRTTY|3", 6.0],
    ]),
    log: [] as string[],
  };
  const cls = () => (/CW|RTTY/.test(state.mode) ? "CWRTTY" : "SSB");
  const send: RigSend = async (cmd) => {
    state.log.push(cmd);
    const key = `${cls()}|${state.preset}`;
    if (cmd === "l AGC") return String(state.preset);
    if (cmd === "l AGC_TIME") return (state.seconds.get(key) ?? 0).toFixed(6);
    let m = cmd.match(/^L AGC_TIME ([\d.]+)$/);
    if (m) {
      const v = parseFloat(m[1]);
      let picked = 0;
      for (const t of TABLE) if (t <= v) picked = t;
      state.seconds.set(key, picked);
      return "";
    }
    m = cmd.match(/^L AGC (\d+)$/);
    if (m) {
      if (m[1] === "0") throw `RPRT -11: "${cmd}"`;
      state.preset = parseInt(m[1], 10);
      return "";
    }
    throw `RPRT -11: "${cmd}"`;
  };
  return { state, send };
}

describe("AGC OFF through the time constant", () => {
  let dir: string;
  let file: string;
  let slots: SavedSlots;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "agc-"));
    file = path.join(dir, "agc.json");
    slots = {};
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const ctx = (mode: string) => ({ model: "IC-7300", mode, slots, file });

  it("zeroes the current slot, saving the old value first", async () => {
    const { state, send } = makeRadio("USB");
    await enterAgcOff(send, ctx("USB"));
    expect(state.seconds.get("SSB|2")).toBe(0);
    expect(slots).toEqual({ "IC-7300|SSB|FAST": 0.3 });
    expect(loadSavedSlots(file)).toEqual({ "IC-7300|SSB|FAST": 0.3 });
    expect(state.log).toEqual(["l AGC", "l AGC_TIME", "L AGC_TIME 0"]);
    expect(await isAgcOff(send)).toBe(true);
  });

  it("restores the exact old value on the way out, then selects the speed", async () => {
    const { state, send } = makeRadio("USB");
    await enterAgcOff(send, ctx("USB"));
    state.log.length = 0;
    await leaveAgcOff(send, ctx("USB"));
    expect(state.seconds.get("SSB|2")).toBe(0.3);
    expect(slots).toEqual({});
    expect(fs.existsSync(file)).toBe(false);
    expect(state.log).toEqual(["l AGC_TIME", "l AGC", "L AGC_TIME 0.305"]);
  });

  it("restores the slot it zeroed even when the user then picks a different speed", async () => {
    const { state, send } = makeRadio("USB");
    await enterAgcOff(send, ctx("USB"));
    await leaveAgcOff(send, ctx("USB"));
    await send("L AGC 3");
    expect(state.seconds.get("SSB|2")).toBe(0.3); // FAST slot not left at 0
    expect(state.preset).toBe(3);
  });

  it("does nothing on the way out when AGC is not off", async () => {
    const { state, send } = makeRadio("USB");
    await leaveAgcOff(send, ctx("USB"));
    expect(state.log).toEqual(["l AGC_TIME"]);
  });

  it("is a no-op when already off and keeps the saved value", async () => {
    const { state, send } = makeRadio("USB");
    await enterAgcOff(send, ctx("USB"));
    state.log.length = 0;
    await enterAgcOff(send, ctx("USB"));
    expect(state.log).toEqual(["l AGC", "l AGC_TIME"]);
    expect(slots).toEqual({ "IC-7300|SSB|FAST": 0.3 });
  });

  it("keeps slots for different modes and presets apart", async () => {
    const { state, send } = makeRadio("CW");
    await enterAgcOff(send, ctx("CW"));
    expect(slots).toEqual({ "IC-7300|CWRTTY|FAST": 0.1 });
    expect(state.seconds.get("SSB|2")).toBe(0.3); // the SSB slot is untouched
  });

  it("falls back to the default when the saved value is gone", async () => {
    const { state, send } = makeRadio("USB");
    await enterAgcOff(send, ctx("USB"));
    slots = {};
    await leaveAgcOff(send, { model: "IC-7300", mode: "USB", slots, file });
    expect(state.seconds.get("SSB|2")).toBe(0.3); // fallback FAST/SSB, quantized
  });

  it("refuses modes without an AGC time constant", async () => {
    const { send } = makeRadio("FM");
    await expect(enterAgcOff(send, ctx("FM"))).rejects.toThrow(/not available in FM/);
  });

  it("does not zero the slot when saving it fails before the write", async () => {
    const { state, send } = makeRadio("USB");
    const failing: RigSend = async (cmd) => {
      if (cmd === "l AGC_TIME") throw "Rig command timeout";
      return send(cmd);
    };
    await expect(enterAgcOff(failing, ctx("USB"))).rejects.toBe("Rig command timeout");
    expect(state.seconds.get("SSB|2")).toBe(0.3);
  });
});
