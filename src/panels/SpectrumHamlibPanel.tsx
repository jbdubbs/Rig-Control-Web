import React, { useRef, useEffect, useState, useCallback } from "react";
import { Activity, RefreshCw, Settings, X } from "lucide-react";
import type { Socket } from "socket.io-client";
import PanelChrome from "../components/PanelChrome";
import type { SpectrumData, SpectrumSettings } from "../types";
import { COLORMAPS, COLORMAP_NAMES } from "../utils/spectrumColors";
import { scrollCanvasDown } from "../utils";
import { lsGet, lsSet, drawDbGridLines, themeInkRgba, drawFilledSpectrumLine, paintWaterfallRow } from "../utils/spectrumCanvas";
import { useAutoLevel } from "../hooks/useAutoLevel";
import type { AutoLevelOptions } from "../utils/autoLevel";
import { useWaterfallZoom } from "../hooks/useWaterfallZoom";
import {
  DEFAULT_SNAP_HZ,
  SNAP_OPTIONS,
  cursorToFrequencyHz,
  formatAxisFreqLabel,
  formatTooltipFreqLabel,
  fractionToFullFraction,
  fullFractionToLocalFraction,
  sanitizeSnapHz,
  type HorizontalView,
  type SnapIncrement,
} from "../utils/waterfallZoom";

// The FT-710 wf1 array is 850 bins; only 790 cover the nominal span (395 per half-span),
// with 30 guard bins on each side. 850/790 maps pixel position to true frequency.
const FT710_SPAN_SCALE = 850 / 790;

const DEFAULT_HEIGHT = 200;
const SPECTRUM_RATIO = 0.3;
const FLOOR_DEFAULT_HAMLIB = -80;
const CEILING_DEFAULT_HAMLIB = -40;
const FLOOR_DEFAULT_FT4222 = -100;
const CEILING_DEFAULT_FT4222 = -50;
const FLOOR_DEFAULT_IQ = -80;
const CEILING_DEFAULT_IQ = -20;
const LS_PREFIX = "spectrum-hamlib-";
const TOOLTIP_MAX_WIDTH = 90;

// Keyed by spectrumSettings.source. lsKey suffixes preserve the existing
// localStorage keys for hamlib ("floor"/"ceiling") and ft4222
// ("floor-ft4222"/"ceiling-ft4222") for backward compatibility. autoDefault
// is the out-of-box Auto Floor/Ceiling state for a source with no
// localStorage key yet — see SOURCE_ALGORITHM_OPTIONS below for why hamlib
// is held back.
const SOURCE_DISPLAY_DEFAULTS: Record<SpectrumSettings["source"], { floor: number; ceiling: number; lsKey: string; autoDefault: boolean }> = {
  hamlib: { floor: FLOOR_DEFAULT_HAMLIB, ceiling: CEILING_DEFAULT_HAMLIB, lsKey: "", autoDefault: false },
  ft4222: { floor: FLOOR_DEFAULT_FT4222, ceiling: CEILING_DEFAULT_FT4222, lsKey: "-ft4222", autoDefault: true },
  iq: { floor: FLOOR_DEFAULT_IQ, ceiling: CEILING_DEFAULT_IQ, lsKey: "-iq", autoDefault: true },
};

// Both ft4222 (server/yaesuScope.ts, raw FT-710 SPI stream) and iq
// (server/iqScope.ts, a hand-rolled FFT over independent non-overlapping
// 2048-sample blocks) are single-look/un-averaged periodograms — no
// temporal averaging happens before we see their bins — so both need a
// higher floorPercentile than the p10 default to avoid landing in the tail
// of a single-look power estimate's exponential distribution (see
// autoLevel.ts header comment): p63.2 is the percentile that equals that
// distribution's own mean, i.e. ~0dB bias instead of p10's ~-9.8dB.
// (Earlier reasoning here incorrectly assumed iq benefited from a Web Audio
// AnalyserNode's smoothingTimeConstant averaging — that applies to the
// separate SpectrumAudioPanel component, not this server-side FFT path.)
// hamlib is deliberately left at the p10 default and Auto is off by default
// for it (SOURCE_DISPLAY_DEFAULTS above) — real-hardware validation on
// FT4222 and iq confirmed p63.2 is correct there, but hamlib's minLevel/
// maxLevel come from whatever the radio itself reports over CI-V, which may
// or may not already reflect radio-side detector/sweep averaging depending
// on the model. Needs its own real-hardware validation before enabling —
// do not flip autoDefault or add a floorPercentile override for hamlib
// without it.
const SOURCE_ALGORITHM_OPTIONS: Partial<Record<SpectrumSettings["source"], Partial<AutoLevelOptions>>> = {
  ft4222: { floorPercentile: 63.2 },
  iq: { floorPercentile: 63.2 },
};

const IQ_SAMPLE_RATE_OPTIONS = [48000, 96000, 192000];

