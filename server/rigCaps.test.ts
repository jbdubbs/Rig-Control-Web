// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  parseRigExtraCapabilities,
  supportedLevelNames,
  parseWatchedControls,
  unionWatched,
  funcsToPoll,
  levelsToPoll,
  buildGetLevelCommand,
  buildSetLevelCommand,
  linkedFuncsToRefresh,
  isValidControlName,
  emptyRigExtraCapabilities,
  parseRigIdentity,
  nbLevelScale,
  nbToHamlib,
  nbFromHamlib,
  parseVfoCaps,
  resolveVfoSupport,
} from "./rigCaps.ts";

// Trimmed from `rigctl -m 1037 --dump-caps` (FTDX-3000, Hamlib 5.0.0~git).
const FTDX3000_DUMP = `
Max RIT: -9.999kHz/+9.999kHz
Max XIT: -9.999kHz/+9.999kHz
CTCSS: 67.0 69.3 71.9 74.4 77.0 79.7 82.5 85.4 88.5 91.5 94.8 97.4 100.0 103.5 254.1 Hz, 15 tones
DCS: None
Get functions: NB COMP VOX TONE TSQL FBKIN ANF NR APF MON MN LOCK RIT TUNER XIT NB2
Set functions: NB COMP VOX TONE TSQL FBKIN ANF NR APF MON MN LOCK RIT TUNER XIT NB2
Get level: PREAMP(0..20/10) ATT(0..18/0) VOXDELAY(3..300/1) AF(0.000000..1.000000/0.003922) RF(0.000000..1.000000/0.003922) SQL(0.000000..1.000000/0.003922) IF(-1200..1200/20) NR(0.000000..1.000000/0.066667) CWPITCH(300..1050/10) RFPOWER(0.050000..1.000000/0.010000) MICGAIN(0.000000..1.000000/0.010000) KEYSPD(4..60/1) NOTCHF(1..4000/10) COMP(0.000000..1.000000/0.010000) AGC(0..0/0) BKINDL(30..3000/1) METER(0..0/0) VOXGAIN(0.000000..1.000000/0.010000) ANTIVOX(0.000000..1.000000/0.010000) RAWSTR(0..255/0) SWR(0.000000..5.000000/0.003922) ALC(0.000000..1.000000/0.010000) MONITOR_GAIN(0.000000..1.000000/0.010000)
Set level: PREAMP(0..20/10) ATT(0..18/0) VOXDELAY(3..300/1) AF(0.000000..1.000000/0.003922) RF(0.000000..1.000000/0.003922) SQL(0.000000..1.000000/0.003922) IF(-1200..1200/20) NR(0.000000..1.000000/0.066667) CWPITCH(300..1050/10) RFPOWER(0.050000..1.000000/0.010000) MICGAIN(0.000000..1.000000/0.010000) KEYSPD(4..60/1) NOTCHF(1..4000/10) COMP(0.000000..1.000000/0.010000) AGC(0..0/0) BKINDL(30..3000/1) METER(0..0/0) VOXGAIN(0.000000..1.000000/0.010000) ANTIVOX(0.000000..1.000000/0.010000) MONITOR_GAIN(0.000000..1.000000/0.010000) BAND_SELECT(0..16/1)
`.split("\n");

describe("parseRigExtraCapabilities", () => {
  it("reads the FTDX-3000 funcs, levels, offsets and tone list", () => {
    const caps = parseRigExtraCapabilities(FTDX3000_DUMP);
    expect(caps.funcs).toEqual(
      expect.arrayContaining(["COMP", "VOX", "MON", "LOCK", "MN", "APF", "NB2", "RIT", "XIT", "TONE", "TSQL", "FBKIN"])
    );
    // NB/NR/ANF/TUNER keep their dedicated fields and are not part of the extra list.
    expect(caps.funcs).not.toContain("NB");
    expect(caps.funcs).not.toContain("TUNER");
    expect(Object.keys(caps.levels).sort()).toEqual(
      ["AF", "ANTIVOX", "BKINDL", "COMP", "CWPITCH", "IF", "KEYSPD", "MICGAIN", "MONITOR_GAIN", "NOTCHF", "RIT", "SQL", "VOXDELAY", "VOXGAIN", "XIT"].sort()
    );
    expect(caps.levels.IF).toEqual({ min: -1200, max: 1200, step: 20 });
    expect(caps.levels.RIT).toEqual({ min: -9999, max: 9999, step: 10 });
    expect(caps.ctcssTones.slice(0, 3)).toEqual([670, 693, 719]);
    expect(caps.ctcssTones).toContain(1000);
    expect(caps.ctcssTones).toContain(2541);
  });

  it("drops degenerate level ranges and non-allow-listed levels", () => {
    const caps = parseRigExtraCapabilities(FTDX3000_DUMP);
    expect(caps.levels.AGC).toBeUndefined(); // 0..0/0
    expect(caps.levels.ATT).toBeUndefined(); // handled by the ATT button
    expect(caps.levels.RFPOWER).toBeUndefined(); // dedicated slider
    expect(caps.levels.SWR).toBeUndefined(); // read-only meter
  });

  it("requires a level to be readable as well as settable", () => {
    const caps = parseRigExtraCapabilities([
      "Get level: AF(0.0..1.0/0.01)",
      "Set level: AF(0.0..1.0/0.01) SQL(0.0..1.0/0.01)",
    ]);
    expect(Object.keys(caps.levels)).toEqual(["AF"]);
  });

  it("requires a func to be both gettable and settable", () => {
    const caps = parseRigExtraCapabilities(["Get functions: VOX", "Set functions: VOX COMP"]);
    expect(caps.funcs).toEqual(["VOX"]);
  });

  it("omits RIT/XIT offsets when the rig has no offset range or no matching func", () => {
    const noRange = parseRigExtraCapabilities([
      "Max RIT: -0.000kHz/+0.000kHz",
      "Get functions: RIT",
      "Set functions: RIT",
    ]);
    expect(noRange.levels.RIT).toBeUndefined();

    const noFunc = parseRigExtraCapabilities([
      "Max RIT: -9.999kHz/+9.999kHz",
      "Get functions: VOX",
      "Set functions: VOX",
    ]);
    expect(noFunc.levels.RIT).toBeUndefined();
  });

  it("only exposes a tone list when the rig has TONE or TSQL", () => {
    const caps = parseRigExtraCapabilities([
      "CTCSS: 67.0 100.0 Hz, 2 tones",
      "Get functions: VOX",
      "Set functions: VOX",
    ]);
    expect(caps.ctcssTones).toEqual([]);
  });

  it("returns empty capabilities for an empty dump", () => {
    expect(parseRigExtraCapabilities([])).toEqual(emptyRigExtraCapabilities());
  });
});

