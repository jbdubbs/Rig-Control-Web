import React from "react";
import { Mic, RefreshCw, Signal, Zap, Waves, Activity, Settings, Power, Loader2, AudioLines, Gauge, Headphones, Radio, Filter, Lock, ArrowLeftRight, Music, BellRing } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "../utils";
import type { RigStatus, NbCapabilities, NrCapabilities, AnfCapabilities, RigExtraCapabilities } from "../types";
import { visibleButtons, formatCtcss, formatLevelValue, type ControlButtonDef, type VisibilityOverrides } from "../utils/controlsRegistry";

// Icons and on-button labels for the configurable (non-builtin) buttons (#134).
const REGISTRY_ICONS: Record<string, LucideIcon> = {
  vox: AudioLines, proc: Gauge, mon: Headphones, fbkin: Radio, nb2: Waves, mn: Activity,
  apf: Filter, lock: Lock, rit: ArrowLeftRight, xit: ArrowLeftRight, tone: Music, tsql: BellRing,
};
const REGISTRY_LABELS: Record<string, string> = {
  vox: "VOX", proc: "PROC", mon: "MON", fbkin: "QSK", nb2: "NB2", mn: "MN",
  apf: "APF", lock: "Lock", rit: "RIT", xit: "XIT", tone: "Tone", tsql: "TSQL",
};

export interface ControlsPanelProps {
  variant: "phone" | "compact";
  connected: boolean;
  status: RigStatus;
  isTuning: boolean;
  tuneJustFinished: boolean;
  attenuatorLevels: string[];
  preampLevels: string[];
  agcLevels: string[];
  nbCapabilities: NbCapabilities;
  nrCapabilities: NrCapabilities;
  anfCapabilities: AnfCapabilities;
  /** Extra functions/levels the rig supports (#134). */
  rigExtraCapabilities: RigExtraCapabilities;
  /** The user's show/hide choices for this layout's buttons. */
  visibilityOverrides: VisibilityOverrides;
  powerSupported: boolean;
  powerState: 'on' | 'off' | 'unknown';
  poweringOn: boolean;
  knownPoweredOff: boolean;
  handleSetPower: (state: boolean) => void;
  handleSetPTT: (state: boolean) => void;
  handleSetFunc: (func: string, state: boolean) => void;
  handleVfoOp: (op: string) => void;
  cycleAttenuator: () => void;
  cyclePreamp: () => void;
  cycleAgc: () => void;
  getAttenuatorLabel: () => string;
  getPreampLabel: () => string;
  getAgcLabel: () => string;
}

