import React, { useEffect, useRef, useState } from "react";
import { cn } from "../utils";
import type { NbCapabilities, NrCapabilities, RfPowerCapabilities, RfLevelCapabilities, RigExtraCapabilities, RigStatus, CapabilityRange } from "../types";
import { visibleLevels, formatLevelValue, formatCtcss, type LevelDef, type VisibilityOverrides } from "../utils/controlsRegistry";

// Slider for a configurable level or RIT/XIT offset (#134). Owns its drag state and the same 1 s
// commit debounce the built-in sliders use, so adding levels doesn't grow useRigControl.
function ExtraLevelSlider({ def, range, value, connected, wrapperClass, sliderClass, onCommit }: {
  def: LevelDef;
  range: CapabilityRange;
  value: number | undefined;
  connected: boolean;
  wrapperClass: string;
  sliderClass: string;
  onCommit: (v: number) => void;
}) {
  const [local, setLocal] = useState(value ?? range.min);
  const dragging = useRef(false);
  const testKey = def.key.toLowerCase();

  // Follow the rig's value unless the user is mid-drag.
  useEffect(() => {
    if (!dragging.current && value !== undefined) setLocal(value);
  }, [value]);

  useEffect(() => {
    if (!dragging.current) return;
    const timer = setTimeout(() => { onCommit(local); dragging.current = false; }, 1000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local]);

  return (
    <div className={wrapperClass} data-testid={`rflevels-${testKey}-row`}>
      <div className="flex justify-between items-center">
        <span className="text-xs uppercase text-muted">{def.label}</span>
        <span className="flex items-center gap-2">
          <span className="text-sm text-emerald-500 font-bold" data-testid={`rflevels-${testKey}-value`}>{formatLevelValue(def.unit, local)}</span>
          {def.kind === "offset" && (
            <button
              type="button"
              disabled={!connected}
              onClick={() => { dragging.current = false; setLocal(0); onCommit(0); }}
              data-testid={`rflevels-${testKey}-zero`}
              className={cn("px-1.5 py-0.5 text-[0.625rem] uppercase rounded border border-line text-muted hover:text-ink hover:border-line-strong", !connected && "opacity-50 cursor-not-allowed")}
            >
              Zero
            </button>
          )}
        </span>
      </div>
      <input
        type="range"
        min={range.min} max={range.max} step={range.step}
        value={local}
        disabled={!connected}
        onChange={(e) => { dragging.current = true; setLocal(parseFloat(e.target.value)); }}
        data-testid={`rflevels-${testKey}-slider`}
        className={cn(`w-full accent-emerald-500 ${sliderClass} bg-app rounded-lg appearance-none cursor-pointer`, !connected && "opacity-50 cursor-not-allowed")}
      />
    </div>
  );
}

export interface RfLevelsPanelProps {
  variant: "phone" | "compact";
  connected: boolean;
  localRFPower: number;
  setLocalRFPower: (v: number) => void;
  rfPowerCapabilities: RfPowerCapabilities;
  isDraggingRF: React.MutableRefObject<boolean>;
  localRFLevel: number;
  setLocalRFLevel: (v: number) => void;
  rfLevelCapabilities: RfLevelCapabilities;
  isDraggingRFLevel: React.MutableRefObject<boolean>;
  localNRLevel: number;
  setLocalNRLevel: (v: number) => void;
  nrCapabilities: NrCapabilities;
  isDraggingNR: React.MutableRefObject<boolean>;
  localNBLevel: number;
  setLocalNBLevel: (v: number) => void;
  nbCapabilities: NbCapabilities;
  isDraggingNB: React.MutableRefObject<boolean>;
  /** Configurable levels, offsets and tone (#134). */
  status: RigStatus;
  rigExtraCapabilities: RigExtraCapabilities;
  /** The user's show/hide choices for this layout's sliders. */
  visibilityOverrides: VisibilityOverrides;
  handleSetLevel: (level: string, val: number) => void;
}

export default function RfLevelsPanel({
  variant,
  connected,
  localRFPower,
  setLocalRFPower,
  rfPowerCapabilities,
  isDraggingRF,
  localRFLevel,
  setLocalRFLevel,
  rfLevelCapabilities,
  isDraggingRFLevel,
  localNRLevel,
  setLocalNRLevel,
  nrCapabilities,
  isDraggingNR,
  localNBLevel,
  setLocalNBLevel,
  nbCapabilities,
  isDraggingNB,
  status,
  rigExtraCapabilities,
  visibilityOverrides,
  handleSetLevel,
}: RfLevelsPanelProps) {
  const isPhone = variant === "phone";
  const sliderH = isPhone ? "h-2" : "h-1";
  const wrapperClass = isPhone ? "space-y-1.5" : "mt-3";
  // Built-in sliders are shown unless the user hid them; their own capability checks still apply.
  const showBuiltin = (key: string) => visibilityOverrides[key] !== false;

  const sliders = (
    <>
      {/* RF Power */}
      {showBuiltin("rfpower") && <div className={isPhone ? "space-y-1.5" : ""}>
          <div className="flex justify-between items-center">
            <span className="text-xs uppercase text-muted">RF Power</span>
            <span className="text-sm text-emerald-500 font-bold">{Math.round(localRFPower * 100)}%</span>
          </div>
          <input
            type="range"
            min={rfPowerCapabilities.range.min * 100}
            max={rfPowerCapabilities.range.max * 100}
            step={rfPowerCapabilities.range.step * 100}
            value={localRFPower * 100}
            disabled={!connected}
            onChange={(e) => { isDraggingRF.current = true; setLocalRFPower(parseFloat(e.target.value) / 100); }}
            data-testid="rflevels-rfpower-slider"
            className={cn(`w-full accent-emerald-500 ${sliderH} bg-app rounded-lg appearance-none cursor-pointer`, !connected && "opacity-50 cursor-not-allowed")}
          />
        </div>}

      {/* RF Level — only shown when the rig's dump_caps actually lists RF as a level (distinct from RF as an on/off func) */}
      {rfLevelCapabilities.supported && showBuiltin("rflevel") && (
        <div className={isPhone ? "space-y-1.5" : "mt-3"}>
            <div className="flex justify-between items-center">
              <span className="text-xs uppercase text-muted">RF Level</span>
              <span className="text-sm text-emerald-500 font-bold">{Math.round(localRFLevel * 100)}%</span>
            </div>
            <input
              type="range"
              min={rfLevelCapabilities.range.min} max={rfLevelCapabilities.range.max} step={rfLevelCapabilities.range.step}
              value={localRFLevel}
              disabled={!connected}
              onChange={(e) => { isDraggingRFLevel.current = true; setLocalRFLevel(parseFloat(e.target.value)); }}
              data-testid="rflevels-rflevel-slider"
              className={cn(`w-full accent-emerald-500 ${sliderH} bg-app rounded-lg appearance-none cursor-pointer`, !connected && "opacity-50 cursor-not-allowed")}
            />
          </div>
      )}

      {/* DNR Level — shown whenever the rig's dump_caps lists NR as a level (distinct from NR as an on/off func). A degenerate zero-step range (seen live on Hamlib's Dummy rig, model 1) can't drive the step-index math below, so it's treated as a fixed "Lvl 0" control instead of hidden or NaN. */}
      {nrCapabilities.levelSupported && showBuiltin("dnr") && (() => {
        const nrStepValid = nrCapabilities.range.step > 0;
        const nrStepIdx = nrStepValid
          ? Math.max(1, Math.round((localNRLevel - nrCapabilities.range.min) / nrCapabilities.range.step))
          : 0;
        const nrStepMax = nrStepValid
          ? Math.round((nrCapabilities.range.max - nrCapabilities.range.min) / nrCapabilities.range.step)
          : 0;
        return (
          <div className={isPhone ? "space-y-1.5" : "mt-3"}>
            <div className="flex justify-between items-center">
              <span className="text-xs uppercase text-muted">DNR Level</span>
              <span className="text-sm text-emerald-500 font-bold">Lvl {nrStepIdx}</span>
            </div>
            <input
              type="range" min={nrStepValid ? 1 : 0}
              max={nrStepValid ? nrStepMax : 0}
              step="1"
              value={nrStepIdx}
              disabled={!connected}
              onChange={(e) => {
                isDraggingNR.current = true;
                const stepIdx = parseInt(e.target.value);
                setLocalNRLevel(Math.min(nrCapabilities.range.max, nrCapabilities.range.min + stepIdx * nrCapabilities.range.step));
              }}
              data-testid="rflevels-dnr-slider"
              className={cn(`w-full accent-emerald-500 ${sliderH} bg-app rounded-lg appearance-none cursor-pointer`, !connected && "opacity-50 cursor-not-allowed")}
            />
          </div>
        );
      })()}

      {/* NB Level — only shown when the rig's dump_caps lists NB as a level (distinct from NB as an on/off func) */}
      {nbCapabilities.levelSupported && showBuiltin("nblevel") && (
        <div className={isPhone ? "space-y-1.5" : "mt-3"}>
            <div className="flex justify-between items-center">
              <span className="text-xs uppercase text-muted">NB Level</span>
              <span className="text-sm text-emerald-500 font-bold">Lvl {Math.round(localNBLevel)}</span>
            </div>
            <input
              type="range"
              min={nbCapabilities.range.min} max={nbCapabilities.range.max} step={nbCapabilities.range.step}
              value={localNBLevel}
              disabled={!connected}
              onChange={(e) => { isDraggingNB.current = true; setLocalNBLevel(parseFloat(e.target.value)); }}
              data-testid="rflevels-nb-slider"
              className={cn(`w-full accent-emerald-500 ${sliderH} bg-app rounded-lg appearance-none cursor-pointer`, !connected && "opacity-50 cursor-not-allowed")}
            />
          </div>
      )}

      {/* Configurable levels, RIT/XIT offsets and the CTCSS tone select (#134) */}
      {visibleLevels(visibilityOverrides, rigExtraCapabilities).filter((d) => !d.builtin).map((def) => {
        if (def.kind === "tone") {
          const tones = rigExtraCapabilities.ctcssTones;
          const current = status.levels?.CTCSS ?? 0;
          return (
            <div key={def.key} className={wrapperClass} data-testid="rflevels-ctcss-row">
              <div className="flex justify-between items-center">
                <span className="text-xs uppercase text-muted">{def.label}</span>
                <span className="text-sm text-emerald-500 font-bold">{current ? `${formatCtcss(current)} Hz` : "Off"}</span>
              </div>
              <select
                value={tones.includes(current) ? current : 0}
                disabled={!connected}
                onChange={(e) => handleSetLevel("CTCSS", parseInt(e.target.value, 10))}
                data-testid="rflevels-ctcss-select"
                className={cn("w-full bg-app border border-line rounded px-1.5 py-1 text-xs text-ink", !connected && "opacity-50 cursor-not-allowed")}
              >
                <option value={0}>Off</option>
                {tones.map((t) => (
                  <option key={t} value={t}>{formatCtcss(t)} Hz</option>
                ))}
              </select>
            </div>
          );
        }
        const range = rigExtraCapabilities.levels[def.key];
        if (!range) return null;
        return (
          <ExtraLevelSlider
            key={def.key}
            def={def}
            range={range}
            value={status.levels?.[def.key]}
            connected={connected}
            wrapperClass={wrapperClass}
            sliderClass={sliderH}
            onCommit={(v) => handleSetLevel(def.key, v)}
          />
        );
      })}
    </>
  );

  return sliders;
}
