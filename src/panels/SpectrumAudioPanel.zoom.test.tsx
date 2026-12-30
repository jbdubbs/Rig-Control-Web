import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import SpectrumAudioPanel from "./SpectrumAudioPanel";

class StubResizeObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function mockRect(el: Element, width = 600, height = 180) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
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
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
  }
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => createMockCanvasCtx() as any);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SpectrumAudioPanel scroll-wheel zoom", () => {
  it("zooms toward cursor on wheel events and resets on badge click or double-click", async () => {
    const analyserNodeRef = {
      current: {
        context: { sampleRate: 48000 },
        fftSize: 4096,
        frequencyBinCount: 2048,
        getFloatFrequencyData: vi.fn(),
      } as unknown as AnalyserNode,
    };

    const { container } = render(
      <SpectrumAudioPanel
        analyserNodeRef={analyserNodeRef}
        audioStatus="playing"
        isCollapsed={false}
        setIsCollapsed={vi.fn()}
        bandwidth={2700}
        mode="USB"
        callsign="W1ABC"
      />,
    );

    const canvases = container.querySelectorAll("canvas");
    expect(canvases.length).toBe(2);
    const canvasContainer = canvases[0].parentElement!;
    mockRect(canvasContainer, 600, 180);

    // Unzoomed USB 2700 -> displayBandwidth = 3000 Hz -> ticks "0" .. "3.0k".
    expect(screen.queryByTestId("spectrum-audio-zoom-reset")).toBeNull();
    expect(screen.getByText("0")).toBeInTheDocument();
    expect(screen.getByText("3.0k")).toBeInTheDocument();

    // Scroll wheel up near center (clientX = 300).
    await act(async () => {
      for (let i = 0; i < 4; i++) {
        canvasContainer.dispatchEvent(
          new WheelEvent("wheel", { deltaY: -120, clientX: 300, clientY: 90, bubbles: true, cancelable: true }),
        );
      }
      await new Promise(r => setTimeout(r, 30));
    });

    const resetBtn = screen.getByTestId("spectrum-audio-zoom-reset");
    expect(resetBtn.textContent).toBe("2.1×");
    // Full edges 0 and 3.0k are zoomed past.
    expect(screen.queryByText("3.0k")).toBeNull();

    // Double-click resets back to full bandwidth.
    await act(async () => {
      fireEvent.doubleClick(canvasContainer);
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId("spectrum-audio-zoom-reset")).toBeNull();
    expect(screen.getByText("3.0k")).toBeInTheDocument();

    // Zoom again and reset via header badge.
    await act(async () => {
      canvasContainer.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, clientX: 300, clientY: 90, bubbles: true, cancelable: true }),
      );
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.getByTestId("spectrum-audio-zoom-reset")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId("spectrum-audio-zoom-reset"));
      await new Promise(r => setTimeout(r, 30));
    });
    expect(screen.queryByTestId("spectrum-audio-zoom-reset")).toBeNull();
  });
});