interface Props {
  latestSpectrumRef: React.MutableRefObject<SpectrumData | null>;
  waterfallHistoryRef: React.MutableRefObject<number[][]>;
  spectrumSupported: boolean;
  spectrumEnabled: boolean;
  spectrumSettings: SpectrumSettings;
  setSpectrumSettings: React.Dispatch<React.SetStateAction<SpectrumSettings>>;
  socket: Socket | null;
  connected: boolean;
  handleSetFreq: (freq: string) => void;
  isCollapsed: boolean;
  setIsCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  heightPx?: number;
  callsign?: string;
  /** Defaults to "compact". */
  variant?: "compact" | "phone";
}

function SpectrumHamlibPanel({
  latestSpectrumRef,
  waterfallHistoryRef,
  spectrumSupported,
  spectrumEnabled,
  spectrumSettings,
  setSpectrumSettings,
  socket,
  connected,
  handleSetFreq,
  isCollapsed,
  setIsCollapsed,
  heightPx = DEFAULT_HEIGHT,
  callsign = "",
  variant = "compact",
}: Props) {
  const lsKey = useCallback(
    (key: string) => (callsign ? `${callsign.toUpperCase()}:${LS_PREFIX}${key}` : `${LS_PREFIX}${key}`),
    [callsign]
  );
  const spectrumCanvasRef = useRef<HTMLCanvasElement>(null);
  const waterfallCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const animFrameRef = useRef<number>(0);
  const lastDrawnTimestampRef = useRef<number>(0);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [colorMapId, setColorMapId] = useState(() => lsGet(lsKey("colormap"), "classic"));
  const [snapHz, setSnapHz] = useState<SnapIncrement>(() =>
    sanitizeSnapHz(lsGet(lsKey("snapHz"), String(DEFAULT_SNAP_HZ)))
  );
  const snapHzRef = useRef(snapHz);
  snapHzRef.current = snapHz;
  const lastPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const sourceDefaults = SOURCE_DISPLAY_DEFAULTS[spectrumSettings.source];
  const floorDefault = sourceDefaults.floor;
  const ceilingDefault = sourceDefaults.ceiling;

  const autoLevel = useAutoLevel({
    lsKey,
    sourceSuffix: sourceDefaults.lsKey,
    manualFloorDefault: floorDefault,
    manualCeilingDefault: ceilingDefault,
    algorithmOptions: SOURCE_ALGORITHM_OPTIONS[spectrumSettings.source],
    autoFloorDefault: sourceDefaults.autoDefault,
    autoCeilingDefault: sourceDefaults.autoDefault,
  });
  // Keeps the draw loop's closure on the latest sampleFrame/getEffective*
  // without needing floor/ceiling/auto-toggle changes to tear down and
  // rebuild the rAF loop below (that rebuild-on-every-change was the root
  // cause of floor/ceiling edits instantly re-painting the whole waterfall).
  const autoLevelRef = useRef(autoLevel);
  autoLevelRef.current = autoLevel;
  const [tooltip, setTooltip] = useState<{ x: number; y: number; label: string } | null>(null);
  const [cursorLineX, setCursorLineX] = useState<number | null>(null);
  const [yaesuStatus, setYaesuStatus] = useState<{ running: boolean; error: string | null }>({ running: false, error: null });
  const [iqStatus, setIqStatus] = useState<{ running: boolean; error: string | null }>({ running: false, error: null });
  const [iqInputDevices, setIqInputDevices] = useState<{ name: string; altName: string; hostAPIName: string; defaultSampleRate: number }[]>([]);
  const [optimisticSpanIndex, setOptimisticSpanIndex] = useState<number | null>(null);
  const optimisticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!socket) return;
    const handler = (s: { running: boolean; error: string | null }) => setYaesuStatus(s);
    socket.on("yaesu-scope-status", handler);
    return () => { socket.off("yaesu-scope-status", handler); };
  }, [socket]);

  useEffect(() => {
    if (!socket) return;
    const handler = (s: { running: boolean; error: string | null }) => setIqStatus(s);
    socket.on("iq-scope-status", handler);
    return () => { socket.off("iq-scope-status", handler); };
  }, [socket]);

  useEffect(() => {
    if (!socket) return;
    const handler = (data: { inputs: typeof iqInputDevices; outputs: any[] }) => setIqInputDevices(data.inputs ?? []);
    socket.on("audio-devices-list", handler);
    return () => { socket.off("audio-devices-list", handler); };
  }, [socket]);

  const spectrumHeight = Math.floor(heightPx * SPECTRUM_RATIO);
  const waterfallHeight = heightPx - spectrumHeight - 20;

  const computeFreqAtClient = useCallback((clientX: number, rect: DOMRect, currentView: HorizontalView): number | null => {
    const data = latestSpectrumRef.current;
    if (!data || !data.span || !data.centerFreq || rect.width <= 0) return null;
    const x = clientX - rect.left;
    const fraction = x / rect.width;
    const spanScale = data.name === "FT-710" ? FT710_SPAN_SCALE : 1.0;
    return cursorToFrequencyHz({
      fraction,
      view: currentView,
      centerFreq: data.centerFreq,
      span: data.span,
      spanScale,
      snapHz: snapHzRef.current,
    });
  }, [latestSpectrumRef]);

  const updateTooltipAtClient = useCallback((clientX: number, clientY: number, currentView: HorizontalView) => {
    const containerRect = canvasContainerRef.current?.getBoundingClientRect();
    if (!containerRect) { setTooltip(null); setCursorLineX(null); return; }
    const hz = computeFreqAtClient(clientX, containerRect, currentView);
    if (hz === null) { setTooltip(null); setCursorLineX(null); return; }
    const cursorX = clientX - containerRect.left;
    setCursorLineX(cursorX);
    const flipLeft = cursorX + 8 + TOOLTIP_MAX_WIDTH > containerRect.width;
    setTooltip({
      x: flipLeft ? cursorX - TOOLTIP_MAX_WIDTH - 8 : cursorX + 8,
      y: clientY - containerRect.top,
      label: formatTooltipFreqLabel(hz, snapHzRef.current),
    });
  }, [computeFreqAtClient]);

  const canRenderCanvas =
    !isCollapsed &&
    spectrumEnabled &&
    connected &&
    !(spectrumSettings.source === "hamlib" && !spectrumSupported);

  const {
    view,
    viewRef,
    viewDirtyRef,
    isDragging,
    isZoomed,
    resetZoom,
    consumeDidDrag,
  } = useWaterfallZoom({
    containerRef: canvasContainerRef,
    active: canRenderCanvas,
    onViewChange: (nextView) => {
      if (lastPointerRef.current) {
        updateTooltipAtClient(lastPointerRef.current.clientX, lastPointerRef.current.clientY, nextView);
      }
    },
  });

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (consumeDidDrag()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const hz = computeFreqAtClient(e.clientX, rect, viewRef.current);
    if (hz === null) return;
    handleSetFreq(String(hz));
  }, [consumeDidDrag, computeFreqAtClient, viewRef, handleSetFreq]);

  const handleCanvasMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY };
    updateTooltipAtClient(e.clientX, e.clientY, viewRef.current);
  }, [updateTooltipAtClient, viewRef]);

  const handleCanvasMouseLeave = useCallback(() => {
    lastPointerRef.current = null;
    setTooltip(null);
    setCursorLineX(null);
  }, []);

  useEffect(() => {
    if (isCollapsed) return;

    const colorMap = COLORMAPS[colorMapId] ?? COLORMAPS.classic;
    // Tracks whether this effect run has done its one-time full waterfall repaint yet —
    // resets (via effect re-run) whenever a dependency below changes, so switching color
    // maps or resizing the panel shows the complete, correctly-colored history immediately
    // instead of only affecting rows painted from that point forward.
    let wfPainted = false;

    const draw = () => {
      const data = latestSpectrumRef.current;
      const specCanvas = spectrumCanvasRef.current;
      const wfCanvas = waterfallCanvasRef.current;
      if (!specCanvas || !wfCanvas) {
        animFrameRef.current = requestAnimationFrame(draw);
        return;
      }

      const w = specCanvas.width;

      if (!data || data.amplitudes.length === 0 || !connected || !spectrumEnabled) {
        animFrameRef.current = requestAnimationFrame(draw);
        return;
      }

      const isNewFrame = data.timestamp !== lastDrawnTimestampRef.current;
      const viewDirty = viewDirtyRef.current;
      if (!isNewFrame && !viewDirty) {
        animFrameRef.current = requestAnimationFrame(draw);
        return;
      }
      lastDrawnTimestampRef.current = data.timestamp;
      if (viewDirty) {
        viewDirtyRef.current = false;
        wfPainted = false;
      }

      const { start: viewStart, span: viewSpan } = viewRef.current;
      const ampRange = data.maxLevel - data.minLevel || 1;

      const dbValues = new Float32Array(data.amplitudes.length);
      for (let i = 0; i < data.amplitudes.length; i++) {
        dbValues[i] = data.minLevel + (data.amplitudes[i] / 255) * ampRange;
      }
      if (isNewFrame) {
        autoLevelRef.current.sampleFrame(dbValues, performance.now());
      }
      const effFloor = autoLevelRef.current.getEffectiveFloor();
      const effCeiling = autoLevelRef.current.getEffectiveCeiling();

      // --- Spectrum line ---
      const sCtx = specCanvas.getContext("2d");
      if (sCtx) {
        const sh = specCanvas.height;
        sCtx.clearRect(0, 0, w, sh);

        drawDbGridLines(sCtx, w, sh, effFloor, effCeiling);

        const n = data.amplitudes.length;
        const iMin = Math.max(0, Math.floor(viewStart * n) - 1);
        const iMax = Math.min(n - 1, Math.ceil((viewStart + viewSpan) * n) + 1);
        const count = iMax - iMin + 1;
        drawFilledSpectrumLine(
          sCtx, w, sh, count,
          k => (((iMin + k) / n - viewStart) / viewSpan) * w,
          k => dbValues[iMin + k],
          effFloor, effCeiling,
          "#22c55e", "rgba(34,197,94,0.25)"
        );

        // Center frequency marker line
        const centerFrac = fullFractionToLocalFraction(viewRef.current, 0.5);
        if (centerFrac >= 0 && centerFrac <= 1) {
          const cx = centerFrac * w;
          sCtx.save();
          sCtx.strokeStyle = themeInkRgba(0.45);
          sCtx.lineWidth = 1;
          sCtx.setLineDash([4, 4]);
          sCtx.beginPath();
          sCtx.moveTo(cx, 0);
          sCtx.lineTo(cx, sh);
          sCtx.stroke();
          sCtx.restore();
        }
      }

      // --- Waterfall ---
      // The center-frequency marker is a CSS overlay (see canvasContainerRef JSX below), not
      // drawn on this canvas — baking it into the pixel data would smear down through history
      // every time the image is scrolled below.
      const wfCtx = wfCanvas.getContext("2d");
      if (wfCtx) {
        const wh = wfCanvas.height;
        const lines = waterfallHistoryRef.current;

        const toDb = (raw: number) => data.minLevel + (raw / 255) * ampRange;

        if (!wfPainted) {
          // One-time full repaint for this effect run — a fresh mount, colorMapId change,
          // zoom/pan update, or panel resize should show the complete, correctly-colored history
          // immediately.
          const visibleLines = Math.min(lines.length, wh);
          const imageData = wfCtx.createImageData(w, wh);
          const buf32 = new Uint32Array(imageData.data.buffer);

          for (let row = 0; row < visibleLines; row++) {
            const line = lines[row];
            paintWaterfallRow(buf32.subarray(row * w, row * w + w), line, line.length, w, toDb, effFloor, effCeiling, colorMap, viewStart, viewSpan);
          }

          wfCtx.putImageData(imageData, 0, 0);
          wfPainted = true;
        } else {
          // Steady state: scroll the existing image down one row and paint only the newest
          // row — O(width) instead of rebuilding the full width*height ImageData every frame.
          const newest = lines[0];
          const rowBuf = new Uint32Array(w);
          paintWaterfallRow(rowBuf, newest, newest.length, w, toDb, effFloor, effCeiling, colorMap, viewStart, viewSpan);
          scrollCanvasDown(wfCtx, w, wh, rowBuf);
        }
      }

      animFrameRef.current = requestAnimationFrame(draw);
    };

    animFrameRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(animFrameRef.current);
  }, [isCollapsed, colorMapId, connected, spectrumEnabled, latestSpectrumRef, waterfallHistoryRef, spectrumHeight, waterfallHeight, viewRef, viewDirtyRef]);

  const freqAxisContent = (() => {
    const data = latestSpectrumRef.current;
    if (!data || !data.span || !data.centerFreq) return null;
    const ticks = 5;
    const scale = data.name === "FT-710" ? FT710_SPAN_SCALE : 1.0;
    const visibleSpanHz = data.span * scale * view.span;
    return (
      <div className="relative h-6 select-none">
        {Array.from({ length: ticks }, (_, i) => {
          const frac = i / (ticks - 1);
          const fullFrac = fractionToFullFraction(view, frac);
          const hz = data.centerFreq + (fullFrac - 0.5) * data.span * scale;
          const isCenter = Math.abs(fullFrac - 0.5) < 0.005;
          return (
            <span
              key={i}
              className={`absolute -translate-x-1/2 ${isCenter ? "text-[0.625rem] font-bold text-gray-200" : "text-[0.5rem] text-gray-400"}`}
              style={{ left: `${frac * 100}%` }}
            >
              {formatAxisFreqLabel(hz, visibleSpanHz)}
            </span>
          );
        })}
      </div>
    );
  })();

  const headerActions = (
    <div className="flex items-center gap-1">
      {isZoomed && (
        <button
          onClick={e => { e.stopPropagation(); resetZoom(); }}
          className="px-1.5 py-0.5 rounded text-[0.5625rem] font-bold font-mono text-amber-400 hover:bg-amber-400/10 transition-colors"
          title="Reset waterfall zoom"
          data-testid="spectrum-hamlib-zoom-reset"
        >
          {(1 / view.span).toFixed(1)}×
        </button>
      )}
      <button
        onClick={e => { e.stopPropagation(); setIsSettingsOpen(true); }}
        className="p-1 rounded hover:bg-ink/10 text-gray-400 hover:text-gray-200 transition-colors mr-1"
        title="Spectrum scope settings"
      >
        <Settings size={13} />
      </button>
    </div>
  );

  const settingsModal = isSettingsOpen && (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
      onClick={() => setIsSettingsOpen(false)}
    >
      <div
        className="bg-panel w-full max-w-sm rounded-2xl border border-line shadow-2xl overflow-hidden mt-16"
        onClick={e => e.stopPropagation()}
      >
        <div className="p-5 border-b border-line flex items-center justify-between bg-panel-2">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-500/10 rounded-lg text-emerald-400">
              <Activity size={18} />
            </div>
            <h2 className="text-sm font-bold tracking-tight uppercase italic">Spectrum Settings</h2>
          </div>
          <button
            onClick={() => setIsSettingsOpen(false)}
            className="p-2 hover:bg-line rounded-xl text-muted transition-all"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Source selector */}
          <div className="space-y-2">
            <label className="text-[0.625rem] uppercase text-muted font-bold">Spectrum Source</label>
            <div className="grid grid-cols-3 gap-1 bg-app rounded-lg p-1 border border-line">
              {(["hamlib", "ft4222", "iq"] as const).map(src => (
                <button
                  key={src}
                  onClick={() => {
                    const next = { ...spectrumSettings, source: src };
                    setSpectrumSettings(next);
                    socket?.emit("save-settings", { spectrumSettings: next });
                  }}
                  className={`py-1.5 px-2 rounded text-[0.625rem] font-semibold transition-colors ${
                    spectrumSettings.source === src
                      ? "bg-emerald-600 text-white"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  {src === "hamlib" ? "Hamlib UDP" : src === "ft4222" ? "FT-710 via USB" : "Audio I/Q"}
                </button>
              ))}
            </div>
          </div>

          {/* Enable / disable */}
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-semibold text-ink">Enable Spectrum Scope</div>
              <div className="text-[0.625rem] text-muted mt-0.5">
                {spectrumSettings.source === "hamlib"
                  ? "Receives spectrum data via rigctld UDP multicast"
                  : spectrumSettings.source === "ft4222"
                  ? "Reads spectrum via FT4222 USB-SPI bridge"
                  : "Captures a stereo I/Q signal via a USB audio interface"}
              </div>
            </div>
            <button
              onClick={() => {
                const next = { ...spectrumSettings, enabled: !spectrumSettings.enabled };
                setSpectrumSettings(next);
                socket?.emit("save-settings", { spectrumSettings: next });
              }}
              className={`w-10 h-5 rounded-full transition-colors relative ${spectrumSettings.enabled ? "bg-emerald-500" : "bg-line"}`}
            >
              <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${spectrumSettings.enabled ? "left-5.5" : "left-0.5"}`} />
            </button>
          </div>

          {/* Hamlib: multicast config */}
          {spectrumSettings.source === "hamlib" && spectrumSettings.enabled && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <label className="text-xs text-ink shrink-0">Multicast Address</label>
                <input
                  type="text"
                  value={spectrumSettings.multicastAddr}
                  onChange={e => setSpectrumSettings(prev => ({ ...prev, multicastAddr: e.target.value }))}
                  onBlur={() => socket?.emit("save-settings", { spectrumSettings })}
                  className="bg-app border border-line rounded-lg px-3 py-2 text-xs text-ink w-36 focus:outline-none focus:border-emerald-500 transition-all"
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <label className="text-xs text-ink shrink-0">Multicast Port</label>
                <input
                  type="number"
                  value={spectrumSettings.multicastPort}
                  onChange={e => setSpectrumSettings(prev => ({ ...prev, multicastPort: Number(e.target.value) }))}
                  onBlur={() => socket?.emit("save-settings", { spectrumSettings })}
                  className="bg-app border border-line rounded-lg px-3 py-2 text-xs text-ink w-24 focus:outline-none focus:border-emerald-500 transition-all"
                />
              </div>
            </div>
          )}

          {/* FT4222: status indicator + span control */}
          {spectrumSettings.source === "ft4222" && spectrumSettings.enabled && (
            <div className="rounded-lg bg-panel-2 border border-line p-3 space-y-1">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${yaesuStatus.running ? "bg-emerald-400" : "bg-gray-600"}`} />
                <span className="text-xs text-ink">
                  {yaesuStatus.running ? "Reader running" : "Reader stopped"}
                </span>
              </div>
              {yaesuStatus.error && (
                <div className="text-[0.625rem] text-red-400 leading-relaxed mt-1">{yaesuStatus.error}</div>
              )}
            </div>
          )}

          {/* FT4222: span selector */}
          {spectrumSettings.source === "ft4222" && (() => {
            const SPAN_OPTIONS = [
              { index: 0, label: "1 kHz" },
              { index: 1, label: "2 kHz" },
              { index: 2, label: "5 kHz" },
              { index: 3, label: "10 kHz" },
              { index: 4, label: "20 kHz" },
              { index: 5, label: "50 kHz" },
              { index: 6, label: "100 kHz" },
              { index: 7, label: "200 kHz" },
              { index: 8, label: "500 kHz" },
              { index: 9, label: "1 MHz" },
            ];
            const SPAN_HZ_TABLE = [1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];
            const liveSpanHz = latestSpectrumRef.current?.span ?? null;
            const liveSpanIndex = liveSpanHz !== null ? SPAN_HZ_TABLE.indexOf(liveSpanHz) : -1;
            const displayedSpanIndex = optimisticSpanIndex !== null
              ? optimisticSpanIndex
              : liveSpanIndex >= 0
                ? liveSpanIndex
                : spectrumSettings.ft4222SpanIndex;
            return (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[0.625rem] uppercase text-muted font-bold">Scope Span</label>
                  {liveSpanHz !== null && (
                    <span className="text-[0.625rem] text-emerald-400 font-mono">
                      Live: {liveSpanHz >= 1_000_000 ? `${liveSpanHz / 1_000_000} MHz` : `${liveSpanHz / 1000} kHz`}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {SPAN_OPTIONS.map(({ index, label }) => (
                    <button
                      key={index}
                      onClick={() => {
                        const next = { ...spectrumSettings, ft4222SpanIndex: index };
                        setSpectrumSettings(next);
                        socket?.emit("save-settings", { spectrumSettings: next });
                        socket?.emit("set-ft710-span", index);
                        if (optimisticTimerRef.current !== null) clearTimeout(optimisticTimerRef.current);
                        setOptimisticSpanIndex(index);
                        optimisticTimerRef.current = setTimeout(() => {
                          setOptimisticSpanIndex(null);
                          optimisticTimerRef.current = null;
                        }, 2000);
                      }}
                      className={`py-1.5 px-1 rounded text-[0.5625rem] font-semibold transition-colors ${
                        displayedSpanIndex === index
                          ? "bg-emerald-600 text-white"
                          : "bg-app border border-line text-muted hover:text-ink"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* I/Q: status indicator */}
          {spectrumSettings.source === "iq" && spectrumSettings.enabled && (
            <div className="rounded-lg bg-panel-2 border border-line p-3 space-y-1">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${iqStatus.running ? "bg-emerald-400" : "bg-gray-600"}`} />
                <span className="text-xs text-ink">
                  {iqStatus.running ? "Capture running" : "Capture stopped"}
                </span>
              </div>
              {iqStatus.error && (
                <div className="text-[0.625rem] text-red-400 leading-relaxed mt-1">{iqStatus.error}</div>
              )}
            </div>
          )}

          {/* I/Q: device, sample rate, swap */}
          {spectrumSettings.source === "iq" && (
            <div className="space-y-3">
              <div className="space-y-2">
                <label className="text-[0.625rem] uppercase text-muted font-bold">Capture Device</label>
                <select
                  value={spectrumSettings.iqAudioDevice}
                  onFocus={() => socket?.emit("get-audio-devices")}
                  onChange={e => {
                    const next = { ...spectrumSettings, iqAudioDevice: e.target.value };
                    setSpectrumSettings(next);
                    socket?.emit("save-settings", { spectrumSettings: next });
                  }}
                  className="w-full bg-app border border-line rounded-lg px-3 py-2 text-xs text-ink focus:outline-none focus:border-emerald-500 transition-all"
                >
                  <option value="">Select capture device</option>
                  {iqInputDevices.map(d => {
                    const value = JSON.stringify({ name: d.name, hostAPIName: d.hostAPIName });
                    const rateK = d.defaultSampleRate / 1000;
                    const rate = d.defaultSampleRate ? `${rateK === Math.floor(rateK) ? rateK : rateK.toFixed(1)}k` : "";
                    const label = `${d.name}${d.hostAPIName || rate ? ` [${[d.hostAPIName, rate].filter(Boolean).join(", ")}]` : ""}`;
                    return <option key={d.altName} value={value}>{label}</option>;
                  })}
                </select>
              </div>

              <div className="space-y-2">
                <label className="text-[0.625rem] uppercase text-muted font-bold">Sample Rate (Span)</label>
                <div className="grid grid-cols-3 gap-1">
                  {IQ_SAMPLE_RATE_OPTIONS.map(rate => (
                    <button
                      key={rate}
                      onClick={() => {
                        const next = { ...spectrumSettings, iqSampleRate: rate };
                        setSpectrumSettings(next);
                        socket?.emit("save-settings", { spectrumSettings: next });
                      }}
                      className={`py-1.5 px-1 rounded text-[0.5625rem] font-semibold transition-colors ${
                        spectrumSettings.iqSampleRate === rate
                          ? "bg-emerald-600 text-white"
                          : "bg-app border border-line text-muted hover:text-ink"
                      }`}
                    >
                      {rate / 1000} kHz
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-ink">Swap I/Q</div>
                  <div className="text-[0.625rem] text-muted mt-0.5">Fixes a mirrored/reversed-sideband display</div>
                </div>
                <button
                  onClick={() => {
                    const next = { ...spectrumSettings, iqSwapChannels: !spectrumSettings.iqSwapChannels };
                    setSpectrumSettings(next);
                    socket?.emit("save-settings", { spectrumSettings: next });
                  }}
                  className={`w-10 h-5 rounded-full transition-colors relative ${spectrumSettings.iqSwapChannels ? "bg-emerald-500" : "bg-line"}`}
                >
                  <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${spectrumSettings.iqSwapChannels ? "left-5.5" : "left-0.5"}`} />
                </button>
              </div>
            </div>
          )}

          {/* Color map */}
          <div className="space-y-2">
            <label className="text-[0.625rem] uppercase text-muted font-bold">Color Map</label>
            <select
              value={colorMapId}
              onChange={e => { setColorMapId(e.target.value); lsSet(lsKey("colormap"), e.target.value); }}
              className="w-full bg-app border border-line rounded-lg px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 transition-all"
            >
              {COLORMAP_NAMES.map(cm => (
                <option key={cm.id} value={cm.id}>{cm.label}</option>
              ))}
            </select>
          </div>

          {/* Click-to-tune snap */}
          <div className="space-y-2">
            <label htmlFor="spectrum-hamlib-snap" className="text-[0.625rem] uppercase text-muted font-bold">
              Click-to-Tune Snap
            </label>
            <select
              id="spectrum-hamlib-snap"
              data-testid="spectrum-snap-select"
              value={snapHz}
              onChange={e => {
                const val = sanitizeSnapHz(Number(e.target.value));
                setSnapHz(val);
                lsSet(lsKey("snapHz"), String(val));
              }}
              className="w-full bg-app border border-line rounded-lg px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 transition-all"
            >
              {SNAP_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>

          {/* Floor */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[0.625rem] uppercase text-muted font-bold">Noise Floor</label>
              <span className="text-xs font-mono text-muted">
                {autoLevel.autoFloor ? `${Math.round(autoLevel.displayFloor)} dBm (auto)` : `${autoLevel.floor} dBm`}
              </span>
            </div>
            <input
              type="range" min={-160} max={-10} step={5}
              value={autoLevel.autoFloor ? Math.round(autoLevel.displayFloor) : autoLevel.floor}
              disabled={autoLevel.autoFloor}
              onChange={e => autoLevel.setFloor(Number(e.target.value))}
              className="w-full accent-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
            />
            <label className="flex items-center gap-2 text-[0.625rem] text-muted">
              <input
                type="checkbox"
                checked={autoLevel.autoFloor}
                onChange={e => autoLevel.setAutoFloor(e.target.checked)}
              />
              Auto Floor
            </label>
          </div>

          {/* Ceiling */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[0.625rem] uppercase text-muted font-bold">Ceiling</label>
              <span className="text-xs font-mono text-muted">
                {autoLevel.autoCeiling ? `${Math.round(autoLevel.displayCeiling)} dBm (auto)` : `${autoLevel.ceiling} dBm`}
              </span>
            </div>
            <input
              type="range" min={-100} max={50} step={5}
              value={autoLevel.autoCeiling ? Math.round(autoLevel.displayCeiling) : autoLevel.ceiling}
              disabled={autoLevel.autoCeiling}
              onChange={e => autoLevel.setCeiling(Number(e.target.value))}
              className="w-full accent-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
            />
            <label className="flex items-center gap-2 text-[0.625rem] text-muted">
              <input
                type="checkbox"
                checked={autoLevel.autoCeiling}
                onChange={e => autoLevel.setAutoCeiling(e.target.checked)}
              />
              Auto Ceiling
            </label>
          </div>

          <button
            onClick={() => autoLevel.resetAutoScale()}
            disabled={!autoLevel.autoFloor && !autoLevel.autoCeiling}
            className="flex items-center gap-1.5 text-[0.625rem] text-muted hover:text-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="Clear tracked auto-scale estimates and re-converge from scratch"
          >
            <RefreshCw size={11} /> Reset Auto-Scale
          </button>

          {/* Requirements */}
          <div className="rounded-lg bg-panel-2 border border-line p-3 text-[0.625rem] text-muted space-y-1 leading-relaxed">
            <div className="font-semibold text-muted-2">Requirements</div>
            {spectrumSettings.source === "hamlib" ? (
              <>
                <div>• Radio with CI-V spectrum scope: IC-7300, IC-7610, IC-705, IC-9700</div>
                <div>• Serial speed must be 115200 baud for spectrum data</div>
                <div>• CI-V Transceive must remain OFF on the radio</div>
                <div>• CI-V USB Echo must be ON in radio settings</div>
              </>
            ) : spectrumSettings.source === "ft4222" ? (
              <>
                <div>• Yaesu FT-710 connected via USB</div>
                <div>• Linux/macOS: uses system libusb-1.0 automatically (no proprietary driver required); Windows: FTDI ftd2xx.dll + LibFT4222-64.dll</div>
                <div>• <a href="https://github.com/jbdubbs/Rig-Control-Web/wiki/Spectrum-Scope-FT-710" target="_blank" rel="noreferrer" className="text-emerald-400 underline hover:text-emerald-300">See wiki for setup instructions</a></div>
              </>
            ) : (
              <>
                <div>• A radio with a baseband I/Q output (tested: Xiegu G90) wired to a stereo USB audio interface's Line-In — never Mic-In, which can carry bias voltage that may stress the radio's low-level output</div>
                <div>• The displayed span equals the selected sample rate, but a radio's real usable I/Q bandwidth is fixed by its own hardware — sampling faster doesn't create more real spectrum, only more headroom against aliasing</div>
                <div>• If the displayed spectrum is mirrored (a signal appears on the wrong side of center), toggle Swap I/Q</div>
                <div>• <a href="https://github.com/jbdubbs/Rig-Control-Web/wiki/Spectrum-Scope-Audio-IQ" target="_blank" rel="noreferrer" className="text-emerald-400 underline hover:text-emerald-300">See wiki for setup instructions</a></div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  const renderBody = () => {
    if (!spectrumEnabled) {
      return (
        <div className="flex items-center justify-center h-24 text-gray-400 text-xs">
          Spectrum Scope is disabled. Enable it in the panel settings.
        </div>
      );
    }
    if (spectrumSettings.source === "hamlib" && !spectrumSupported && connected) {
      return (
        <div className="flex items-center justify-center h-24 text-gray-400 text-xs">
          This radio does not report spectrum data via Hamlib.
        </div>
      );
    }
    if (!connected) {
      return (
        <div className="flex items-center justify-center h-24 text-gray-400 text-xs">
          Not connected to rig.
        </div>
      );
    }
    const canvasProps = {
      onClick: handleCanvasClick,
      onMouseMove: handleCanvasMouseMove,
      onMouseLeave: handleCanvasMouseLeave,
      style: { cursor: isDragging ? "grabbing" : "crosshair" } as React.CSSProperties,
    };
    const centerFrac = fullFractionToLocalFraction(view, 0.5);
    return (
      <div ref={canvasContainerRef} className="flex flex-col gap-0 relative select-none">
        {cursorLineX !== null && (
          <div
            className="pointer-events-none absolute top-0 z-10 w-px bg-ink/30"
            style={{ left: cursorLineX, height: spectrumHeight + waterfallHeight }}
          />
        )}
        {/* Waterfall center-frequency marker — a CSS overlay rather than canvas-drawn, so the
            incremental scroll-and-shift optimization in the drawing effect above never bakes
            it into the waterfall's pixel history (it would otherwise smear down every frame). */}
        {centerFrac >= 0 && centerFrac <= 1 && (
          <div
            className="pointer-events-none absolute z-10 w-0 border-l border-dashed border-ink/35"
            style={{ left: `${centerFrac * 100}%`, top: spectrumHeight, height: waterfallHeight }}
          />
        )}
        {tooltip && (
          <div
            className="pointer-events-none absolute z-10 px-1.5 py-0.5 rounded border border-line bg-panel/90 text-[0.6rem] text-emerald-300 whitespace-nowrap"
            style={{ left: tooltip.x + 8, top: tooltip.y - 18 }}
          >
            {tooltip.label}
          </div>
        )}
        <canvas
          ref={spectrumCanvasRef}
          width={600}
          height={spectrumHeight}
          className="w-full"
          style={{ ...canvasProps.style, height: spectrumHeight }}
          onClick={canvasProps.onClick}
          onMouseMove={canvasProps.onMouseMove}
          onMouseLeave={canvasProps.onMouseLeave}
        />
        <canvas
          ref={waterfallCanvasRef}
          width={600}
          height={waterfallHeight}
          className="w-full"
          style={{ ...canvasProps.style, height: waterfallHeight }}
          onClick={canvasProps.onClick}
          onMouseMove={canvasProps.onMouseMove}
          onMouseLeave={canvasProps.onMouseLeave}
        />
        {freqAxisContent}
      </div>
    );
  };

  return (
    <>
      {settingsModal}
      <PanelChrome
        title="Spectrum Scope"
        icon={<Activity size={12} />}
        isCollapsed={isCollapsed}
        setIsCollapsed={setIsCollapsed}
        headerActions={headerActions}
        headerSize={variant === "phone" ? "md" : "sm"}
        bodyClassName="p-0"
      >
        {renderBody()}
      </PanelChrome>
    </>
  );
}

// None of this panel's props depend on the polled status/history objects (its own live
// spectrum data flows through latestSpectrumRef, drawn via a separate rAF loop, not React
// props) — memoizing avoids re-rendering it on every 2s rig-status tick.
export default React.memo(SpectrumHamlibPanel);