describe("supportedLevelNames", () => {
  it("adds CTCSS when a tone list exists", () => {
    const names = supportedLevelNames(parseRigExtraCapabilities(FTDX3000_DUMP));
    expect(names).toContain("CTCSS");
    expect(names).toContain("RIT");
    expect(names).toContain("MICGAIN");
  });
});

describe("watched controls", () => {
  const caps = parseRigExtraCapabilities(FTDX3000_DUMP);

  it("validates and normalises a client payload", () => {
    expect(parseWatchedControls({ funcs: ["vox", "COMP", "vox", "bad name", 5], levels: ["micgain; q"] })).toEqual({
      funcs: ["VOX", "COMP"],
      levels: [],
    });
    expect(parseWatchedControls(null)).toEqual({ funcs: [], levels: [] });
    expect(parseWatchedControls({ funcs: "VOX" })).toEqual({ funcs: [], levels: [] });
  });

  it("caps the list length", () => {
    const many = Array.from({ length: 500 }, (_, i) => `F${i}`);
    expect(parseWatchedControls({ funcs: many }).funcs).toHaveLength(64);
  });

  it("unions clients and ignores ones that never reported", () => {
    const w = unionWatched([
      { funcs: ["VOX"], levels: ["RIT"] },
      undefined,
      { funcs: ["COMP", "VOX"], levels: [] },
    ]);
    expect([...w.funcs].sort()).toEqual(["COMP", "VOX"]);
    expect([...w.levels]).toEqual(["RIT"]);
  });

  it("polls nothing when nothing is watched", () => {
    const none = unionWatched([]);
    expect(funcsToPoll(caps, none)).toEqual([]);
    expect(levelsToPoll(caps, none)).toEqual([]);
  });

  it("polls only watched items the rig supports", () => {
    const w = unionWatched([{ funcs: ["VOX", "NOPE"], levels: ["MICGAIN", "CTCSS", "SWR"] }]);
    expect(funcsToPoll(caps, w)).toEqual(["VOX"]);
    expect(levelsToPoll(caps, w).sort()).toEqual(["CTCSS", "MICGAIN"]);
  });
});

describe("level command builders", () => {
  it("maps standard levels to L/l", () => {
    expect(buildGetLevelCommand("MICGAIN")).toBe("l MICGAIN");
    expect(buildSetLevelCommand("MICGAIN", 0.5)).toBe("L MICGAIN 0.5");
  });

  it("maps the pseudo-levels to their dedicated rigctld commands", () => {
    expect(buildGetLevelCommand("RIT")).toBe("j");
    expect(buildGetLevelCommand("XIT")).toBe("z");
    expect(buildGetLevelCommand("CTCSS")).toBe("c");
    expect(buildSetLevelCommand("RIT", 120.4)).toBe("J 120");
    expect(buildSetLevelCommand("XIT", -50)).toBe("Z -50");
    expect(buildSetLevelCommand("CTCSS", 1000)).toBe("C 1000");
  });

  it("rejects names and values that could alter the command", () => {
    expect(buildGetLevelCommand("AF\nF 7000000")).toBeNull();
    expect(buildSetLevelCommand("AF; q", 1)).toBeNull();
    expect(buildSetLevelCommand("AF", "1\nT 1")).toBeNull();
    expect(buildSetLevelCommand("AF", NaN)).toBeNull();
    expect(buildSetLevelCommand("AF", "")).toBeNull();
    expect(isValidControlName("MONITOR_GAIN")).toBe(true);
    expect(isValidControlName("")).toBe(false);
    expect(isValidControlName(42)).toBe(false);
  });
});

