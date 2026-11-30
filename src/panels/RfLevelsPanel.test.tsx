import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import RfLevelsPanel, { type RfLevelsPanelProps } from "./RfLevelsPanel";
import { DEFAULT_STATUS } from "../constants";
import type { RigExtraCapabilities } from "../types";

const CAPS: RigExtraCapabilities = {
  funcs: ["VOX", "RIT"],
  levels: {
    MICGAIN: { min: 0, max: 1, step: 0.01 },
    VOXDELAY: { min: 3, max: 300, step: 1 },
    IF: { min: -1200, max: 1200, step: 20 },
    RIT: { min: -9999, max: 9999, step: 10 },
  },
  ctcssTones: [670, 1000, 1109],
};

function props(over: Partial<RfLevelsPanelProps> = {}): RfLevelsPanelProps {
  return {
    variant: "compact",
    connected: true,
    localRFPower: 0.5,
    setLocalRFPower: vi.fn(),
    rfPowerCapabilities: { range: { min: 0, max: 1, step: 0.01 } },
    isDraggingRF: { current: false },
    localRFLevel: 0,
    setLocalRFLevel: vi.fn(),
    rfLevelCapabilities: { supported: true, range: { min: 0, max: 1, step: 0.1 } },
    isDraggingRFLevel: { current: false },
    localNRLevel: 0,
    setLocalNRLevel: vi.fn(),
    nrCapabilities: { supported: true, levelSupported: false, range: { min: 0, max: 1, step: 0.1 } },
    isDraggingNR: { current: false },
    localNBLevel: 0,
    setLocalNBLevel: vi.fn(),
    nbCapabilities: { supported: true, levelSupported: false, range: { min: 0, max: 1, step: 0.1 } },
    isDraggingNB: { current: false },
    status: { ...DEFAULT_STATUS, levels: { MICGAIN: 0.4, IF: -200, RIT: 120, CTCSS: 1000 } },
    rigExtraCapabilities: CAPS,
    visibilityOverrides: {},
    handleSetLevel: vi.fn(),
    ...over,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RfLevelsPanel configurable rows", () => {
  it("shows only the original sliders until the user enables more", () => {
    render(<RfLevelsPanel {...props()} />);
    expect(screen.getByTestId("rflevels-rfpower-slider")).toBeInTheDocument();
    expect(screen.getByTestId("rflevels-rflevel-slider")).toBeInTheDocument();
    expect(screen.queryByTestId("rflevels-micgain-slider")).toBeNull();
    expect(screen.queryByTestId("rflevels-rit-slider")).toBeNull();
    expect(screen.queryByTestId("rflevels-ctcss-select")).toBeNull();
  });

  it("can hide an original slider", () => {
    render(<RfLevelsPanel {...props({ visibilityOverrides: { rfpower: false } })} />);
    expect(screen.queryByTestId("rflevels-rfpower-slider")).toBeNull();
    expect(screen.getByTestId("rflevels-rflevel-slider")).toBeInTheDocument();
  });

  it("renders an enabled level with the rig's range and a formatted value", () => {
    render(<RfLevelsPanel {...props({ visibilityOverrides: { MICGAIN: true, IF: true, VOXDELAY: true } })} />);
    const slider = screen.getByTestId("rflevels-micgain-slider") as HTMLInputElement;
    expect(slider.min).toBe("0");
    expect(slider.max).toBe("1");
    expect(slider.value).toBe("0.4");
    expect(screen.getByTestId("rflevels-micgain-value")).toHaveTextContent("40%");
    expect(screen.getByTestId("rflevels-if-value")).toHaveTextContent("-200 Hz");
  });

  it("does not render an enabled level the rig does not support", () => {
    render(<RfLevelsPanel {...props({ visibilityOverrides: { SQL: true } })} />);
    expect(screen.queryByTestId("rflevels-sql-slider")).toBeNull();
  });

  it("commits a dragged level once, after the 1 s debounce", () => {
    const handleSetLevel = vi.fn();
    render(<RfLevelsPanel {...props({ visibilityOverrides: { MICGAIN: true }, handleSetLevel })} />);
    const slider = screen.getByTestId("rflevels-micgain-slider");

    fireEvent.change(slider, { target: { value: "0.7" } });
    fireEvent.change(slider, { target: { value: "0.75" } });
    expect(handleSetLevel).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1000); });

    expect(handleSetLevel).toHaveBeenCalledTimes(1);
    expect(handleSetLevel).toHaveBeenCalledWith("MICGAIN", 0.75);
  });

  it("is disabled while disconnected", () => {
    render(<RfLevelsPanel {...props({ connected: false, visibilityOverrides: { MICGAIN: true } })} />);
    expect(screen.getByTestId("rflevels-micgain-slider")).toBeDisabled();
  });

  it("zeroes an offset immediately without waiting for the debounce", () => {
    const handleSetLevel = vi.fn();
    render(<RfLevelsPanel {...props({ visibilityOverrides: { RIT: true }, handleSetLevel })} />);
    expect(screen.getByTestId("rflevels-rit-value")).toHaveTextContent("+120 Hz");

    fireEvent.click(screen.getByTestId("rflevels-rit-zero"));

    expect(handleSetLevel).toHaveBeenCalledWith("RIT", 0);
    expect(screen.getByTestId("rflevels-rit-value")).toHaveTextContent("0 Hz");
  });

  it("offers the rig's CTCSS tones plus Off and sends the tone in tenths of Hz", () => {
    const handleSetLevel = vi.fn();
    render(<RfLevelsPanel {...props({ visibilityOverrides: { CTCSS: true }, handleSetLevel })} />);
    const select = screen.getByTestId("rflevels-ctcss-select") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["Off", "67.0 Hz", "100.0 Hz", "110.9 Hz"]);
    expect(select.value).toBe("1000");

    fireEvent.change(select, { target: { value: "1109" } });
    expect(handleSetLevel).toHaveBeenCalledWith("CTCSS", 1109);

    fireEvent.change(select, { target: { value: "0" } });
    expect(handleSetLevel).toHaveBeenCalledWith("CTCSS", 0);
  });

  it("shows Off when no tone is set", () => {
    render(<RfLevelsPanel {...props({ visibilityOverrides: { CTCSS: true }, status: { ...DEFAULT_STATUS, levels: { CTCSS: 0 } } })} />);
    expect((screen.getByTestId("rflevels-ctcss-select") as HTMLSelectElement).value).toBe("0");
  });
});
