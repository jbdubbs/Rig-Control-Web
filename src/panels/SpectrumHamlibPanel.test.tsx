import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import SpectrumHamlibPanel from "./SpectrumHamlibPanel";
import type { SpectrumData, SpectrumSettings } from "../types";

const BASE_SETTINGS: SpectrumSettings = {
  enabled: true,
  source: "hamlib",
  multicastAddr: "224.0.0.1",
  multicastPort: 4531,
  ft4222SpanIndex: 5,
  iqAudioDevice: "",
  iqSampleRate: 48000,
  iqSwapChannels: false,
};

function makeSpectrumData(overrides: Partial<SpectrumData> = {}): SpectrumData {
  return {
    id: 0,
    name: "IC-7300",
    type: "CENTER",
    length: 100,
    amplitudes: new Array(100).fill(50),
    minLevel: -130,
    maxLevel: -20,
    centerFreq: 14_074_000,
    span: 100_000,
    lowFreq: 14_024_000,
    highFreq: 14_124_000,
    timestamp: 1000,
    ...overrides,
  };
}

function mockContainerRect(el: Element, width = 600, height = 180) {
  const rect: DOMRect = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  };
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue(rect);
}

function createMockCanvasCtx() {
  return {
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    setLineDash: vi.fn(),
    drawImage: vi.fn(),
    createImageData: vi.fn((w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    })),
    putImageData: vi.fn(),
    canvas: {} as HTMLCanvasElement,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => createMockCanvasCtx() as any);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SpectrumHamlibPanel zoom and click-to-tune snap", () => {
  it("defaults snap to 100 Hz and lets the user switch to 1 kHz or Off (1 Hz)", () => {
    const latestSpectrumRef = { current: makeSpectrumData() };
    const waterfallHistoryRef = { current: [latestSpectrumRef.current.amplitudes] };
    const handleSetFreq = vi.fn();

    const { container } = render(
      <SpectrumHamlibPanel
        latestSpectrumRef={latestSpectrumRef}
        waterfallHistoryRef={waterfallHistoryRef}
        spectrumSupported={true}
        spectrumEnabled={true}
        spectrumSettings={BASE_SETTINGS}
        setSpectrumSettings={vi.fn()}
        socket={null}
        connected={true}
        handleSetFreq={handleSetFreq}
        isCollapsed={false}
        setIsCollapsed={vi.fn()}
        callsign="W1ABC"
      />,
    );

    const canvases = container.querySelectorAll("canvas");
    expect(canvases.length).toBe(2);
    const waterfallCanvas = canvases[1];
    mockContainerRect(waterfallCanvas, 600, 120);
    mockContainerRect(waterfallCanvas.parentElement!, 600, 180);

    // 55.4% across [14,024,000 .. 14,124,000] = 14,079,400 Hz ->Wait:
    // clientX = 332.4 -> 332.4/600 = 0.554 -> raw = 14,074,000 + 0.054 * 100,000 = 14,079,400 Hz.
    // Let's pick clientX = 332 -> 332/600 = 0.553333... -> raw = 14,079,333.33 Hz.
    // 100 Hz snap -> 14,079,300 Hz; 1 kHz snap -> 14,079,000 Hz; 1 Hz -> 14,079,333 Hz.
    fireEvent.click(waterfallCanvas, { clientX: 332, clientY: 50 });
    expect(handleSetFreq).toHaveBeenLastCalledWith("14079300");

    // Open settings and pick 1 kHz snap.
    fireEvent.click(screen.getByTitle("Spectrum scope settings"));
    const snapSelect = screen.getByTestId("spectrum-snap-select") as HTMLSelectElement;
    expect(snapSelect.value).toBe("100");
    fireEvent.change(snapSelect, { target: { value: "1000" } });
    expect(localStorage.getItem("W1ABC:spectrum-hamlib-snapHz")).toBe("1000");

    // Close modal (X button is inside the modal header).
    fireEvent.click(snapSelect.closest(".bg-panel")!.querySelector("button")!);

    fireEvent.click(waterfallCanvas, { clientX: 332, clientY: 50 });
    expect(handleSetFreq).toHaveBeenLastCalledWith("14079000");

    // Switch to Off (1 Hz).
    fireEvent.click(screen.getByTitle("Spectrum scope settings"));
    fireEvent.change(screen.getByTestId("spectrum-snap-select"), { target: { value: "1" } });
    fireEvent.click(screen.getByTestId("spectrum-snap-select").closest(".bg-panel")!.querySelector("button")!);

    fireEvent.click(waterfallCanvas, { clientX: 332, clientY: 50 });
    expect(handleSetFreq).toHaveBeenLastCalledWith("14079333");
  });

  it("zooms via scroll wheel, pans without firing click-to-tune, and resets cleanly", async () => {
    const latestSpectrumRef = { current: makeSpectrumData() };
    const waterfallHistoryRef = { current: [latestSpectrumRef.current.amplitudes] };
    const handleSetFreq = vi.fn();

    const { container } = render(
      <SpectrumHamlibPanel
        latestSpectrumRef={latestSpectrumRef}
        waterfallHistoryRef={waterfallHistoryRef}
        spectrumSupported={true}
        spectrumEnabled={true}
        spectrumSettings={BASE_SETTINGS}
        setSpectrumSettings={vi.fn()}
        socket={null}
        connected={true}
        handleSetFreq={handleSetFreq}
        isCollapsed={false}
        setIsCollapsed={vi.fn()}
        callsign="W1ABC"
      />,
    );

    const canvases = container.querySelectorAll("canvas");
    const waterfallCanvas = canvases[1];
    const canvasContainer = waterfallCanvas.parentElement!;
    mockContainerRect(waterfallCanvas, 600, 120);
    mockContainerRect(canvasContainer, 600, 180);

    // Unzoomed: no reset badge, full axis [14.024 MHz .. 14.124 MHz].
    expect(screen.queryByTestId("spectrum-hamlib-zoom-reset")).toBeNull();
    expect(screen.getByText("14.024 MHz")).toBeInTheDocument();
    expect(screen.getByText("14.124 MHz")).toBeInTheDocument();

    // Scroll wheel up at 75% across (clientX = 450, which is 14,099,000 Hz) several times.
    await act(async () => {
      for (let i = 0; i < 4; i++) {
        canvasContainer.dispatchEvent(
          new WheelEvent("wheel", { deltaY: -120, clientX: 450, clientY: 100, bubbles: true, cancelable: true }),
        );
      }
      await new Promise(r => setTimeout(r, 30));
    });

    const resetBtn = screen.getByTestId("spectrum-hamlib-zoom-reset");
    expect(resetBtn).toBeInTheDocument();
    // 1.2^4 ≈ 2.07x -> "2.1×"
    expect(resetBtn.textContent).toBe("2.1×");

    // Clicking at clientX = 450 (the zoom anchor!) should still tune to ~14,099,000 Hz.
    fireEvent.click(waterfallCanvas, { clientX: 450, clientY: 100 });
    expect(handleSetFreq).toHaveBeenCalledTimes(1);
    expect(Number(handleSetFreq.mock.calls[0][0])).toBe(14_099_000);

    // Dragging horizontally to pan must NOT fire click-to-tune on mouseup/click.
    handleSetFreq.mockClear();
    await act(async () => {
      fireEvent.mouseDown(canvasContainer, { button: 0, clientX: 300, clientY: 100 });
      fireEvent(document, new MouseEvent("mousemove", { clientX: 360, clientY: 100, bubbles: true }));
      fireEvent(document, new MouseEvent("mouseup", { clientX: 360, clientY: 100, bubbles: true }));
      fireEvent.click(waterfallCanvas, { clientX: 360, clientY: 100 });
      await new Promise(r => setTimeout(r, 30));
    });
    expect(handleSetFreq).not.toHaveBeenCalled();

    // Reset zoom via header badge restores full span.
    await act(async () => {
      fireEvent.click(resetBtn);
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId("spectrum-hamlib-zoom-reset")).toBeNull();
    expect(screen.getByText("14.024 MHz")).toBeInTheDocument();
    expect(screen.getByText("14.124 MHz")).toBeInTheDocument();
  });
});