describe("linkedFuncsToRefresh", () => {
  it("refreshes TONE and TSQL together because they share one radio setting", () => {
    expect(linkedFuncsToRefresh("TONE")).toEqual(["TONE", "TSQL"]);
    expect(linkedFuncsToRefresh("tsql")).toEqual(["TONE", "TSQL"]);
    expect(linkedFuncsToRefresh("CTCSS")).toEqual(["TONE", "TSQL"]);
    expect(linkedFuncsToRefresh("VOX")).toEqual([]);
  });
});

describe("parseRigIdentity", () => {
  it("reads manufacturer, model and AGC_TIME support from an IC-7300 dump", () => {
    const lines = [
      "Model name:\tIC-7300",
      "Mfg name:\tIcom",
      "Get level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) AGC_TIME(0.000000..8.000000/0.100000) ",
      "Set level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) AGC_TIME(0.000000..8.000000/0.100000) ",
    ];
    expect(parseRigIdentity(lines)).toEqual({ mfg: "Icom", model: "IC-7300", agcTimeSettable: true });
  });

  it("needs AGC_TIME in both directions and tolerates a missing identity", () => {
    expect(parseRigIdentity(["Get level: AGC_TIME(0.0..8.0/0.1)", "Set level: AF(0.0..1.0/0.1)"]).agcTimeSettable).toBe(false);
    expect(parseRigIdentity([])).toEqual({ mfg: "", model: "", agcTimeSettable: false });
  });
});

describe("NB level scaling (issue #140)", () => {
  // Advertised ranges below were read from the bundled rigctld (`rigctld -m N -u`).
  it("scales Icom's advertised 0..10 down to the 0..1 Hamlib really takes", () => {
    expect(nbLevelScale("Icom", 10)).toBe(0.1);
  });

  it("leaves Yaesu (truthful 0..10) and Kenwood (truthful 0..1) alone", () => {
    expect(nbLevelScale("Yaesu", 10)).toBe(1);
    expect(nbLevelScale("Kenwood", 1)).toBe(1);
  });

  it("is neutral for Icom once Hamlib advertises 0..1, and for degenerate ranges", () => {
    expect(nbLevelScale("Icom", 1)).toBe(1);
    expect(nbLevelScale("Icom", 0)).toBe(1);
    expect(nbLevelScale("Icom", NaN)).toBe(1);
    expect(nbLevelScale("", 10)).toBe(1);
  });

  it("converts both ways without float noise", () => {
    expect(nbToHamlib(3, 0.1)).toBe(0.3);
    expect(nbToHamlib(10, 0.1)).toBe(1);
    expect(nbToHamlib(7, 1)).toBe(7);
    expect(nbFromHamlib(0.3, 0.1)).toBe(3);
    expect(nbFromHamlib(1, 0.1)).toBe(10);
    expect(nbFromHamlib(0.0039, 0.1)).toBe(0.039);
  });
});

describe("VFO capability resolution (#140 follow-up)", () => {
  // Flag lines copied from `rigctld -m N -u` of the bundled Hamlib.
  const flags = (setV: string, getV: string, setS: string, getS: string) =>
    [`Can set VFO:\t${setV}`, `Can get VFO:\t${getV}`, `Can set Split VFO:\t${setS}`, `Can get Split VFO:\t${getS}`];

  it("parses the four flags and tolerates missing lines", () => {
    expect(parseVfoCaps(flags("Y", "N", "Y", "Y"))).toEqual({ canSetVfo: true, canGetVfo: false, canSetSplit: true, canGetSplit: true });
    expect(parseVfoCaps([])).toEqual({ canSetVfo: null, canGetVfo: null, canSetSplit: null, canGetSplit: null });
  });

  it("does not mix up 'Can set VFO' with 'Can set Split VFO'", () => {
    expect(parseVfoCaps(["Can set Split VFO:\tY"]).canSetVfo).toBeNull();
  });

  it.each([
    ["IC-7300 / MK2 (set Y, get N, split Y/Y)", false, flags("Y", "N", "Y", "Y"), [true, false, true, true]],
    ["IC-706 (split can be set, not read)", false, flags("Y", "N", "Y", "N"), [true, false, true, false]],
    ["FT-891 (cannot set VFO)", false, flags("N", "N", "Y", "Y"), [false, false, false, false]],
    ["FT-710 (everything readable)", true, flags("Y", "Y", "Y", "Y"), [true, true, true, true]],
    ["a get-only rig such as FT-600 (v works)", true, flags("N", "Y", "N", "N"), [true, true, true, true]],
    ["no VFO lines, v fails", false, [], [false, false, false, false]],
    ["no VFO lines, v works", true, [], [true, true, true, true]],
  ])("%s", (_name, readable, lines, expected) => {
    const r = resolveVfoSupport(readable as boolean, parseVfoCaps(lines as string[]));
    expect([r.vfoSupported, r.vfoReadable, r.splitSupported, r.splitReadable]).toEqual(expected);
  });
});