export default function ControlsPanel({
  variant,
  connected,
  status,
  isTuning,
  tuneJustFinished,
  attenuatorLevels,
  preampLevels,
  agcLevels,
  nbCapabilities,
  nrCapabilities,
  anfCapabilities,
  rigExtraCapabilities,
  visibilityOverrides,
  powerSupported,
  powerState,
  poweringOn,
  knownPoweredOff,
  handleSetPower,
  handleSetPTT,
  handleSetFunc,
  handleVfoOp,
  cycleAttenuator,
  cyclePreamp,
  cycleAgc,
  getAttenuatorLabel,
  getPreampLabel,
  getAgcLabel,
}: ControlsPanelProps) {
  const isPhone = variant === "phone";

  const iconSizeLarge = 18;
  const iconSizeSmall = 16;
  const btnBase = "flex flex-col items-center justify-center h-12 rounded-lg border transition-all gap-0.5";
  const btnBasePhone = "flex flex-col items-center justify-center h-12 rounded-xl border transition-all gap-1";
  const labelClass = "text-xs";
  const subLabelClass = "text-[0.625rem]";

  const tuneBtn = (extraClass = "") => (
    <button
      onClick={() => { if (isTuning) return; status.tuner ? handleSetFunc("TUNER", false) : handleVfoOp("TUNE"); }}
      disabled={!connected || isTuning}
      data-testid="controls-tune-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        (!connected || isTuning) && "opacity-50 cursor-not-allowed",
        isTuning ? "bg-red-500/20 border-red-500 text-red-500"
          : (status.tuner || tuneJustFinished) ? "bg-emerald-500/10 border-emerald-500 text-emerald-500"
          : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <RefreshCw size={isPhone ? 18 : iconSizeLarge} className={cn("transition-transform", isTuning ? "animate-spin" : "")} />
      <span className={cn(labelClass, "uppercase font-bold leading-none")}>Tune</span>
    </button>
  );

  const attenBtn = (extraClass = "") => (
    <button
      onClick={cycleAttenuator}
      disabled={!connected || attenuatorLevels.length === 0}
      data-testid="controls-attenuator-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        (!connected || attenuatorLevels.length === 0) && "opacity-50 cursor-not-allowed",
        status.attenuation > 0 ? "bg-emerald-500/10 border-emerald-500 text-emerald-500" : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <Signal size={isPhone ? 18 : iconSizeSmall} />
      <span className={cn(labelClass, "uppercase font-bold leading-none")}>{getAttenuatorLabel()}</span>
    </button>
  );

  const preampBtn = (extraClass = "") => (
    <button
      onClick={cyclePreamp}
      disabled={!connected || preampLevels.length === 0}
      data-testid="controls-preamp-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        (!connected || preampLevels.length === 0) && "opacity-50 cursor-not-allowed",
        status.preamp > 0 ? "bg-emerald-500/10 border-emerald-500 text-emerald-500" : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <Zap size={isPhone ? 18 : iconSizeSmall} />
      <span className={cn(labelClass, "uppercase font-bold leading-none")}>{getPreampLabel()}</span>
    </button>
  );

  const nbBtn = (extraClass = "") => (
    <button
      onClick={() => handleSetFunc("NB", !status.nb)}
      disabled={!connected || !nbCapabilities.supported}
      data-testid="controls-nb-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        (!connected || !nbCapabilities.supported) && "opacity-50 cursor-not-allowed",
        status.nb ? "bg-emerald-500/10 border-emerald-500 text-emerald-500" : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <Waves size={isPhone ? 16 : iconSizeSmall} />
      <span className={cn(labelClass, "uppercase font-bold leading-none")}>NB</span>
    </button>
  );

  const nrBtn = (extraClass = "") => (
    <button
      onClick={() => handleSetFunc("NR", !status.nr)}
      disabled={!connected || !nrCapabilities.supported}
      data-testid="controls-nr-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        (!connected || !nrCapabilities.supported) && "opacity-50 cursor-not-allowed",
        status.nr ? "bg-emerald-500/10 border-emerald-500 text-emerald-500" : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <Activity size={isPhone ? 16 : iconSizeSmall} />
      <span className={cn(labelClass, "uppercase font-bold leading-none")}>DNR</span>
    </button>
  );

  const anfBtn = (extraClass = "") => (
    <button
      onClick={() => handleSetFunc("ANF", !status.anf)}
      disabled={!connected || !anfCapabilities.supported}
      data-testid="controls-anf-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        (!connected || !anfCapabilities.supported) && "opacity-50 cursor-not-allowed",
        status.anf ? "bg-emerald-500/10 border-emerald-500 text-emerald-500" : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <Activity size={isPhone ? 16 : iconSizeSmall} />
      <span className={cn(labelClass, "uppercase font-bold leading-none")}>ANF</span>
    </button>
  );

  const agcBtn = (extraClass = "") => (
    <button
      onClick={cycleAgc}
      disabled={!connected || agcLevels.length === 0}
      data-testid="controls-agc-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        (!connected || agcLevels.length === 0) && "opacity-50 cursor-not-allowed",
        status.agc > 0 ? "bg-emerald-500/10 border-emerald-500 text-emerald-500" : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <Settings size={isPhone ? 16 : iconSizeSmall} />
      <div className="flex flex-col items-center leading-none">
        <span className={cn(labelClass, "uppercase font-bold")}>AGC</span>
        <span className={cn(subLabelClass, "font-bold opacity-80")}>{getAgcLabel()}</span>
      </div>
    </button>
  );

  const powerBtn = (extraClass = "") => {
    if (!powerSupported) {
      if (knownPoweredOff) {
        return (
          <button
            disabled
            data-testid="controls-power-indicator"
            title="Radio was powered off last session — reconnecting…"
            className={cn(
              isPhone ? btnBasePhone : btnBase, extraClass,
              "opacity-80 cursor-not-allowed bg-red-900/20 border-red-500/50 text-red-500"
            )}
          >
            <Loader2 size={isPhone ? 18 : iconSizeLarge} className="animate-spin" />
            <span className={cn(labelClass, "uppercase font-bold leading-none")}>Pwr</span>
          </button>
        );
      }
      return (
        <button
          disabled
          data-testid="controls-power-indicator"
          title="Radio does not support power control"
          className={cn(
            isPhone ? btnBasePhone : btnBase, extraClass,
            "opacity-50 cursor-not-allowed bg-app border-line"
          )}
        >
          <Power size={isPhone ? 18 : iconSizeLarge} />
          <span className={cn(labelClass, "uppercase font-bold leading-none")}>Pwr</span>
        </button>
      );
    }

    if (poweringOn) {
      return (
        <button
          disabled
          data-testid="controls-power-indicator"
          title="Waiting for radio to power on…"
          className={cn(
            isPhone ? btnBasePhone : btnBase, extraClass,
            "opacity-80 cursor-not-allowed bg-amber-500/10 border-amber-400 text-amber-300"
          )}
        >
          <Loader2 size={isPhone ? 18 : iconSizeLarge} className="animate-spin" />
          <span className={cn(labelClass, "uppercase font-bold leading-none")}>Pwr</span>
        </button>
      );
    }

    return (
      <button
        onClick={() => handleSetPower(powerState !== 'on')}
        data-testid="controls-power-indicator"
        title={
          powerState === 'on' ? 'Radio ON — click to power off' :
          powerState === 'off' ? 'Radio OFF — click to power on' :
          'Power state unknown'
        }
        className={cn(
          isPhone ? btnBasePhone : btnBase, extraClass,
          powerState === 'on' ? "bg-emerald-500/10 border-emerald-500 text-emerald-500"
            : powerState === 'off' ? "bg-red-500/20 border-red-500 text-red-500"
            : "bg-app border-line text-muted hover:border-emerald-500"
        )}
      >
        <Power size={isPhone ? 18 : iconSizeLarge} />
        <span className={cn(labelClass, "uppercase font-bold leading-none")}>Pwr</span>
      </button>
    );
  };

  const pttBtn = (extraClass = "") => (
    <button
      onClick={() => handleSetPTT(!status.ptt)}
      disabled={!connected}
      data-testid="controls-ptt-button"
      className={cn(
        isPhone ? btnBasePhone : btnBase, extraClass,
        !connected && "opacity-50 cursor-not-allowed",
        status.ptt ? "bg-red-500/20 border-red-500 text-red-500" : "bg-app border-line hover:border-emerald-500"
      )}
    >
      <Mic size={isPhone ? 18 : iconSizeSmall} />
      <span className={cn(labelClass, "uppercase font-bold leading-none")}>PTT</span>
    </button>
  );

  // Value shown under the label of buttons whose function has a related setting (RF Levels panel).
  const registrySubLabel = (def: ControlButtonDef): string | null => {
    const levels = status.levels ?? {};
    if (def.key === "rit" && levels.RIT !== undefined) return formatLevelValue("signedHz", levels.RIT);
    if (def.key === "xit" && levels.XIT !== undefined) return formatLevelValue("signedHz", levels.XIT);
    if ((def.key === "tone" || def.key === "tsql") && levels.CTCSS) return formatCtcss(levels.CTCSS);
    return null;
  };

  // Generic on/off button for a configurable function (VOX, COMP, MON, ...).
  const registryBtn = (def: ControlButtonDef, extraClass = "") => {
    const Icon = REGISTRY_ICONS[def.key] ?? Settings;
    const func = def.func!;
    const active = status.funcs?.[func] === true;
    const subLabel = registrySubLabel(def);
    return (
      <button
        onClick={() => handleSetFunc(func, !active)}
        disabled={!connected}
        title={def.label}
        data-testid={`controls-${def.key}-button`}
        className={cn(
          isPhone ? btnBasePhone : btnBase, extraClass,
          !connected && "opacity-50 cursor-not-allowed",
          active ? "bg-emerald-500/10 border-emerald-500 text-emerald-500" : "bg-app border-line hover:border-emerald-500"
        )}
      >
        <Icon size={isPhone ? 16 : iconSizeSmall} />
        <div className="flex flex-col items-center leading-none">
          <span className={cn(labelClass, "uppercase font-bold")}>{REGISTRY_LABELS[def.key] ?? def.key}</span>
          {subLabel && <span className={cn(subLabelClass, "font-bold opacity-80")} data-testid={`controls-${def.key}-sublabel`}>{subLabel}</span>}
        </div>
      </button>
    );
  };

  const builtinButtons: Record<string, () => React.ReactNode> = {
    power: powerBtn, ptt: pttBtn, tune: tuneBtn, atten: attenBtn, preamp: preampBtn,
    nb: nbBtn, anf: anfBtn, agc: agcBtn, nr: nrBtn,
  };

  const buttons = visibleButtons(variant, visibilityOverrides, rigExtraCapabilities).map((def) => (
    <React.Fragment key={def.key}>
      {def.builtin ? builtinButtons[def.key]?.() : registryBtn(def)}
    </React.Fragment>
  ));

  // Phone: button grids only, no outer box. Rows of four, as separate grids so the parent's
  // row gap is unchanged from when the rows were fixed.
  if (isPhone) {
    const rows: React.ReactNode[][] = [];
    for (let i = 0; i < buttons.length; i += 4) rows.push(buttons.slice(i, i + 4));
    return (
      <>
        {rows.map((row, i) => (
          <div key={i} className="grid grid-cols-4 gap-2">{row}</div>
        ))}
      </>
    );
  }

  // Compact: headless content (chrome provided by PanelChrome in layout)
  return <div className="grid grid-cols-3 gap-2 h-full content-start">{buttons}</div>;
}
