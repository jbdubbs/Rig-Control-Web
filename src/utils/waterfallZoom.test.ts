import { describe, expect, it } from "vitest";
import {
  IDENTITY_VIEW,
  MAX_WATERFALL_ZOOM,
  clampHorizontalView,
  cursorToFrequencyHz,
  formatAxisFreqLabel,
  formatTooltipFreqLabel,
  fractionToFullFraction,
  fullFractionToLocalFraction,
  panHorizontalView,
  sanitizeSnapHz,
  snapFrequencyHz,
  zoomHorizontalViewAt,
  zoomHorizontalViewByRatio,
} from "./waterfallZoom";

describe("waterfallZoom horizontal view math", () => {
  it("clamps view bounds within [0, 1] and snaps near-full spans to IDENTITY_VIEW", () => {
    expect(clampHorizontalView(0, 1)).toEqual(IDENTITY_VIEW);
    expect(clampHorizontalView(-0.2, 0.5)).toEqual({ start: 0, span: 0.5 });
    expect(clampHorizontalView(0.8, 0.5)).toEqual({ start: 0.5, span: 0.5 });
    expect(clampHorizontalView(0.2, 2)).toEqual(IDENTITY_VIEW);
    expect(clampHorizontalView(0.2, 1 / (MAX_WATERFALL_ZOOM * 4))).toEqual({
      start: 0.2,
      span: 1 / MAX_WATERFALL_ZOOM,
    });
  });

  it("zooms toward cursor and keeps the point under the cursor stationary", () => {
    const cursorFrac = 0.75;
    const zoomed = zoomHorizontalViewAt(IDENTITY_VIEW, cursorFrac, true, 2);
    expect(zoomed.span).toBeCloseTo(0.5);
    expect(fractionToFullFraction(zoomed, cursorFrac)).toBeCloseTo(0.75);

    const zoomedTwice = zoomHorizontalViewAt(zoomed, cursorFrac, true, 2);
    expect(zoomedTwice.span).toBeCloseTo(0.25);
    expect(fractionToFullFraction(zoomedTwice, cursorFrac)).toBeCloseTo(0.75);

    // Zooming all the way back out cleanly returns to IDENTITY_VIEW.
    const back1 = zoomHorizontalViewAt(zoomedTwice, cursorFrac, false, 2);
    const back2 = zoomHorizontalViewAt(back1, cursorFrac, false, 2);
    expect(back2).toEqual(IDENTITY_VIEW);
  });

  it("clamps zoomed view to edges when cursor is near left or right boundary", () => {
    const atRight = zoomHorizontalViewAt(IDENTITY_VIEW, 1, true, 2);
    expect(atRight).toEqual({ start: 0.5, span: 0.5 });

    const atLeft = zoomHorizontalViewAt(IDENTITY_VIEW, 0, true, 2);
    expect(atLeft).toEqual({ start: 0, span: 0.5 });
  });

  it("supports pinch ratio zoom including small incremental ratios from 1x", () => {
    const zoomed = zoomHorizontalViewByRatio(IDENTITY_VIEW, 0.5, 2);
    expect(zoomed).toEqual({ start: 0.25, span: 0.5 });
    const reset = zoomHorizontalViewByRatio(zoomed, 0.5, 0.5);
    expect(reset).toEqual(IDENTITY_VIEW);

    // Small incremental pinch-out steps (e.g. 1.5px / 200px = 1.0075 per frame)
    // starting from IDENTITY_VIEW must accumulate rather than snapping back to 1x.
    let v = IDENTITY_VIEW;
    for (let i = 0; i < 100; i++) {
      v = zoomHorizontalViewByRatio(v, 0.5, 201.5 / 200);
    }
    expect(v.span).toBeLessThan(0.5);
    expect(v.start).toBeGreaterThan(0.25);
  });

  it("pans horizontally and clamps to [0, 1 - span]", () => {
    const zoomed = { start: 0.25, span: 0.5 };
    // Dragging mouse right (+deltaXPx) pulls earlier frequencies into view (start decreases).
    expect(panHorizontalView(zoomed.start, zoomed.span, 100, 400)).toEqual({
      start: 0.125,
      span: 0.5,
    });
    // Overshoot left clamps to 0.
    expect(panHorizontalView(zoomed.start, zoomed.span, 500, 400)).toEqual({
      start: 0,
      span: 0.5,
    });
    // Overshoot right clamps to 1 - span.
    expect(panHorizontalView(zoomed.start, zoomed.span, -500, 400)).toEqual({
      start: 0.5,
      span: 0.5,
    });
    // Unzoomed view cannot pan.
    expect(panHorizontalView(0, 1, 100, 400)).toEqual(IDENTITY_VIEW);
  });

  it("maps full-span fraction to local viewport fraction", () => {
    const view = { start: 0.4, span: 0.2 };
    expect(fullFractionToLocalFraction(view, 0.5)).toBeCloseTo(0.5);
    expect(fullFractionToLocalFraction(view, 0.4)).toBeCloseTo(0);
    expect(fullFractionToLocalFraction(view, 0.6)).toBeCloseTo(1);
    expect(fullFractionToLocalFraction(view, 0.2)).toBeCloseTo(-1);
  });
});

