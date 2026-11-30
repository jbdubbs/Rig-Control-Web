import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import ControlsPanel, { type ControlsPanelProps } from "./ControlsPanel";
import { DEFAULT_STATUS } from "../constants";
import type { RigExtraCapabilities } from "../types";

const CAPS: RigExtraCapabilities = {
  funcs: ["VOX", "COMP", "TONE", "TSQL", "RIT", "LOCK"],
  levels: { RIT: { min: -9999, max: 9999, step: 10 } },
  ctcssTones: [670, 1000],
};

function props(over: Partial<ControlsPanelProps> = {}): ControlsPanelProps {
  return {
    variant: "compact",
    connected: true,
    status: { ...DEFAULT_STATUS },
    isTuning: false,
    tuneJustFinished: false,
    attenuatorLevels: ["10dB"],
    preampLevels: ["10dB"],
    agcLevels: ["0=OFF", "5=MEDIUM"],
    nbCapabilities: { supported: true, levelSupported: false, range: { min: 0, max: 1, step: 0.1 } },
    nrCapabilities: { supported: true, levelSupported: false, range: { min: 0, max: 1, step: 0.1 } },
    anfCapabilities: { supported: true },
    rigExtraCapabilities: CAPS,
    visibilityOverrides: {},
    powerSupported: true,
    powerState: "on",
    poweringOn: false,
    knownPoweredOff: false,
    handleSetPower: vi.fn(),
    handleSetPTT: vi.fn(),
    handleSetFunc: vi.fn(),
    handleVfoOp: vi.fn(),
    cycleAttenuator: vi.fn(),
    cyclePreamp: vi.fn(),
    cycleAgc: vi.fn(),
    getAttenuatorLabel: () => "ATT",
    getPreampLabel: () => "PRE",
    getAgcLabel: () => "AUTO",
    ...over,
  };
}

afterEach(cleanup);

const ids = () => screen.getAllByRole("button").map((b) => b.getAttribute("data-testid"));

describe("ControlsPanel", () => {
  it("renders exactly the original compact buttons, in order, by default", () => {
    render(<ControlsPanel {...props()} />);
    expect(ids()).toEqual([
      "controls-power-indicator", "controls-ptt-button", "controls-tune-button",
      "controls-attenuator-button", "controls-preamp-button", "controls-nb-button",
      "controls-anf-button", "controls-agc-button", "controls-nr-button",
    ]);
  });

  it("renders the original phone buttons in two rows of four, without PTT", () => {
    const { container } = render(<ControlsPanel {...props({ variant: "phone" })} />);
    expect(ids()).toEqual([
      "controls-power-indicator", "controls-tune-button", "controls-attenuator-button", "controls-preamp-button",
      "controls-nb-button", "controls-agc-button", "controls-anf-button", "controls-nr-button",
    ]);
    const rows = container.querySelectorAll(".grid-cols-4");
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getAllByRole("button")).toHaveLength(4);
  });

  it("adds enabled configurable buttons after the originals and starts a new phone row", () => {
    const { container } = render(
      <ControlsPanel {...props({ variant: "phone", visibilityOverrides: { vox: true } })} />,
    );
    expect(ids().at(-1)).toBe("controls-vox-button");
    expect(container.querySelectorAll(".grid-cols-4")).toHaveLength(3);
  });

  it("hides an original button the user turned off", () => {
    render(<ControlsPanel {...props({ visibilityOverrides: { ptt: false, agc: false } })} />);
    expect(ids()).not.toContain("controls-ptt-button");
    expect(ids()).not.toContain("controls-agc-button");
  });

  it("ignores an enabled button the rig does not support", () => {
    render(<ControlsPanel {...props({ visibilityOverrides: { vox: true, mon: true } })} />);
    expect(ids()).toContain("controls-vox-button");
    expect(ids()).not.toContain("controls-mon-button");
  });

  it("toggles a configurable function through handleSetFunc using the Hamlib name", () => {
    const handleSetFunc = vi.fn();
    render(<ControlsPanel {...props({ visibilityOverrides: { proc: true }, handleSetFunc })} />);
    fireEvent.click(screen.getByTestId("controls-proc-button"));
    expect(handleSetFunc).toHaveBeenCalledWith("COMP", true);
  });

  it("shows the active state from status.funcs and turns it off on the next click", () => {
    const handleSetFunc = vi.fn();
    render(
      <ControlsPanel
        {...props({
          visibilityOverrides: { vox: true },
          status: { ...DEFAULT_STATUS, funcs: { VOX: true } },
          handleSetFunc,
        })}
      />,
    );
    const btn = screen.getByTestId("controls-vox-button");
    expect(btn.className).toMatch(/(?<!hover:)border-emerald-500/);
    fireEvent.click(btn);
    expect(handleSetFunc).toHaveBeenCalledWith("VOX", false);
  });

  it("shows RIT offset and CTCSS tone as sub-labels", () => {
    render(
      <ControlsPanel
        {...props({
          visibilityOverrides: { rit: true, tone: true },
          status: { ...DEFAULT_STATUS, levels: { RIT: 120, CTCSS: 1000 } },
        })}
      />,
    );
    expect(screen.getByTestId("controls-rit-sublabel")).toHaveTextContent("+120 Hz");
    expect(screen.getByTestId("controls-tone-sublabel")).toHaveTextContent("100.0");
  });

  it("disables configurable buttons while disconnected", () => {
    render(<ControlsPanel {...props({ connected: false, visibilityOverrides: { vox: true } })} />);
    expect(screen.getByTestId("controls-vox-button")).toBeDisabled();
  });
});
