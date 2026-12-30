import { describe, expect, it } from "vitest";
import { paintWaterfallRow } from "./spectrumCanvas";
import { COLORMAPS } from "./spectrumColors";

describe("paintWaterfallRow with horizontal zoom view", () => {
  it("paints only the zoomed sub-range of bins across the output width", () => {
    const colorMap = COLORMAPS.classic;
    // 4 bins: left half is quiet (-100), right half is loud (-20).
    const line = [-100, -100, -20, -20];
    const w = 4;
    const toDb = (raw: number) => raw;

    const fullRow = new Uint32Array(w);
    paintWaterfallRow(fullRow, line, line.length, w, toDb, -100, -20, colorMap, 0, 1);
    expect(fullRow[0]).toBe(fullRow[1]);
    expect(fullRow[2]).toBe(fullRow[3]);
    expect(fullRow[0]).not.toBe(fullRow[2]);

    // Zoomed into the right half [0.5, 1.0]: all 4 columns should paint the loud color.
    const rightHalfRow = new Uint32Array(w);
    paintWaterfallRow(rightHalfRow, line, line.length, w, toDb, -100, -20, colorMap, 0.5, 0.5);
    expect(Array.from(rightHalfRow)).toEqual([fullRow[2], fullRow[2], fullRow[2], fullRow[2]]);

    // Zoomed into the left half [0.0, 0.5]: all 4 columns should paint the quiet color.
    const leftHalfRow = new Uint32Array(w);
    paintWaterfallRow(leftHalfRow, line, line.length, w, toDb, -100, -20, colorMap, 0, 0.5);
    expect(Array.from(leftHalfRow)).toEqual([fullRow[0], fullRow[0], fullRow[0], fullRow[0]]);
  });
});