describe("waterfallZoom snap and frequency formatting", () => {
  it("validates snap increments and falls back to 100 Hz", () => {
    expect(sanitizeSnapHz(1)).toBe(1);
    expect(sanitizeSnapHz("10")).toBe(10);
    expect(sanitizeSnapHz(100)).toBe(100);
    expect(sanitizeSnapHz("500")).toBe(500);
    expect(sanitizeSnapHz(1000)).toBe(1000);
    expect(sanitizeSnapHz(250)).toBe(100);
    expect(sanitizeSnapHz("invalid")).toBe(100);
    expect(sanitizeSnapHz(null)).toBe(100);
  });

  it("snaps frequencies to Off (1 Hz), 10 Hz, 100 Hz, 500 Hz, and 1 kHz", () => {
    const raw = 14_074_349.6;
    expect(snapFrequencyHz(raw, 1)).toBe(14_074_350);
    expect(snapFrequencyHz(raw, 10)).toBe(14_074_350);
    expect(snapFrequencyHz(raw, 100)).toBe(14_074_300);
    expect(snapFrequencyHz(raw, 500)).toBe(14_074_500);
    expect(snapFrequencyHz(raw, 1000)).toBe(14_074_000);
    expect(snapFrequencyHz(14_074_501, 1000)).toBe(14_075_000);
  });

  it("maps zoomed cursor coordinates to snapped RF frequencies", () => {
    // Center 14,074,000 Hz, span 100,000 Hz -> full range [14,024,000 .. 14,124,000].
    // Zoomed view [0.6, 0.8] -> [14,084,000 .. 14,104,000].
    const view = { start: 0.6, span: 0.2 };
    // Fraction 0.5 in view is fullFrac 0.7 -> 14,074,000 + 0.2 * 100,000 = 14,094,000.
    expect(
      cursorToFrequencyHz({
        fraction: 0.5,
        view,
        centerFreq: 14_074_000,
        span: 100_000,
        snapHz: 1000,
      }),
    ).toBe(14_094_000);

    // Off-grid point (fraction 0.53 -> fullFrac 0.706 -> 14,094,600) snaps to 14,095,000 at 1 kHz,
    // and stays 14,094,600 at 100 Hz.
    expect(
      cursorToFrequencyHz({
        fraction: 0.53,
        view,
        centerFreq: 14_074_000,
        span: 100_000,
        snapHz: 1000,
      }),
    ).toBe(14_095_000);
    expect(
      cursorToFrequencyHz({
        fraction: 0.53,
        view,
        centerFreq: 14_074_000,
        span: 100_000,
        snapHz: 100,
      }),
    ).toBe(14_094_600);
  });

  it("formats tooltip and axis frequency labels with precision matching snap and visible span", () => {
    expect(formatTooltipFreqLabel(14_074_123, 1)).toBe("14.074123 MHz");
    expect(formatTooltipFreqLabel(14_074_120, 10)).toBe("14.07412 MHz");
    expect(formatTooltipFreqLabel(14_074_100, 100)).toBe("14.0741 MHz");
    expect(formatTooltipFreqLabel(14_074_500, 500)).toBe("14.0745 MHz");
    expect(formatTooltipFreqLabel(14_074_000, 1000)).toBe("14.074 MHz");

    expect(formatAxisFreqLabel(14_074_000, 50_000)).toBe("14.074 MHz");
    expect(formatAxisFreqLabel(14_074_500, 5_000)).toBe("14.0745 MHz");
    expect(formatAxisFreqLabel(14_074_520, 800)).toBe("14.07452 MHz");
  });
});
