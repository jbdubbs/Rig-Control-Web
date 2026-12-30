export interface HorizontalView {
  /** Normalized left edge in [0, 1). */
  start: number;
  /** Normalized visible fraction in (0, 1]; 1 = 1x (full span), 0.5 = 2x zoom. */
  span: number;
}

export const IDENTITY_VIEW: HorizontalView = { start: 0, span: 1 };
export const MIN_WATERFALL_ZOOM = 1;
export const MAX_WATERFALL_ZOOM = 32;
export const WATERFALL_ZOOM_FACTOR = 1.2;

export type SnapIncrement = 1 | 10 | 100 | 500 | 1000;

export const DEFAULT_SNAP_HZ: SnapIncrement = 100;

export const SNAP_OPTIONS: { value: SnapIncrement; label: string }[] = [
  { value: 1, label: "Off (1 Hz)" },
  { value: 10, label: "10 Hz" },
  { value: 100, label: "100 Hz" },
  { value: 500, label: "500 Hz" },
  { value: 1000, label: "1 kHz" },
];

const VALID_SNAPS = new Set<number>(SNAP_OPTIONS.map(o => o.value));

export function sanitizeSnapHz(raw: unknown): SnapIncrement {
  const n = typeof raw === "number" ? raw : Number(raw);
  return VALID_SNAPS.has(n) ? (n as SnapIncrement) : DEFAULT_SNAP_HZ;
}

export function clampHorizontalView(start: number, span: number): HorizontalView {
  const minSpan = 1 / MAX_WATERFALL_ZOOM;
  if (!Number.isFinite(span)) return IDENTITY_VIEW;
  const clampedSpan = Math.min(1, Math.max(minSpan, span));
  if (clampedSpan >= 1 - 1e-6) return IDENTITY_VIEW;
  const safeStart = Number.isFinite(start) ? start : 0;
  const clampedStart = Math.min(1 - clampedSpan, Math.max(0, safeStart));
  return { start: clampedStart, span: clampedSpan };
}

/**
 * Zooms in or out while keeping the normalized point under `cursorFrac` (0..1)
 * stationary, clamping cleanly to [0, 1].
 */
export function zoomHorizontalViewAt(
  view: HorizontalView,
  cursorFrac: number,
  zoomIn: boolean,
  factor: number = WATERFALL_ZOOM_FACTOR,
): HorizontalView {
  const frac = Math.min(1, Math.max(0, cursorFrac));
  const anchor = view.start + frac * view.span;
  const scale = zoomIn ? 1 / factor : factor;
  const rawNextSpan = view.span * scale;
  if (!zoomIn && rawNextSpan >= 0.99) return IDENTITY_VIEW;
  const clampedSpan = Math.min(1, Math.max(1 / MAX_WATERFALL_ZOOM, rawNextSpan));
  const nextStart = anchor - frac * clampedSpan;
  return clampHorizontalView(nextStart, clampedSpan);
}

/**
 * Zooms by an explicit scale ratio (e.g. pinch-to-zoom `prevDist / nextDist`
 * inverted as `d / prevD`, where ratio > 1 means zoom in).
 */
export function zoomHorizontalViewByRatio(
  view: HorizontalView,
  cursorFrac: number,
  zoomRatio: number,
): HorizontalView {
  if (!Number.isFinite(zoomRatio) || zoomRatio <= 0) return view;
  const frac = Math.min(1, Math.max(0, cursorFrac));
  const anchor = view.start + frac * view.span;
  const rawNextSpan = view.span / zoomRatio;
  if (zoomRatio < 1 && rawNextSpan >= 0.99) return IDENTITY_VIEW;
  const clampedSpan = Math.min(1, Math.max(1 / MAX_WATERFALL_ZOOM, rawNextSpan));
  const nextStart = anchor - frac * clampedSpan;
  return clampHorizontalView(nextStart, clampedSpan);
}

export function panHorizontalView(
  startAtDragBegin: number,
  span: number,
  deltaXPx: number,
  widthPx: number,
): HorizontalView {
  if (widthPx <= 0 || span >= 1) return clampHorizontalView(startAtDragBegin, span);
  const deltaFrac = (deltaXPx / widthPx) * span;
  return clampHorizontalView(startAtDragBegin - deltaFrac, span);
}

export function fractionToFullFraction(view: HorizontalView, localFrac: number): number {
  const clamped = Math.min(1, Math.max(0, localFrac));
  return view.start + clamped * view.span;
}

export function fullFractionToLocalFraction(view: HorizontalView, fullFrac: number): number {
  return (fullFrac - view.start) / view.span;
}

export function snapFrequencyHz(rawHz: number, snapHz: SnapIncrement): number {
  return snapHz > 1 ? Math.round(rawHz / snapHz) * snapHz : Math.round(rawHz);
}

export function cursorToFrequencyHz(opts: {
  fraction: number;
  view: HorizontalView;
  centerFreq: number;
  span: number;
  spanScale?: number;
  snapHz: SnapIncrement;
}): number {
  const fullFrac = fractionToFullFraction(opts.view, opts.fraction);
  const rawHz = opts.centerFreq + (fullFrac - 0.5) * opts.span * (opts.spanScale ?? 1);
  return snapFrequencyHz(rawHz, opts.snapHz);
}

export function formatTooltipFreqLabel(hz: number, snapHz: SnapIncrement): string {
  if (hz >= 1_000_000) {
    const decimals = snapHz === 1 ? 6 : snapHz === 10 ? 5 : snapHz === 1000 ? 3 : 4;
    return `${(hz / 1_000_000).toFixed(decimals)} MHz`;
  }
  if (hz >= 1_000) {
    const decimals = snapHz === 1 ? 3 : snapHz === 1000 ? 0 : 2;
    return `${(hz / 1_000).toFixed(decimals)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

export function formatAxisFreqLabel(hz: number, visibleSpanHz: number): string {
  if (hz >= 1_000_000) {
    const decimals = visibleSpanHz <= 1_000 ? 5 : visibleSpanHz <= 10_000 ? 4 : 3;
    return `${(hz / 1_000_000).toFixed(decimals)} MHz`;
  }
  if (hz >= 1_000) {
    const decimals = visibleSpanHz <= 1_000 ? 2 : 1;
    return `${(hz / 1_000).toFixed(decimals)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}
